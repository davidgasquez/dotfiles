package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

var generation = regexp.MustCompile(`^system-([0-9]+)-link$`)

func (d *doctor) deployment(r *result) {
	d.compare(r, "/run/booted-system", "/run/current-system", "/nix/var/nix/profiles/system")
}
func (d *doctor) compare(r *result, booted, active, profile string) {
	if link, err := os.Readlink(profile); err == nil {
		if match := generation.FindStringSubmatch(filepath.Base(link)); match != nil {
			if n, err := strconv.Atoi(match[1]); err == nil {
				r.Metrics["profile_generation"] = n
			}
		}
	}
	if version := read(active + "/nixos-version"); safeToken.MatchString(version) {
		r.Metrics["nixos_version"] = version
	} else {
		r.gap("active_version")
	}
	a, ae := filepath.EvalSymlinks(active)
	b, be := filepath.EvalSymlinks(booted)
	p, pe := filepath.EvalSymlinks(profile)
	if ae != nil {
		r.gap("active_system")
	}
	if be != nil {
		r.gap("booted_system")
	}
	if pe != nil {
		r.gap("selected_profile")
	}
	if ae == nil && be == nil {
		r.Metrics["active_is_booted"] = a == b
	}
	if ae == nil && pe == nil {
		r.Metrics["profile_is_active"] = a == p
	}
	if be == nil && pe == nil {
		changes := d.changedArtifacts(r, b, p)
		r.Metrics["changed_boot_files"] = changes
		if len(changes) > 0 {
			r.issue(warning, "deployment.boot_differs", "selected profile", "Changed since boot: "+strings.Join(changes, ", ")+". Do not reboot automatically.", "Verify the selected generation and boot entry.")
		}
	}
	if pe == nil && d.policy.DeviceTree != "" {
		// A boot-only upgrade may have changed the DTB name as well.
		if a != p {
			r.gap("selected_device_tree_policy")
			return
		}
		info, err := os.Stat(filepath.Join(p, "dtbs", d.policy.DeviceTree))
		switch {
		case os.IsNotExist(err) || err == nil && (!info.Mode().IsRegular() || info.Size() == 0):
			r.issue(critical, "deployment.dtb_missing", "device tree", "Selected generation lacks a usable configured DTB", "Verify the Pi device tree and boot entry before any reboot.")
		case err != nil:
			r.gap("device_tree")
		default:
			r.Metrics["device_tree_present"] = true
		}
	}
}

// Mirror the NixOS auto-upgrade comparison, not the whole system path: a
// userspace-only switch does not imply a pending kernel change.
func (d *doctor) changedArtifacts(r *result, booted, selected string) []string {
	changes := []string{}
	for _, file := range []string{"kernel", "kernel-modules", "initrd"} {
		a, ae := filepath.EvalSymlinks(filepath.Join(booted, file))
		b, be := filepath.EvalSymlinks(filepath.Join(selected, file))
		if os.IsNotExist(be) && d.profile == "host" {
			r.issue(critical, "deployment.artifact_missing", file, "Boot artifact missing from selected generation", "Verify the selected system profile and boot entry before any reboot.")
		} else if ae != nil || be != nil {
			r.gap("boot_file:" + file)
		} else if a != b {
			changes = append(changes, file)
		}
	}
	return changes
}
