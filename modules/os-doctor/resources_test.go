package main

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
)

func TestMemoryAndPressure(t *testing.T) {
	for value, want := range map[string]string{"1800000": ok, "800000": warning, "120000": critical, "bad": unknown, "18000000": unknown} {
		r := fresh()
		memory(r, fields("MemTotal: 16000000 kB\nMemAvailable: "+value+" kB\nSwapTotal: 8000000 kB\nSwapFree: 0 kB"))
		assertStatus(t, r, want)
	}
	good := "some avg10=70.10 avg60=65.0 avg300=6.01 total=300\nfull avg300=1.5 avg60=1 avg10=2 total=500"
	if psi, ok := parsePSI(good, "full"); !ok || psi != (averages{2, 1, 1.5}) {
		t.Fatal(psi)
	}
	for _, bad := range []string{"", "some avg10=1 avg60=2 avg300=1", "full avg10=NaN avg60=0 avg300=0", "full avg10=1 avg60=0", "full avg10=101 avg60=0 avg300=0"} {
		if _, ok := parsePSI(bad, "full"); ok {
			t.Fatal(bad)
		}
	}
}

func TestMounts(t *testing.T) {
	table := mounts(`44 1 254:0 / / rw,noatime - ext4 /dev/root rw
53 1 254:0 /nix/store /nix/store ro,nosuid,nodev - ext4 /dev/root rw
54 1 10:1 / /boot rw - vfat /dev/esp rw
55 1 0:80 / /home rw - autofs automount rw
56 1 0:81 / /var rw - nfs server rw
57 1 0:82 / /mnt/sandbox rw - ntfs3 /dev/test rw
58 1 0:83 / /tmp rw - tmpfs tmpfs rw`)
	d := newDoctor("none")
	d.policy = policy{Mounts: map[string]string{"/": "ext4", "/boot": "vfat", "/tmp": "tmpfs"}, MinFree: "2G", MaxFree: "5G"}
	calls := []string{}
	stat := func(p string, v *syscall.Statfs_t) error {
		calls = append(calls, p)
		*v = syscall.Statfs_t{Blocks: 16 * GiB / 4096, Bavail: 4 * GiB / 4096, Frsize: 4096}
		return nil
	}
	r := fresh()
	d.checkMounts(r, table, stat)
	assertStatus(t, r, ok)
	if !slices.Equal(calls, []string{"/", "/boot", "/tmp"}) || r.Metrics["below_nix_target"] != true {
		t.Fatal(calls, r)
	}
	table["/"] = mount{"254:0", "ext4", true}
	delete(table, "/boot")
	r = fresh()
	d.checkMounts(r, table, stat)
	assertStatus(t, r, critical)
	if len(r.findings) != 2 {
		t.Fatal(r)
	}
	d.policy.Mounts = map[string]string{"/": "ext4", "/var/lib/nix-build": "tmpfs"}
	d.policy.MinFree = "4G"
	d.policy.MaxFree = "8G"
	r = fresh()
	d.capacity(r, volume{Path: "/", Total: 16 * GiB, Available: 3 * GiB, Nix: true})
	assertStatus(t, r, warning)
	r = fresh()
	d.capacity(r, volume{Path: "/", Total: 16 * GiB, Available: 10 * GiB, Inodes: 100, FreeInodes: 0})
	assertStatus(t, r, critical)
	r = fresh()
	d.capacity(r, volume{Path: "/boot", Total: GiB, Available: MiB})
	assertStatus(t, r, critical)
}

func TestCapacityThresholds(t *testing.T) {
	d := doctor{policy: policy{MinFree: "8G", MaxFree: "10G"}}
	for _, tc := range []struct {
		available uint64
		status    string
		threshold string
	}{
		{8 * GiB, ok, ""},
		{8*GiB - 1, warning, "8589934592"},
		{GiB, warning, "8589934592"},
		{GiB - 1, critical, "1073741824"},
	} {
		r := fresh()
		d.capacity(r, volume{Path: "/", Total: 50 * GiB, Available: tc.available, Nix: true})
		assertStatus(t, r, tc.status)
		if tc.threshold != "" && (len(r.findings) != 1 || !strings.Contains(r.findings[0].Detail, tc.threshold)) {
			t.Fatal(r.findings)
		}
	}
}

func TestKernelFaultLabels(t *testing.T) {
	r := fresh()
	checkTaints(r, 1<<0|1<<63)
	assertStatus(t, r, ok)
	r = fresh()
	checkTaints(r, 1<<0|1<<4|1<<14|1<<63)
	assertStatus(t, r, warning)
	if !slices.Equal(r.Metrics["taints"].([]string), []string{"proprietary_module", "machine_check", "soft_lockup", "other"}) || len(r.findings) != 1 {
		t.Fatal(r)
	}
	detail := r.findings[0].Detail
	if !strings.Contains(detail, "machine_check") || !strings.Contains(detail, "soft_lockup") || strings.Contains(detail, "oops") || strings.Contains(detail, "proprietary_module") {
		t.Fatal(detail)
	}
}

func TestPowerThresholds(t *testing.T) {
	r := fresh()
	temperature(r, "Tdie", 80, 85)
	temperature(r, "Tctl", 96.125, 95)
	if r.Metrics["sensor"] != "Tdie" || r.Metrics["threshold_celsius"] != 85.0 || len(r.findings) != 1 {
		t.Fatal(r)
	}
	if f := r.findings[0]; f.Subject != "Tctl" || !strings.Contains(f.Detail, "96.125") || !strings.Contains(f.Detail, "95") {
		t.Fatal(f)
	}
	d := doctor{}
	d.policy.Battery.Low, d.policy.Battery.Critical = 23, 12
	for capacity, threshold := range map[int]string{19: "23%", 8: "12%"} {
		r = fresh()
		d.battery(r, capacity, true)
		if len(r.findings) != 1 || !strings.Contains(r.findings[0].Detail, threshold) {
			t.Fatal(r.findings)
		}
	}
}

func TestPower(t *testing.T) {
	for _, s := range []string{"-274000", "0", "151000", "bad"} {
		if _, ok := millidegrees(s); ok {
			t.Fatal(s)
		}
	}
	path := t.TempDir()
	for name, value := range map[string]string{"temp1_label": "Tctl", "temp1_input": "96000", "temp1_crit": "95000", "temp2_label": "Tdie", "temp2_input": "81000"} {
		put(t, filepath.Join(path, name), value)
	}
	r := fresh()
	cpuTemp(r, path)
	assertStatus(t, r, warning)
	if r.Metrics["sensor"] != "Tdie" || r.Metrics["threshold_celsius"] != nil {
		t.Fatal(r)
	}
	d := newDoctor("none")
	d.policy.Battery.Low = 20
	d.policy.Battery.Critical = 10
	d.policy.Battery.Action = 5
	for _, tc := range []struct {
		n           int
		discharging bool
		want        string
	}{{80, false, ok}, {9, false, ok}, {15, true, warning}, {10, true, critical}, {5, true, critical}} {
		r = fresh()
		d.battery(r, tc.n, tc.discharging)
		assertStatus(t, r, tc.want)
	}
}

func TestDeployment(t *testing.T) {
	base := t.TempDir()
	a := filepath.Join(base, "active")
	b := filepath.Join(base, "booted")
	for _, dir := range []string{a, b} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		put(t, dir+"/nixos-version", "27.05")
		for _, k := range []string{"kernel", "kernel-modules", "initrd"} {
			put(t, base+"/"+k, "data")
			if err := os.Symlink(base+"/"+k, dir+"/"+k); err != nil {
				t.Fatal(err)
			}
		}
	}
	d := newDoctor("none")
	d.profile = "host"
	r := fresh()
	d.compare(r, b, a, a)
	assertStatus(t, r, ok)
	if r.Metrics["active_is_booted"] != false || r.Metrics["profile_is_active"] != true {
		t.Fatal(r)
	}
	r = fresh()
	d.compare(r, b, b, a)
	assertStatus(t, r, ok)
	d.policy.DeviceTree = "broadcom/pi.dtb"
	r = fresh()
	d.compare(r, b, a, a)
	assertStatus(t, r, critical)
	r = fresh()
	d.compare(r, b, b, a)
	assertStatus(t, r, unknown)
	d.policy.DeviceTree = ""
	if err := os.Remove(a + "/kernel"); err != nil {
		t.Fatal(err)
	}
	r = fresh()
	d.compare(r, b, a, a)
	assertStatus(t, r, critical)
	put(t, a+"/kernel", "other")
	r = fresh()
	d.compare(r, b, a, a)
	assertStatus(t, r, warning)
}

func TestDefaultRouteNeedsRunningLink(t *testing.T) {
	for _, tc := range []struct {
		output int
		flags  uint32
		want   string
	}{{1, 0, ok}, {2, 0, warning}, {1, 16, warning}, {1, syscall.RTNH_F_DEAD, warning}, {0, 0, unknown}} {
		b, err := binary.Append(nil, binary.NativeEndian, syscall.RtMsg{Family: syscall.AF_INET, Type: syscall.RTN_UNICAST, Flags: tc.flags})
		if err != nil {
			t.Fatal(err)
		}
		if tc.output > 0 {
			b, _ = binary.Append(b, binary.NativeEndian, syscall.RtAttr{Len: 8, Type: syscall.RTA_OIF})
			b = binary.NativeEndian.AppendUint32(b, uint32(tc.output))
		}
		r := fresh()
		checkRoutes(r, []syscall.NetlinkMessage{{Header: syscall.NlMsghdr{Type: syscall.RTM_NEWROUTE}, Data: b}}, map[int]bool{1: true})
		assertStatus(t, r, tc.want)
	}
}

func TestActivity(t *testing.T) {
	busy, total, ok := cpuTicks("cpu 1 2 3 4 5 6 7 8 9 10")
	if !ok || busy != 27 || total != 36 {
		t.Fatal(busy, total)
	}
	if _, _, ok := cpuTicks("cpu 1 2 x 4 5 6 7 8"); ok {
		t.Fatal("invalid counter")
	}
	before := map[string][2]uint64{"a": {100, 200}}
	after := map[string][2]uint64{"a": {200, 500}}
	if x, y, ok := rates(before, after, 0.5); !ok || x != 200 || y != 600 {
		t.Fatal(x, y)
	}
	if _, _, ok := rates(after, before, 0.5); ok {
		t.Fatal("counter went backwards")
	}
	if _, _, ok := rates(before, nil, 1); ok {
		t.Fatal("disappeared device")
	}
}

func TestUnobservedCounters(t *testing.T) {
	dir := t.TempDir()
	put(t, dir+"/zram", "10 20 30")
	put(t, dir+"/ext4", "2")
	for _, missing := range []bool{false, true} {
		r := fresh()
		zram, ext4, load := []string{dir + "/zram"}, []string{dir + "/ext4"}, []string{"0", "1", "2"}
		if missing {
			zram = append(zram, dir+"/absent")
			ext4 = append(ext4, dir+"/absent")
			load[2] = "bad"
		}
		loadMetrics(r, 2, load)
		zramMetrics(r, zram)
		ext4Errors(r, ext4)
		assertStatus(t, r, warning) // The readable ext4 counter is positive.
		for _, k := range []string{"zram_logical_bytes", "zram_ram_bytes", "ext4_errors_recorded", "load_1_5_15", "load_1_per_cpu"} {
			if _, has := r.Metrics[k]; has == missing {
				t.Fatal(k, r)
			}
		}
		if missing && len(r.Gaps) != 3 {
			t.Fatal(r)
		}
	}
}

func TestBatteryEvidenceIsCoherent(t *testing.T) {
	d := newDoctor("none")
	a, b := t.TempDir(), t.TempDir()
	for _, dir := range []string{a, b} {
		put(t, dir+"/type", "Battery")
	}
	put(t, a+"/capacity", "5")
	put(t, a+"/status", "Discharging")
	put(t, b+"/capacity", "80")
	put(t, b+"/status", "Unknown")
	for _, paths := range [][]string{{a}, {b}, {a, b}, {b, a}} {
		r := fresh()
		d.batteries(r, paths)
		if len(paths) == 1 && paths[0] == b {
			assertStatus(t, r, unknown)
		} else {
			assertStatus(t, r, critical)
		}
		if len(paths) == 2 && (r.Metrics["system_batteries"] != 2 || r.Metrics["battery_percent"] != nil || r.Metrics["battery_status"] != nil || r.Metrics["discharging"] != nil) {
			t.Fatal(r)
		}
	}
}
