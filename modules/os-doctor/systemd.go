package main

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"time"
)

// A redacted label can itself look like a unit (e.g. other.mount). Only
// literal names may be used in commands, never instance or path labels.
func unitIdentity(name string) (label string, literal bool) {
	if strings.HasPrefix(name, "app-") || strings.HasPrefix(name, "run-") {
		return "other-unit", false
	}
	if base, _, instance := strings.Cut(name, "@"); instance {
		if safeToken.MatchString(base) && strings.HasSuffix(name, ".service") {
			return base + "@….service", false
		}
		return "instance", false
	}
	if !safeUnit.MatchString(name) {
		return "other-unit", false
	}
	switch suffix := name[strings.LastIndexByte(name, '.'):]; suffix {
	case ".mount", ".automount", ".device", ".scope", ".swap", ".path":
		return "other" + suffix, false
	}
	return name, true
}

func unitLabel(name string) string {
	label, _ := unitIdentity(name)
	return label
}

const (
	maxUnitFindings   = 32
	unitLoadFields    = "LoadState,UnitFileState,NeedDaemonReload"
	serviceExitFields = "ActiveState,Result,ExecMainCode,ExecMainStatus,ExecMainExitTimestamp"
	restartFields     = "ActiveState,SubState,Result,Restart,NRestarts"
)

func showUnit(scope, name, fields string) string {
	if _, literal := unitIdentity(name); !literal {
		return "Inspect " + fields + " on the redacted " + strings.TrimPrefix(scope, "--") + " unit locally"
	}
	return "systemctl " + scope + " show -p " + fields + " -- " + name
}

func properties(data string) map[string]string {
	props := map[string]string{}
	for line := range strings.SplitSeq(data, "\n") {
		if k, v, ok := strings.Cut(line, "="); ok {
			props[k] = v
		}
	}
	return props
}

func (d *doctor) system(r *result) {
	d.manager(r, "--system", d.policy.System, d.policy.SystemTimers, nil)
}
func (d *doctor) userManager(r *result) {
	if !d.owner() {
		r.gap("different_session_user")
		d.manager(r, "--user", nil, nil, nil)
		return
	}
	d.manager(r, "--user", d.policy.Session, d.policy.UserTimers, d.policy.Graphical)
	if d.policy.Linger {
		checkLinger(r, "/var/lib/systemd/linger/"+d.policy.User)
	}
}

// A running manager alone does not tell us whether it survives logout.
func checkLinger(r *result, path string) {
	info, err := os.Lstat(path)
	if err != nil && !os.IsNotExist(err) {
		r.gap("linger_marker")
		return
	}
	enabled := err == nil && info.Mode().IsRegular()
	r.Metrics["linger_marker"] = enabled
	if !enabled {
		r.issue(warning, "user.linger", "user manager", "Linger marker missing; jobs may stop at logout", `loginctl show-user -p Linger "$(id -u)"`)
	}
}

type unitState struct {
	Unit   string `json:"unit"`
	Load   string `json:"load"`
	Active string `json:"active"`
	Sub    string `json:"sub"`
}

func (d *doctor) manager(r *result, scope string, expected, timers, graphical []string) {
	ctl := func(args ...string) ([]byte, string) {
		return d.run(d.ctx, "systemctl", append([]string{scope, "--no-pager", "--no-ask-password", "--timestamp=unix"}, args...)...)
	}
	data, reason := ctl("show", "-p", "SystemState,NFailedUnits,NJobs")
	if reason != "" {
		r.gap("manager:" + reason)
		if len(data) == 0 {
			return
		}
	}
	props := properties(string(data))
	state := props["SystemState"]
	failed, valid := number(props["NFailedUnits"])
	if valid {
		r.Metrics["failed_units"] = failed
	} else {
		r.gap("failed_count")
	}
	if v, ok := number(props["NJobs"]); ok {
		r.Metrics["jobs"] = v
	}
	snapshot := unitSnapshot{
		result: r, scope: scope,
		seen: map[string]bool{}, units: map[string]map[string]string{},
	}
	switch state {
	case "running", "degraded":
	case "initializing", "starting", "stopping", "maintenance":
		r.issue(warning, "systemd.manager_state", r.ID, "SystemState="+state, "systemctl "+scope+" show -p SystemState,NJobs,Progress")
	default:
		state = "unknown"
		r.gap("manager_state")
	}
	r.Metrics["manager_state"] = state
	data, reason = ctl("list-units", "--no-legend", "--plain", "-o", "json", "--state=failed,auto-restart,auto-restart-queued,error,bad-setting")
	var problems []unitState
	if reason != "" {
		r.gap("unit_list:" + reason)
	}
	if json.Unmarshal(data, &problems) != nil || problems == nil {
		r.gap("unit_list_format")
	}
	known := slices.Concat(expected, timers, graphical)
	for _, name := range timers {
		known = append(known, strings.TrimSuffix(name, ".timer")+".service")
	}
	if len(graphical) > 0 {
		known = append(known, "graphical-session.target")
	}
	desktop := scope == "--user" && d.policy.Desktop && slices.Contains(graphical, "pi-roam.service")
	if desktop {
		known = append(known, "chrome-background.service", "t3code.service")
	}
	// Use one bounded property query, including failed services outside policy.
	// List findings must survive an incomplete or failed second observation.
	slices.SortFunc(problems, func(a, b unitState) int { return strings.Compare(a.Unit, b.Unit) })
	query := known
	for _, u := range problems[:min(len(problems), maxUnitFindings)] {
		_, literal := unitIdentity(u.Unit)
		if literal && u.Active == "failed" && strings.HasSuffix(u.Unit, ".service") && !slices.Contains(known, u.Unit) {
			query = append(query, u.Unit)
		}
	}
	if len(query) > 0 {
		snapshot.loadUnits(ctl, query)
	}
	observed := snapshot.checkFailures(problems, expected, known)
	if valid && observed != failed {
		r.gap("failed_count_changed")
	}
	if (state == "degraded" || failed > 0) && observed == 0 {
		detail := "SystemState=degraded; no failed units listed"
		if failed > 0 {
			detail = fmt.Sprintf("NFailedUnits=%d; no failed units listed", failed)
		}
		r.issue(warning, "systemd.degraded", r.ID, detail, "systemctl "+scope+" show -p SystemState,NFailedUnits")
	}
	if len(known) == 0 || len(snapshot.units) == 0 {
		return
	}
	snapshot.checkExpected(expected, timers, graphical)
	if scope == "--user" {
		d.agentServices(r, snapshot.units, desktop && r.Metrics["graphical_session"] == true)
	}
}

// Share the two manager views so a failed unit is reported once, even
// when it is also required by the host profile or triggered by a timer.
type unitSnapshot struct {
	*result
	scope string
	seen  map[string]bool
	units map[string]map[string]string
}

func (s unitSnapshot) loadUnits(ctl func(...string) ([]byte, string), query []string) {
	const keys = "Id,LoadState,ActiveState,SubState,Result,Unit,NRestarts,ConditionResult,ConditionTimestamp," +
		"LastTriggerUSec,NextElapseUSecRealtime,ExecMainExitTimestamp,ExecMainCode,ExecMainStatus,SuccessExitStatus," +
		"NeedDaemonReload,MemoryCurrent,TasksCurrent,MainPID"
	data, reason := ctl(append([]string{"show", "-p", keys, "--"}, query...)...)
	if reason != "" {
		s.gap("unit_details:" + reason)
	}
	for block := range strings.SplitSeq(strings.TrimSpace(string(data)), "\n\n") {
		p := properties(block)
		if id := p["Id"]; id != "" {
			s.units[id] = p
		} else if reason == "" {
			s.gap("unit_details_format")
		}
	}
}

// ExecMainStatus can be a signal number. Only CLD_EXITED records an exit code.
func lastExit(p map[string]string) (uint64, bool) {
	_, exited := timestamp(p["ExecMainExitTimestamp"])
	n, valid := number(p["ExecMainStatus"])
	return n, exited && p["ExecMainCode"] == "1" && valid && n <= 255
}

func failureDetail(p map[string]string) string {
	if n, ok := lastExit(p); ok && p["ActiveState"] == "failed" {
		return fmt.Sprintf("ActiveState=failed; last exit %d", n)
	}
	return "ActiveState=failed"
}

func (s unitSnapshot) checkFailures(problems []unitState, expected, known []string) uint64 {
	var count uint64
	for _, u := range problems {
		if u.Unit == "" {
			s.gap("unit_identifier")
			continue
		}
		level, code, detail := warning, "systemd.failed", ""
		fields := "ActiveState,SubState,Result"
		switch {
		case u.Active == "failed":
			count++
			detail = failureDetail(s.units[u.Unit])
			if s.scope == "--system" && slices.Contains(expected, u.Unit) {
				level = critical
			}
			if strings.HasSuffix(u.Unit, ".service") {
				fields = serviceExitFields
			}
		case u.Sub == "auto-restart" || u.Sub == "auto-restart-queued":
			code = "systemd.restarting"
			detail = "SubState=" + u.Sub + "; loop unconfirmed"
			fields = restartFields
		case u.Load == "error" || u.Load == "bad-setting":
			code = "systemd.load_error"
			detail = "LoadState=" + u.Load
			fields = unitLoadFields
		default:
			s.gap("unit_state")
			continue
		}
		s.seen[u.Unit] = true
		if len(s.findings) < maxUnitFindings || slices.Contains(known, u.Unit) {
			s.issue(level, code, unitLabel(u.Unit), detail, showUnit(s.scope, u.Unit, fields))
		} else {
			s.gap("unit_findings_truncated")
		}
	}
	return count
}

func (s unitSnapshot) checkExpected(expected, timers, graphical []string) {
	if len(graphical) > 0 {
		switch s.units["graphical-session.target"]["ActiveState"] {
		case "active":
			s.Metrics["graphical_session"] = true
			expected = slices.Concat(expected, graphical)
		case "inactive":
			s.Metrics["graphical_session"] = false
			labels := make([]string, len(graphical))
			for i, unit := range graphical {
				labels[i] = unitLabel(unit)
			}
			s.Metrics["not_applicable"] = labels
		default:
			s.gap("graphical_session")
		}
	}
	active := 0
	observations := map[string]metrics{}
	for _, name := range slices.Concat(expected, timers) {
		p := s.units[name]
		if p["LoadState"] == "" || p["ActiveState"] == "" {
			s.gap("unit:" + unitLabel(name))
			continue
		}
		isTimer := strings.HasSuffix(name, ".timer")
		m := metrics{}
		observations[name] = m
		for _, key := range []string{"ActiveState", "SubState", "LoadState"} {
			if safeToken.MatchString(p[key]) {
				m[key] = p[key]
			} else {
				s.gap("unit_fields:" + unitLabel(name))
			}
		}
		if mem, valid := number(p["MemoryCurrent"]); valid {
			m["memory_bytes"] = mem
		}
		if tasks, valid := number(p["TasksCurrent"]); valid {
			m["tasks"] = tasks
		}
		if restarts, valid := number(p["NRestarts"]); valid && restarts > 0 {
			m["restarts"] = restarts
		}
		if p["NeedDaemonReload"] == "yes" {
			s.issue(warning, "systemd.reload_pending", unitLabel(name), "NeedDaemonReload=yes; disk differs from loaded unit", showUnit(s.scope, name, "NeedDaemonReload,FragmentPath,DropInPaths"))
		}
		if isTimer {
			s.checkTimer(name, p, m)
		}
		if p["ActiveState"] == "active" && p["LoadState"] == "loaded" {
			active++
			continue
		}
		if s.seen[name] {
			continue
		}
		level, code, detail := warning, "systemd.expected_inactive", "ActiveState!=active"
		fields := "ActiveState,SubState,Result,InactiveEnterTimestamp"
		if isTimer {
			fields = "ActiveState,SubState,LastTriggerUSec,NextElapseUSecRealtime,NextElapseUSecMonotonic"
		}
		switch {
		case p["LoadState"] != "loaded":
			code = "systemd.expected_missing"
			detail = "LoadState!=loaded"
			if p["LoadState"] == "not-found" || p["LoadState"] == "masked" {
				detail = "LoadState=" + p["LoadState"]
			}
			fields = unitLoadFields
		case p["ActiveState"] == "activating" || p["ActiveState"] == "deactivating" || p["ActiveState"] == "reloading":
			code = "systemd.transition"
			detail = "ActiveState=" + p["ActiveState"] + "; may be transient"
			fields = "ActiveState,SubState,StateChangeTimestamp,Job"
		case conditionSkipped(p):
			code = "systemd.condition"
			detail = "Start skipped: ConditionResult=no"
			if p["Result"] == "exec-condition" {
				detail = "Start skipped: Result=exec-condition"
			}
			fields = "ConditionResult,ConditionTimestamp,Result"
		case p["ActiveState"] == "failed":
			detail = failureDetail(p) + "; expected active"
		case p["ActiveState"] == "inactive":
			detail = "ActiveState=inactive; expected active"
		}
		if s.scope == "--system" && !isTimer && (code == "systemd.expected_inactive" || code == "systemd.expected_missing") {
			level = critical
		}
		s.issue(level, code, unitLabel(name), detail, showUnit(s.scope, name, fields))
	}
	s.Metrics["expected_units"] = observations
	s.Metrics["expected_active"] = active
	s.Metrics["expected_total"] = len(expected) + len(timers)
	s.Metrics["expected_timers"] = len(timers)
}

func (s unitSnapshot) checkTimer(name string, p map[string]string, m metrics) {
	service := strings.TrimSuffix(name, ".timer") + ".service"
	if p["Unit"] == service {
		job := s.units[service]
		if job["LoadState"] == "not-found" {
			s.issue(warning, "timer.service_missing", unitLabel(name), "Target service LoadState=not-found", showUnit(s.scope, service, "LoadState,UnitFileState"))
		}
		outcome := timerOutcome(p, job)
		m["service_observation"] = outcome
		if exit, ok := timestamp(job["ExecMainExitTimestamp"]); ok {
			m["last_service_exit"] = exit
			if n, valid := lastExit(job); valid {
				m["exit_status"] = n
			}
		}
		if !s.seen[service] {
			switch outcome {
			case "failed":
				detail := "Last observed run failed"
				if status, ok := m["exit_status"]; ok {
					detail += fmt.Sprintf("; last exit %d", status)
				}
				s.issue(warning, "timer.job_failed", unitLabel(service), detail+"; timer attribution unverified", showUnit(s.scope, service, serviceExitFields))
			case "nonzero_exit":
				detail := fmt.Sprintf("Last exit %d; not currently failed; trigger unverified", m["exit_status"])
				s.issue(warning, "timer.nonzero_exit", unitLabel(service), detail, showUnit(s.scope, service, "ExecMainExitTimestamp,SuccessExitStatus"))
			}
		}
	} else {
		m["service_observation"] = "unverified"
	}
	if stamp, ok := timestamp(p["LastTriggerUSec"]); ok {
		m["last_trigger"] = stamp
	}
	// Do not invent a wall-clock deadline for monotonic or elapsed timers.
	if stamp, ok := timestamp(p["NextElapseUSecRealtime"]); ok {
		m["next_realtime_trigger"] = stamp
	}
}

func timestamp(value string) (time.Time, bool) {
	n, ok := number(strings.TrimPrefix(value, "@"))
	if !ok || n == 0 || n > 253402300799 {
		return time.Time{}, false
	}
	return time.Unix(int64(n), 0).UTC(), true
}
func conditionSkipped(unit map[string]string) bool {
	return unit["Result"] == "exec-condition" || unit["ConditionTimestamp"] != "" && unit["ConditionResult"] == "no"
}

// A persistent trigger timestamp may predate this boot. Result=success is
// also the default for a never-run service. A later exit is evidence of a
// service run, not proof this timer triggered it (manual starts are possible).
func timerOutcome(timer, job map[string]string) string {
	trigger, triggered := timestamp(timer["LastTriggerUSec"])
	if !triggered {
		return "no_trigger_recorded"
	}
	if job["LoadState"] != "loaded" {
		return "unverified"
	}
	if job["ActiveState"] == "activating" || job["ActiveState"] == "active" && job["SubState"] == "running" {
		return "running"
	}
	if checked, ok := timestamp(job["ConditionTimestamp"]); ok && !checked.Before(trigger) && conditionSkipped(job) {
		return "skipped"
	}
	if job["ActiveState"] == "failed" {
		return "failed"
	}
	if exit, ok := timestamp(job["ExecMainExitTimestamp"]); ok && !exit.Before(trigger) {
		if job["Result"] == "success" && !conditionSkipped(job) {
			// reset-failed clears Result but can leave the actual process exit
			// intact. Respect intentional nonzero SuccessExitStatus values.
			n, valid := lastExit(job)
			if !valid {
				return "unverified"
			}
			if n != 0 && !slices.Contains(strings.Fields(job["SuccessExitStatus"]), job["ExecMainStatus"]) {
				return "nonzero_exit"
			}
			return "completed"
		}
		if job["Result"] != "" && job["Result"] != "exec-condition" {
			return "failed"
		}
	}
	return "unverified"
}
