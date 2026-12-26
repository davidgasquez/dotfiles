package main

import (
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// A counter is not a rate. This opt-in check takes two snapshots and never
// persists a baseline. No command lines, addresses or device names are emitted.
type counters struct {
	at            time.Time
	busy, total   uint64
	disk, network map[string][2]uint64
	services      map[string]usage
}

type usage struct {
	Unit      string
	Memory    uint64
	Anonymous uint64
	CPU       float64
	usec      uint64
}

func cpuTicks(line string) (uint64, uint64, bool) {
	f := strings.Fields(line)
	if len(f) < 9 || f[0] != "cpu" {
		return 0, 0, false
	}
	var total, busy uint64
	for i, s := range f[1:9] { // guest time is already counted in user and nice.
		n, ok := number(s)
		if !ok {
			return 0, 0, false
		}
		total += n
		if i != 3 && i != 4 {
			busy += n
		} // Neither idle nor iowait is CPU work.
	}
	return busy, total, true
}

func (d *doctor) sample(r *result) counters {
	c := counters{at: time.Now(), disk: map[string][2]uint64{}, network: map[string][2]uint64{}, services: map[string]usage{}}
	cpu, _, _ := strings.Cut(read("/proc/stat"), "\n")
	var ok bool
	c.busy, c.total, ok = cpuTicks(cpu)
	if !ok {
		r.gap("cpu_ticks")
	}
	// Only whole hardware-backed devices. Counting partitions, device-mapper,
	// bridges or tunnels as well would double-count the same traffic.
	devices, _ := filepath.Glob("/sys/block/*/device")
	for _, dev := range devices {
		path := filepath.Dir(dev)
		f := strings.Fields(read(path + "/stat"))
		if len(f) < 7 {
			r.gap("disk_counters")
			continue
		}
		a, x := number(f[2])
		b, y := number(f[6])
		if !x || !y {
			r.gap("disk_counters")
			continue
		}
		c.disk[path] = [2]uint64{a * 512, b * 512}
	}
	links, _ := filepath.Glob("/sys/class/net/*/device")
	for _, dev := range links {
		path := filepath.Dir(dev) + "/statistics/"
		a, x := number(read(path + "rx_bytes"))
		b, y := number(read(path + "tx_bytes"))
		if !x || !y {
			r.gap("link_counters")
			continue
		}
		c.network[path] = [2]uint64{a, b}
	}
	// Restrict attribution to known units, not arbitrary app scopes, process
	// names or other users' cgroups. Unmanaged work still appears in host rates.
	collect := func(prefix, base string, units []string) {
		for _, unit := range units {
			if !strings.HasSuffix(unit, ".service") {
				continue
			}
			path := base + "/" + unit
			micros, ok := number(fields(read(path + "/cpu.stat"))["usage_usec"])
			if !ok {
				continue
			}
			memory, m := number(read(path + "/memory.current"))
			anon, a := number(fields(read(path + "/memory.stat"))["anon"])
			if !m || !a {
				continue
			}
			name := prefix + ":" + unit
			c.services[name] = usage{Unit: prefix + ":" + unitLabel(unit), Memory: memory, Anonymous: anon, usec: micros}
		}
	}
	collect("system", "/sys/fs/cgroup/system.slice", slices.Concat(d.policy.System, []string{"nix-daemon.service", "nixos-upgrade.service", "systemd-journald.service"}))
	if d.owner() {
		uid := strconv.Itoa(os.Getuid())
		base := "/sys/fs/cgroup/user.slice/user-" + uid + ".slice/user@" + uid + ".service"
		for _, slice := range []string{"app.slice", "session.slice"} {
			collect("user", base+"/"+slice, slices.Concat(d.policy.Graphical, d.policy.Session, []string{"t3code.service", "pi-roam.service", "pipewire.service"}))
		}
	}
	return c
}

func rates(before, after map[string][2]uint64, seconds float64) (uint64, uint64, bool) {
	if seconds <= 0 || len(before) == 0 || len(before) != len(after) {
		return 0, 0, false
	}
	var x, y uint64
	for k, a := range before {
		b, found := after[k]
		if !found || b[0] < a[0] || b[1] < a[1] {
			return 0, 0, false
		}
		x += b[0] - a[0]
		y += b[1] - a[1]
	}
	return uint64(float64(x) / seconds), uint64(float64(y) / seconds), true
}

func (d *doctor) activity(r *result) {
	a := d.sample(r)
	select {
	case <-d.ctx.Done():
		r.gap("timeout")
		return
	case <-time.After(500 * time.Millisecond):
	}
	b := d.sample(r)
	elapsed := b.at.Sub(a.at)
	seconds := elapsed.Seconds()
	r.Metrics["sample_ms"] = elapsed.Milliseconds()
	if b.total > a.total && b.busy >= a.busy && b.busy-a.busy <= b.total-a.total {
		r.Metrics["cpu_busy_percent"] = float64(b.busy-a.busy) * 100 / float64(b.total-a.total)
	} else {
		r.gap("cpu_counter_delta")
	}
	if x, y, ok := rates(a.disk, b.disk, seconds); ok {
		r.Metrics["disk_read_bytes_per_second"] = x
		r.Metrics["disk_write_bytes_per_second"] = y
	} else {
		r.gap("disk_counter_delta")
	}
	if x, y, ok := rates(a.network, b.network, seconds); ok {
		r.Metrics["network_rx_bytes_per_second"] = x
		r.Metrics["network_tx_bytes_per_second"] = y
	} else {
		r.gap("network_counter_delta")
	}
	services := []usage{}
	for name, u := range b.services {
		if first, exists := a.services[name]; exists && u.usec >= first.usec {
			u.CPU = float64(u.usec-first.usec) / float64(elapsed.Microseconds())
			services = append(services, u)
		}
	}
	slices.SortFunc(services, func(x, y usage) int {
		if x.CPU > y.CPU {
			return -1
		}
		if x.CPU < y.CPU {
			return 1
		}
		return strings.Compare(x.Unit, y.Unit)
	})
	r.Metrics["sampled_services"] = services
}
