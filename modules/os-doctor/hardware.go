package main

import (
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
)

var taints = []string{"proprietary_module", "forced_module", "unsupported_cpu", "forced_unload", "machine_check", "bad_page", "userspace", "oops", "acpi_override", "kernel_warning", "staging_driver", "firmware_workaround", "out_of_tree_module", "unsigned_module", "soft_lockup", "live_patch", "auxiliary", "randstruct", "in_kernel_test", "fwctl"}

func checkTaints(r *result, bits uint64) {
	labels := []string{}
	var faults []string
	for i, name := range taints {
		if bits&(1<<i) == 0 {
			continue
		}
		labels = append(labels, name)
		switch name {
		case "machine_check", "bad_page", "oops", "soft_lockup":
			faults = append(faults, name)
		}
	}
	if bits>>len(taints) != 0 {
		labels = append(labels, "other")
	}
	r.Metrics["taint_bits"] = bits
	r.Metrics["taints"] = labels
	if len(faults) > 0 {
		r.issue(warning, "kernel.fault_history", "since boot", strings.Join(faults, ", ")+"; taints persist until reboot", "Check recent kernel_error counts: os-doctor journal")
	}
}

func (d *doctor) kernel(r *result) {
	if release := read("/proc/sys/kernel/osrelease"); safeToken.MatchString(release) {
		r.Metrics["release"] = release
	} else {
		r.gap("kernel_release")
	}
	if v, ok := number(fields(read("/proc/vmstat"))["oom_kill"]); ok {
		r.Metrics["oom_kills_since_boot"] = v
	} else {
		r.gap("oom_counter")
	}
	if bits, ok := number(read("/proc/sys/kernel/tainted")); ok {
		checkTaints(r, bits)
	} else {
		r.gap("kernel_taint")
	}
	paths, _ := filepath.Glob("/sys/fs/ext4/*/errors_count")
	ext4Errors(r, paths)
	paths, _ = filepath.Glob("/sys/class/nvme/*/state")
	if len(paths) > 0 {
		r.Metrics["nvme_controllers"] = len(paths)
	}
	bad := 0
	for _, p := range paths {
		switch read(p) {
		case "live":
		case "":
			r.gap("nvme_state")
		default:
			bad++
		}
	}
	if bad > 0 {
		r.issue(warning, "storage.nvme_state", "NVMe", fmt.Sprintf("controllers outside live state: %d", bad), "Recheck /sys/class/nvme/*/state")
	}
}

func ext4Errors(r *result, paths []string) {
	var total uint64
	complete := true
	for _, p := range paths {
		if n, ok := number(read(p)); ok {
			total += n
		} else {
			complete = false
			r.gap("ext4_counter")
		}
	}
	if len(paths) > 0 && complete {
		r.Metrics["ext4_errors_recorded"] = total
	}
	if total != 0 {
		r.issue(warning, "storage.ext4_history", "ext4", fmt.Sprintf("%d recorded errors observed; may predate boot", total), "Compare /sys/fs/ext4/*/last_error_time with boot time")
	}
}

func (d *doctor) power(r *result) {
	// Do not probe arbitrary hwmon inputs: NVMe readers can issue SMART
	// commands and discrete GPU readers can wake a suspended graphics card.
	hw, _ := filepath.Glob("/sys/class/hwmon/hwmon*")
	for _, path := range hw {
		switch read(path + "/name") {
		case "k10temp", "coretemp":
			cpuTemp(r, path)
		case "rpi_volt":
			if v, ok := number(read(path + "/in0_lcrit_alarm")); ok {
				r.Metrics["recent_undervoltage"] = v != 0
				if v != 0 {
					r.issue(warning, "power.undervoltage", "Pi", "rpi_volt reported recent undervoltage", "Recheck at current load: os-doctor power")
				}
			} else {
				r.gap("undervoltage_alarm")
			}
		}
	}
	if _, present := r.Metrics["recent_undervoltage"]; !present && strings.Contains(d.policy.DeviceTree, "rpi-5") {
		r.gap("undervoltage_alarm")
	}
	if _, ok := r.Metrics["cpu_celsius"]; !ok {
		paths, _ := filepath.Glob("/sys/class/thermal/thermal_zone*")
		for _, p := range paths {
			kind := read(p + "/type")
			if kind != "cpu-thermal" && kind != "cpu_thermal" && kind != "x86_pkg_temp" {
				continue
			}
			if val, ok := millidegrees(read(p + "/temp")); ok {
				limit := 0.0
				if strings.Contains(d.policy.DeviceTree, "rpi-5") {
					limit = 80
				}
				temperature(r, kind, val, limit)
				break
			}
		}
	}
	if _, ok := r.Metrics["cpu_celsius"]; !ok {
		r.gap("cpu_temperature_unsupported")
	}
	batteries, _ := filepath.Glob("/sys/class/power_supply/*")
	d.batteries(r, batteries)
}

func (d *doctor) batteries(r *result, batteries []string) {
	count := 0
	for _, p := range batteries {
		if read(p+"/type") != "Battery" || read(p+"/scope") == "Device" || read(p+"/present") == "0" {
			continue
		}
		count++
		capacity, ok := number(read(p + "/capacity"))
		status := read(p + "/status")
		if !ok || capacity > 100 || status == "" {
			r.gap("battery_state")
			continue
		}
		switch status {
		case "Discharging", "Charging", "Full", "Not charging":
			r.Metrics["battery_status"] = status
			d.battery(r, int(capacity), status == "Discharging")
		default:
			r.gap("battery_power_source")
			r.Metrics["battery_percent"] = capacity
		}
	}
	if count == 0 && d.policy.Battery.Low > 0 {
		r.gap("expected_battery_missing")
	}
	// These are single-battery fields. Never combine one battery's capacity
	// with another's state. Individual low-charge warnings still apply.
	if count > 1 {
		delete(r.Metrics, "battery_status")
		delete(r.Metrics, "battery_percent")
		delete(r.Metrics, "discharging")
	}
	r.Metrics["system_batteries"] = count
}

func (d *doctor) battery(r *result, capacity int, discharging bool) {
	b := d.policy.Battery
	if b.Low == 0 {
		b.Low = 20
		b.Critical = 10
	}
	r.Metrics["battery_percent"] = capacity
	r.Metrics["discharging"] = discharging
	if b.Action != 0 {
		r.Metrics["battery_action_percent"] = b.Action
	}
	if discharging && capacity <= b.Low {
		level, limit := warning, b.Low
		if capacity <= b.Critical {
			level, limit = critical, b.Critical
		}
		r.issue(level, "power.low_battery", "battery", fmt.Sprintf("Discharging at %d%% (<= %d%%)", capacity, limit), "Check external power in /sys/class/power_supply/*/online")
	}
}

func millidegrees(s string) (float64, bool) {
	n, err := strconv.Atoi(s)
	return float64(n) / 1000, err == nil && n > 0 && n <= 150000
}

func cpuTemp(r *result, path string) {
	names, _ := filepath.Glob(path + "/temp*_label")
	for _, file := range names {
		label := read(file)
		if label != "Tctl" && label != "Tdie" && label != "Package id 0" {
			continue
		}
		prefix := strings.TrimSuffix(file, "label")
		if val, ok := millidegrees(read(prefix + "input")); ok {
			limit, _ := millidegrees(read(prefix + "crit"))
			temperature(r, label, val, limit)
		}
	}
}

func temperature(r *result, name string, temp, limit float64) {
	// Keep Tdie as the preferred reading, but still check Tctl's own limit.
	if r.Metrics["sensor"] != "Tdie" || name != "Tctl" {
		r.Metrics["cpu_celsius"] = temp
		r.Metrics["sensor"] = name
		delete(r.Metrics, "threshold_celsius")
		if limit > 0 {
			r.Metrics["threshold_celsius"] = limit
		}
	}
	if limit > 0 && temp >= limit {
		r.issue(warning, "power.temperature", name, fmt.Sprintf("%g°C >= %g°C; one sample cannot confirm throttling", temp, limit), "Recheck at current load: os-doctor power")
	}
}
