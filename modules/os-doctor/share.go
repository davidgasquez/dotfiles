package main

import (
	"fmt"
	"slices"
	"strings"
)

// A projection, not redaction. New fields, gap strings and future findings
// are private unless explicitly reviewed. Even valid unit names can be paths.
var shareCodes = strings.Fields(`
	clock.unsynced
	deployment.artifact_missing deployment.boot_differs deployment.dtb_missing
	journal.recent_crash journal.recent_oom journal.restart_burst kernel.fault_history
	limits.instances limits.memory limits.open_files limits.tasks limits.user_namespaces limits.watches
	manifest.instructions manifest.lock_invalid manifest.lock_missing manifest.plugins memory.low memory.zram_inactive
	network.no_path power.low_battery power.temperature power.undervoltage
	pressure.io pressure.memory roam.unreachable
	storage.ext4_history storage.inodes storage.mount_missing storage.nvme_state
	storage.read_only storage.space storage.wrong_type
	systemd.condition systemd.degraded systemd.expected_inactive systemd.expected_missing
	systemd.failed systemd.load_error systemd.manager_state systemd.reload_pending
	systemd.restarting systemd.transition
	tailscale.expired tailscale.expiring tailscale.not_running tailscale.offline
	timer.job_failed timer.nonzero_exit timer.service_missing
	tools.missing tools.not_deployed tools.shadowed
	upgrade.failed upgrade.inputs_old upgrade.stale user.linger
`)

func sharedStatus(value string) string {
	switch value {
	case ok, warning, critical:
		return value
	}
	return unknown
}

func sharedCoverage(value string) string {
	switch value {
	case "complete", "partial", "skipped":
		return value
	}
	return "unavailable"
}

// Keep this independent of all local formatting, including the header. Only
// catalog IDs, fixed status/coverage labels and reviewed codes may reach it.
func (rep report) share(problems bool) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s · %s\n", strings.ToUpper(sharedStatus(rep.Status)), coverageLabel(sharedCoverage(rep.Coverage)))
	for _, row := range rep.Checks {
		if problems && row.Status == ok && row.Coverage == "complete" {
			continue
		}
		if row.ID != "profile" && !contains(checks, row.ID) {
			continue
		}
		fmt.Fprintf(&b, "%s: %s", row.ID, sharedStatus(row.Status))
		if row.Coverage != "complete" {
			fmt.Fprintf(&b, " (%s)", sharedCoverage(row.Coverage))
		}
		var codes []string
		for _, f := range row.findings {
			if slices.Contains(shareCodes, f.Code) && !slices.Contains(codes, f.Code) {
				codes = append(codes, f.Code)
				b.WriteString(" " + f.Code)
			}
		}
		b.WriteByte('\n')
	}
	return b.String()
}
