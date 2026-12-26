package main

import (
	"fmt"
	"maps"
	"slices"
	"strings"
	"syscall"
)

type mount struct {
	device, kind string
	readOnly     bool
}

func mounts(data string) map[string]mount {
	out := map[string]mount{}
	for line := range strings.SplitSeq(data, "\n") {
		left, right, ok := strings.Cut(line, " - ")
		a, b := strings.Fields(left), strings.Fields(right)
		if !ok || len(a) < 6 || len(b) < 3 || !safeMount.MatchString(a[4]) {
			continue
		}
		out[a[4]] = mount{a[2], b[0], slices.Contains(strings.Split(a[5], ","), "ro") || slices.Contains(strings.Split(b[2], ","), "ro")}
	}
	return out
}

func local(kind string) bool {
	switch kind {
	case "ext2", "ext3", "ext4", "vfat", "btrfs", "xfs", "tmpfs", "f2fs", "zfs", "overlay", "bcachefs":
		return true
	}
	return false
}

type volume struct {
	Path       string
	Type       string
	Total      uint64
	Available  uint64
	Inodes     uint64
	FreeInodes uint64
	ReadOnly   bool
	Nix        bool
}

func (d *doctor) storage(r *result) {
	table := mounts(read("/proc/self/mountinfo"))
	if _, ok := table["/"]; !ok {
		r.gap("mount_table")
		return
	}
	d.checkMounts(r, table, syscall.Statfs)
}

func (d *doctor) checkMounts(r *result, table map[string]mount, stat func(string, *syscall.Statfs_t) error) {
	wanted := map[string]string{"/": "", "/boot": "", "/run": "", "/tmp": "", "/home": "", "/var": "", "/nix": "", "/nix/store": "", "/var/lib/nix-build": ""}
	maps.Copy(wanted, d.policy.Mounts)
	nix := table["/"].device
	for _, path := range []string{"/nix", "/nix/store"} {
		if m, ok := table[path]; ok {
			nix = m.device
		}
	}
	seen := map[string]bool{}
	volumes := []volume{}
	for _, path := range slices.Sorted(maps.Keys(wanted)) {
		m, found := table[path]
		required := wanted[path] != "" || path == "/"
		if !found {
			if required {
				r.issue(critical, "storage.mount_missing", path, "Required mount absent from mountinfo", "Check failed mounts: systemctl --no-pager --failed --type=mount")
			}
			continue
		}
		if expected := wanted[path]; expected != "" && expected != "auto" && m.kind != expected {
			detail := "Expected " + expected
			if local(m.kind) {
				detail += ", found " + m.kind
			}
			r.issue(warning, "storage.wrong_type", path, detail, "Compare findmnt FSTYPE with NixOS fileSystems for this target")
		}
		// The Nix store is normally a read-only bind mount of a writable filesystem.
		if m.readOnly && path != "/nix/store" && (required || path == "/nix" || path == "/var") {
			r.issue(critical, "storage.read_only", path, "Read-only mount; expected writable", "Check NixOS fileSystems options for an explicit ro flag")
		}
		if !local(m.kind) {
			if required || m.device == nix {
				r.gap("unsupported_filesystem:" + path)
			}
			continue
		}
		if seen[m.device] {
			continue
		}
		var st syscall.Statfs_t
		if stat(path, &st) != nil || st.Blocks == 0 || st.Bavail > st.Blocks || st.Frsize <= 0 || st.Ffree > st.Files {
			r.gap("capacity:" + path)
			continue
		}
		seen[m.device] = true
		unit := uint64(st.Frsize)
		v := volume{path, m.kind, st.Blocks * unit, st.Bavail * unit, st.Files, st.Ffree, m.readOnly, nix == m.device}
		volumes = append(volumes, v)
		d.capacity(r, v)
	}
	r.Metrics["filesystems"] = volumes
}

func (d *doctor) capacity(r *result, v volume) {
	floor, target := uint64(0), uint64(0)
	if v.Nix && d.policy.MinFree != "" {
		floor = parseSize(d.policy.MinFree)
		target = parseSize(d.policy.MaxFree)
		r.Metrics["nix_min_free_bytes"] = floor
		r.Metrics["nix_target_bytes"] = target
		r.Metrics["below_nix_target"] = v.Available < target
	}
	level, threshold := warning, max(min(v.Total/10, 10*GiB), floor)
	// Always flag zero available bytes even if 2% rounds down to zero.
	if severe := max(min(v.Total/50, GiB), 1); v.Available < severe {
		level, threshold = critical, severe
	}
	if v.Available < threshold {
		source := ""
		if level == warning && threshold == floor {
			source = " Nix min-free"
		}
		detail := fmt.Sprintf("Available=%d/%d B (< %d B%s)", v.Available, v.Total, threshold, source)
		r.issue(level, "storage.space", v.Path, detail, "Recheck local free bytes: df -l -B1")
	}
	if v.Inodes == 0 {
		return
	}
	free := float64(v.FreeInodes) / float64(v.Inodes)
	if free < 0.05 {
		level, percent := warning, 5
		if free < 0.01 {
			level, percent = critical, 1
		}
		r.issue(level, "storage.inodes", v.Path, fmt.Sprintf("Free inodes=%d/%d (< %d%%)", v.FreeInodes, v.Inodes, percent), "Recheck local inode usage: df -il")
	}
}
