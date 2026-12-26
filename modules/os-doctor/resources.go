package main

import (
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

func decimal(value string) (float64, bool) {
	n, err := strconv.ParseFloat(value, 64)
	return n, err == nil && n >= 0 && !math.IsInf(n, 0)
}

func (d *doctor) resources(r *result) {
	stat := read("/proc/stat")
	cpus := 0
	for line := range strings.SplitSeq(stat, "\n") {
		if strings.HasPrefix(line, "cpu") && len(line) > 3 && line[3] >= '0' && line[3] <= '9' {
			cpus++
		}
	}
	load := strings.Fields(read("/proc/loadavg"))
	if cpus > 0 && len(load) >= 4 {
		r.Metrics["online_cpus"] = cpus
		loadMetrics(r, cpus, load)
		_, tasks, _ := strings.Cut(load[3], "/")
		if n, ok := number(tasks); ok {
			r.Metrics["tasks"] = n
		}
	} else {
		r.gap("cpu_or_load")
	}
	if v, ok := number(fields(stat)["procs_blocked"]); ok {
		r.Metrics["blocked_tasks"] = v
	}
	if up, ok := uptime(); ok {
		r.Metrics["uptime_seconds"] = up
	} else {
		r.gap("uptime")
	}
	memory(r, fields(read("/proc/meminfo")))
	devices, _ := filepath.Glob("/sys/block/zram*/mm_stat")
	zramMetrics(r, devices)
	if d.policy.Zram {
		swaps := read("/proc/swaps")
		if swaps == "" {
			r.gap("swap_devices")
		} else if !strings.Contains(swaps, "/dev/zram") {
			r.issue(warning, "memory.zram_inactive", "zram", "Configured /dev/zram* absent from /proc/swaps", "Check swap units: systemctl --no-pager list-units --all 'dev-zram*.swap'")
		}
	}
}

func loadMetrics(r *result, cpus int, load []string) {
	var averages [3]float64
	for i := range averages {
		v, valid := decimal(load[i])
		if !valid {
			r.gap("load_average")
			return
		}
		averages[i] = v
	}
	r.Metrics["load_1_5_15"] = averages
	r.Metrics["load_1_per_cpu"] = averages[0] / float64(cpus)
}

// A partial sum could make unreadable devices look empty.
func zramMetrics(r *result, devices []string) {
	var logical, allocated uint64
	for _, dev := range devices {
		f := strings.Fields(read(dev))
		if len(f) < 3 {
			r.gap("zram_stats")
			return
		}
		a, aOK := number(f[0])
		b, bOK := number(f[2])
		if !aOK || !bOK {
			r.gap("zram_stats")
			return
		}
		logical += a
		allocated += b
	}
	if len(devices) > 0 {
		r.Metrics["zram_logical_bytes"] = logical
		r.Metrics["zram_ram_bytes"] = allocated
	}
}

func uptime() (int64, bool) {
	s, _, _ := strings.Cut(read("/proc/uptime"), " ")
	n, ok := decimal(s)
	return int64(n), ok
}

func memory(r *result, mem map[string]string) {
	total, t := number(mem["MemTotal"])
	available, a := number(mem["MemAvailable"])
	swap, s := number(mem["SwapTotal"])
	free, f := number(mem["SwapFree"])
	if s && f && free <= swap {
		r.Metrics["swap_bytes"] = swap * 1024
		r.Metrics["swap_used_bytes"] = (swap - free) * 1024
	} else {
		r.gap("swap")
	}
	if !t || !a || total == 0 || available > total {
		r.gap("mem_available")
		return
	}
	total *= 1024
	available *= 1024
	r.Metrics["memory_bytes"] = total
	r.Metrics["memory_available_bytes"] = available
	if available < 2*GiB && available*10 < total {
		level, threshold := warning, "<2 GiB and <10%"
		if available < 512*MiB && available*100 < total*3 {
			level, threshold = critical, "<512 MiB and <3%"
		}
		r.issue(level, "memory.low", "RAM", fmt.Sprintf("MemAvailable=%d/%d KiB (%s)", available/1024, total/1024, threshold), "Check stalls and cgroup caps: os-doctor pressure limits")
	}
}

type averages struct {
	Ten    float64
	Minute float64
	Five   float64
}

func parsePSI(text, kind string) (averages, bool) {
	var v averages
	for line := range strings.SplitSeq(text, "\n") {
		f := strings.Fields(line)
		if len(f) == 0 || f[0] != kind {
			continue
		}
		values := map[string]float64{}
		for _, kv := range f[1:] {
			key, s, _ := strings.Cut(kv, "=")
			n, valid := decimal(s)
			if valid && n <= 100 {
				values[key] = n
			}
		}
		a, x := values["avg10"]
		b, y := values["avg60"]
		c, z := values["avg300"]
		return averages{a, b, c}, x && y && z
	}
	return v, false
}

func (d *doctor) pressure(r *result) {
	for _, resource := range []string{"cpu", "memory", "io"} {
		data := read("/proc/pressure/" + resource)
		for _, kind := range []string{"some", "full"} {
			if kind == "full" && resource == "cpu" {
				continue
			} // Undefined for the system as a whole.
			id := resource + "_" + kind
			v, ok := parsePSI(data, kind)
			if !ok {
				r.gap(id)
				continue
			}
			r.Metrics[id] = v
			if kind != "full" {
				continue
			}
			threshold := map[string]float64{"memory": 1, "io": 5}[resource]
			if threshold > 0 && v.Ten >= threshold && v.Minute >= threshold {
				r.issue(warning, "pressure."+resource, resource, fmt.Sprintf("PSI full avg10=%g%% avg60=%g%% (both >= %g%%)", v.Ten, v.Minute, threshold), "Compare swap and block I/O rates: vmstat 1 3")
			}
		}
	}
}

func (d *doctor) limits(r *result) {
	d.cgroup(r)
	// Go raises its own soft NOFILE limit at startup, then restores the
	// inherited value for child processes. Measure a plain non-Go child.
	data, reason := d.run(d.ctx, "prlimit", "--noheadings", "--output", "SOFT,HARD", "--raw", "--nofile")
	if reason != "" {
		r.gap("nofile:" + reason)
	} else {
		checkOpenFiles(r, string(data), d.policy.OpenFiles)
	}
	for _, limit := range []struct {
		name  string
		floor uint64
	}{{"watches", d.policy.InotifyWatches}, {"instances", d.policy.InotifyInstances}} {
		checkInotify(r, limit.name, read("/proc/sys/fs/inotify/max_user_"+limit.name), limit.floor)
	}
	if n, ok := number(read("/proc/sys/user/max_user_namespaces")); ok {
		r.Metrics["max_user_namespaces"] = n
		if n == 0 {
			r.issue(warning, "limits.user_namespaces", "sandbox", "user.max_user_namespaces=0", "Check the matching NixOS boot.kernel.sysctl setting")
		}
	} else {
		r.gap("max_user_namespaces")
	}
}

func checkOpenFiles(r *result, text string, floor uint64) {
	values := strings.Fields(text)
	if len(values) != 2 {
		r.gap("nofile")
		return
	}
	var limits [2]uint64
	for i, v := range values {
		if v == "unlimited" {
			limits[i] = math.MaxUint64
		} else if n, ok := number(v); ok {
			limits[i] = n
		} else {
			r.gap("nofile")
			return
		}
	}
	if limits[0] > limits[1] {
		r.gap("nofile")
		return
	}
	r.Metrics["nofile_soft"], r.Metrics["nofile_hard"] = values[0], values[1]
	if floor > 0 {
		// systemd defaults to a low soft limit for select(2) compatibility.
		// Many runtimes raise it themselves. Only flag a restrictive ceiling.
		r.Metrics["nofile_soft_below_target"] = limits[0] < floor
		if limits[1] < floor {
			r.issue(warning, "limits.open_files", "caller", fmt.Sprintf("RLIMIT_NOFILE hard=%d < target=%d", limits[1], floor), "Check the launching shell's hard limit: ulimit -Hn")
		}
	}
}

func checkInotify(r *result, name, value string, floor uint64) {
	n, ok := number(value)
	if !ok {
		r.gap("inotify_" + name)
		return
	}
	r.Metrics["inotify_max_user_"+name] = n
	if n < floor {
		r.issue(warning, "limits."+name, "inotify", fmt.Sprintf("fs.inotify.max_user_%s=%d < target=%d", name, n, floor), "Check the matching NixOS boot.kernel.sysctl setting")
	}
}

// A v2 ancestor can enforce a tighter limit than the caller's own unit. Use
// its usage against its limit, not the leaf's usage against an ancestor cap.
func (d *doctor) cgroup(r *result) {
	path, ok := strings.CutPrefix(read("/proc/self/cgroup"), "0::/")
	if !ok || path != "" && !filepath.IsLocal(path) {
		r.gap("cgroup_v2")
		return
	}
	if path == "" {
		r.Metrics["in_root_cgroup"] = true
		return
	}
	checkCgroup(r, "/sys/fs/cgroup", path)
}

func checkCgroup(r *result, root, path string) {
	leaf := filepath.Join(root, path)
	var cpu float64
	var memoryGroup string
	for cur := leaf; cur != root; cur = filepath.Dir(cur) {
		// Controllers not delegated to this cgroup have no interface files.
		// An ancestor can still impose a finite cap on the whole subtree.
		data, err := os.ReadFile(cur + "/cgroup.controllers")
		if err != nil {
			r.gap("cgroup_controllers")
		}
		controllers := strings.Fields(string(data))
		if cur == leaf && err == nil {
			r.Metrics["controllers"] = controllers
		}
		for _, k := range []string{"pids", "memory"} {
			if err == nil && !slices.Contains(controllers, k) {
				continue
			}
			if cur == leaf {
				if current, valid := number(read(leaf + "/" + k + ".current")); valid {
					r.Metrics[k+"_current"] = current
				} else {
					r.gap(k + "_current")
				}
				event := "max"
				if k == "memory" {
					event = "oom_kill"
				}
				if n, valid := number(fields(read(leaf + "/" + k + ".events"))[event]); valid {
					r.Metrics[k+"_"+event+"_events"] = n
				} else {
					r.gap(k + "_events")
				}
			}
			raw := read(cur + "/" + k + ".max")
			if raw == "max" {
				continue
			}
			limit, a := number(raw)
			used, b := number(read(cur + "/" + k + ".current"))
			if !a || !b {
				r.gap(k + "_limit")
				continue
			}
			remaining := limit - min(used, limit)
			key := k + "_headroom"
			if old, ok := r.Metrics[key].(uint64); !ok || remaining < old {
				r.Metrics[key] = remaining
				r.Metrics[k+"_cap"] = limit
				if k == "memory" {
					memoryGroup = cur
				}
			}
		}
		if err == nil && !slices.Contains(controllers, "cpu") {
			continue
		}
		quota, period, ok := strings.Cut(read(cur+"/cpu.max"), " ")
		if ok && quota == "max" {
			continue
		}
		q, a := decimal(quota)
		p, b := decimal(period)
		if !a || !b || p == 0 {
			r.gap("cpu_quota")
			continue
		}
		if cpu == 0 || q/p < cpu {
			cpu = q / p
		}
	}
	if cpu > 0 {
		r.Metrics["cpu_quota_cores"] = cpu
	}
	if left, ok := r.Metrics["memory_headroom"].(uint64); ok {
		if n, valid := number(fields(read(memoryGroup + "/memory.events"))["oom_kill"]); valid {
			r.Metrics["limiting_group_oom_kill_events"] = n
		} else {
			r.gap("limiting_group_events")
		}
		if psi, valid := parsePSI(read(memoryGroup+"/memory.pressure"), "full"); valid {
			r.Metrics["limiting_group_full"] = psi
			// Usage includes reclaimable cache. Never infer exhaustion from
			// memory.current alone, even at the hard limit.
			limit := r.Metrics["memory_cap"].(uint64)
			threshold := min(limit/20, 512*MiB)
			if left <= threshold && psi.Ten >= 1 && psi.Minute >= 1 {
				detail := fmt.Sprintf("cgroup headroom=%d B (<= %d B); PSI full avg10=%g%% avg60=%g%% (both >= 1%%)", left, threshold, psi.Ten, psi.Minute)
				r.issue(warning, "limits.memory", "caller", detail, "Check memory.events in the caller's cgroup and ancestors")
			}
		} else {
			r.gap("limiting_group_pressure")
		}
	}
	if left, ok := r.Metrics["pids_headroom"].(uint64); ok && left < 16 {
		r.issue(warning, "limits.tasks", "caller", fmt.Sprintf("cgroup PID headroom=%d < 16", left), "Compare pids.current with pids.max in the caller's cgroup and ancestors")
	}
}
