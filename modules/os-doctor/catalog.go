package main

import "slices"

// The same catalog drives selection, help and field validation. Fields
// describe possible top-level metrics, not guarantees about a particular host.
type probe struct {
	id, purpose, fields string
	run                 func(*doctor, *result)
}

var checks = []probe{
	{"resources", "CPU load, tasks, available RAM, swap and zram. Swap use alone is not pressure.",
		"online_cpus load_1_5_15 load_1_per_cpu tasks blocked_tasks uptime_seconds memory_bytes memory_available_bytes swap_bytes swap_used_bytes zram_logical_bytes zram_ram_bytes", (*doctor).resources},
	{"pressure", "Linux PSI stall percentages over 10, 60 and 300 seconds.",
		"cpu_some memory_some memory_full io_some io_full", (*doctor).pressure},
	{"limits", "Cgroup headroom, inherited NOFILE, inotify and namespaces. Memory in bytes.",
		"controllers in_root_cgroup cpu_quota_cores memory_current memory_cap memory_headroom memory_oom_kill_events limiting_group_oom_kill_events limiting_group_full pids_current pids_cap pids_headroom pids_max_events nofile_soft nofile_hard nofile_soft_below_target inotify_max_user_watches inotify_max_user_instances max_user_namespaces", (*doctor).limits},
	{"storage", "Required mounts, writable space, inodes and Nix free-space targets on local filesystems.",
		"filesystems nix_min_free_bytes nix_target_bytes below_nix_target", (*doctor).storage},
	{"kernel", "Boot OOM and taint history, persistent ext4 errors and current NVMe state.",
		"release oom_kills_since_boot taint_bits taints ext4_errors_recorded nvme_controllers", (*doctor).kernel},
	{"power", "CPU temperature, battery thresholds and Pi undervoltage. Battery status and percent require a single battery.",
		"cpu_celsius sensor threshold_celsius recent_undervoltage system_batteries battery_percent battery_status battery_action_percent discharging", (*doctor).power},
	{"network", "Local links, default routes and Tailscale node/key state. No peer lookup or internet test.",
		"non_loopback_up running ipv4_defaults ipv6_defaults tailscale_state tailscale_online tailscale_key_expired tailscale_key_remaining_seconds", (*doctor).network},
	{"clock", "Kernel time synchronization with a 300s boot grace period.",
		"synchronized max_error_us boot_grace", (*doctor).clock},
	{"system", "System manager, failed units, required services and timer outcomes. A trigger is not a successful exit.",
		managerFields, (*doctor).system},
	{"user", "Session units, timers, linger and agent processes. On active desktops, verify the live Pi Roam UI over loopback.",
		managerFields + " graphical_session not_applicable linger_marker agent_services roam_http", (*doctor).userManager},
	{"journal", "This boot, system and user. error_entries counts priorities 0–3; by_kind also includes lower priorities. Records, not incidents.",
		"scope since until limit_per_scope journals entries_examined error_entries by_kind by_priority groups_omitted top_groups", (*doctor).journal},
	{"deployment", "Booted, active and selected NixOS generations. Do not reboot automatically.",
		"profile_generation nixos_version active_is_booted profile_is_active changed_boot_files device_tree_present", (*doctor).deployment},
	{"upgrade", "Upgrade service history across boots, failure stage and deployed input ages. Excludes manual switches.",
		"history_unit latest_outcome failure_hint last_success age_seconds older_events_omitted lock_sha256 input_age_seconds", (*doctor).upgrade},
	{"tools", "Resolve required commands and compare agent CLIs with deployed files. Never execute PATH entries.",
		"expected missing optional agents", (*doctor).tools},
	{"manifest", "Validate checkout instructions, lock and live Roam plugin metadata, not loaded plugins. Lock divergence is allowed.",
		"instructions_present lock_matches_deployment plugin_directories distinct_plugin_manifests plugin_problems", (*doctor).manifest},
	{"activity", "Sample CPU, disk, network and selected service cgroups for 500ms. Not a process inventory.",
		"sample_ms cpu_busy_percent disk_read_bytes_per_second disk_write_bytes_per_second network_rx_bytes_per_second network_tx_bytes_per_second sampled_services", (*doctor).activity},
}

const managerFields = "manager_state failed_units jobs expected_units expected_active expected_total expected_timers"

var groups = map[string][]string{
	"agents":       {"tools", "manifest", "limits", "user"},
	"capacity":     {"resources", "pressure", "limits", "storage"},
	"hardware":     {"kernel", "power"},
	"connectivity": {"network", "clock"},
	"services":     {"system", "user", "journal"},
	"updates":      {"deployment", "upgrade"},
}

func contains(probes []probe, id string) bool {
	return slices.ContainsFunc(probes, func(p probe) bool { return p.id == id })
}

// Groups can overlap. Select each check once, in catalog order.
type selection map[string]bool

func (want selection) add(selector string) bool {
	if ids := groups[selector]; ids != nil {
		for _, id := range ids {
			want[id] = true
		}
	} else if selector == "all" || selector == "default" || contains(checks, selector) {
		want[selector] = true
	} else {
		return false
	}
	return true
}

func (want selection) probes() []probe {
	var selected []probe
	for _, p := range checks {
		if want[p.id] || want["all"] || want["default"] && p.id != "activity" {
			selected = append(selected, p)
		}
	}
	return selected
}
