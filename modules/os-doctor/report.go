package main

import (
	"fmt"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

// Dynamic values cannot insert terminal controls or manufacture another line.
// This also escapes bidi controls and preserves invalid bytes as escapes.
func line(s string) string {
	if strings.IndexFunc(s, func(r rune) bool { return !unicode.IsPrint(r) || r == '\uFFFD' }) >= 0 {
		return strconv.Quote(s)
	}
	return s
}

// Choose the audience before formatting any private information. Selection and
// --fields only change the presentation, never the diagnosis or exit code.
func (r request) render(rep report) string {
	if r.mode == "share" {
		return rep.share(r.summary)
	}
	var b strings.Builder
	single := !r.summary && len(rep.Checks) == 1
	scope := fmt.Sprintf("%d checks", len(rep.Checks))
	if single {
		scope = line(rep.Checks[0].ID)
	} else if len(rep.Checks) == 1 {
		scope = "1 check"
	}
	fmt.Fprintf(&b, "%s · %s · %s", strings.ToUpper(rep.Status), scope, coverageLabel(rep.Coverage))
	if rep.Skipped > 0 && rep.Skipped != len(rep.Checks) {
		fmt.Fprintf(&b, " · %d skipped", rep.Skipped)
	}
	if rep.Profile != "host" {
		fmt.Fprintf(&b, " · %s policy", line(rep.Profile))
	}
	fmt.Fprintf(&b, " · %dms\n", rep.Duration)
	if r.summary {
		r.diagnosis(&b, rep)
		return b.String()
	}
	if !single {
		fmt.Fprintf(&b, "%s %s · %s\n", line(rep.Host), runtime.GOARCH, stamp(rep.Collected))
	}
	for _, row := range rep.Checks {
		if !single {
			fmt.Fprintf(&b, "\n%s: %s (%dms)\n", line(row.ID), row.Status, row.Duration)
		}
		row.details(&b, r.fields)
	}
	return b.String()
}

func coverageLabel(coverage string) string {
	if coverage == "skipped" {
		return "all skipped"
	}
	return coverage + " coverage"
}

func (r request) diagnosis(b *strings.Builder, rep report) {
	mixed := len(rep.Findings) > 0 && rep.Findings[0].Severity != rep.Findings[len(rep.Findings)-1].Severity
	for _, f := range rep.Findings {
		if mixed {
			b.WriteString(strings.ToUpper(f.Severity) + " ")
		}
		fmt.Fprintf(b, "%s (%s): %s\n", line(f.Check), line(f.Code), f.description())
		if f.Next != "" {
			fmt.Fprintf(b, "  Next: %s\n", line(f.Next))
		}
	}
	var affected []string
	for _, row := range rep.Checks {
		if row.Coverage != "complete" {
			row.gapLine(b, line(row.ID)+" ")
		}
		if row.Status != ok && row.Coverage != "skipped" && contains(checks, row.ID) {
			affected = append(affected, row.ID)
		}
	}
	if len(affected) == 0 || rep.Profile == "invalid" {
		return
	}
	// Only catalog IDs and typed values, never caller paths or finding text.
	if r.config != "" && r.config != "none" {
		fmt.Fprintf(b, "With the same --config, run: os-doctor %s", strings.Join(affected, " "))
	} else {
		fmt.Fprintf(b, "Evidence: os-doctor %s", strings.Join(affected, " "))
	}
	if r.config == "none" {
		b.WriteString(" --config none")
	}
	if slices.Contains(affected, "journal") {
		if r.since != defaultSince {
			fmt.Fprintf(b, " --since %s", span(r.since))
		}
		if r.limit != defaultEntries {
			fmt.Fprintf(b, " --limit %d", r.limit)
		}
	}
	if r.timeout > defaultTimeout {
		fmt.Fprintf(b, " --timeout %s", span(r.timeout))
	}
	b.WriteByte('\n')
}

func (f finding) description() string {
	if f.Subject == "" || f.Subject == f.Check {
		return line(f.Detail)
	}
	return line(f.Subject) + " — " + line(f.Detail)
}

func (r result) gapLine(b *strings.Builder, prefix string) {
	if r.Coverage == "skipped" {
		fmt.Fprintf(b, "%sskipped: %s\n", prefix, line(r.SkipReason))
		return
	}
	fmt.Fprintf(b, "%s%s: %s\n", prefix, r.Coverage, line(strings.Join(r.Gaps, ", ")))
	if r.Next != "" {
		fmt.Fprintf(b, "  %s\n", line(r.Next))
	}
}

func (r result) details(b *strings.Builder, fields []string) {
	if r.Coverage != "complete" {
		r.gapLine(b, "  ")
	}
	for _, f := range r.findings {
		label := line(f.Code)
		if f.Severity != r.Status {
			label = f.Severity + " " + label
		}
		fmt.Fprintf(b, "  %s: %s\n", label, f.description())
		if len(fields) == 0 && f.Next != "" {
			fmt.Fprintf(b, "  Next: %s\n", line(f.Next))
		}
	}
	if r.Coverage != "skipped" && r.ID != "profile" {
		evidence(b, r.Metrics, fields)
	}
}

func (r result) followUp() string {
	if r.ID == "profile" {
		return "Host expectations not applied. Verify policy readability, schema version and hostname."
	}
	for _, gap := range r.Gaps {
		switch {
		case gap == "timeout" || strings.HasSuffix(gap, ":timeout"):
			return "Retry separately or raise --timeout (max 30s)."
		case gap == "different_session_user":
			return "Run as the configured session user, not root."
		case strings.HasSuffix(gap, ":entry_limit"):
			return "Narrow --since or raise --limit (max 2000 per journal)."
		case gap == "failed_count_changed" || gap == "route_dump_interrupted":
			return "State changed during collection. Resample once after transitions settle."
		case gap == "no_confirmed_completion" || gap == "upgrade_history_limit" || gap == "unpaired_latest_upgrade":
			return "Retained service history is inconclusive. Check timer and service outcomes: os-doctor system"
		case strings.HasPrefix(gap, "input_timestamp:"):
			return "Compare deployed input timestamps with the system clock: os-doctor clock"
		case strings.HasPrefix(gap, "roam:"):
			return "Verify the Pi Roam desktop URL on 127.0.0.1:8799; a running process alone is not enough."
		case strings.HasPrefix(gap, "tailscale"):
			return "Check local daemon availability: systemctl --system is-active tailscaled.service"
		case strings.HasPrefix(gap, "nofile"):
			return "Verify the launching shell's limits with ulimit -Sn and ulimit -Hn."
		case strings.HasPrefix(gap, "unsupported_filesystem:"):
			return "Verify filesystem type via mount metadata. Do not probe a remote mount for capacity."
		}
	}
	switch r.ID {
	case "user", "system":
		return "Verify manager access: systemctl --" + r.ID + " show -p SystemState,NFailedUnits,NJobs"
	case "journal", "upgrade":
		return "Check journal access and retention in the affected scope. Missing records do not establish success."
	case "power":
		return "Verify sensor support in /sys/class/{thermal,hwmon,power_supply}."
	case "deployment":
		return "Compare /run/{booted,current}-system with /nix/var/nix/profiles/system. Defer reboot."
	case "manifest":
		return "Verify checkout metadata access in /etc/nixos without loading plugin code."
	case "tools":
		return "Compare PATH with the configured session user's deployed profile."
	case "activity":
		return "Resample stable hardware counters once. A missing rate is not zero."
	case "network":
		return "Verify local link state and routing policy; internet connectivity was not tested."
	case "limits":
		return "Verify delegated cgroup v2 controllers and /proc/sys limits for this caller."
	case "storage":
		return "Compare /proc/self/mountinfo with the required local filesystems."
	}
	return "Verify kernel support and read access to the named counters in /proc and /sys."
}
