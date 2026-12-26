package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// systemd sd-messages.h. Failure results can be warning priority and
// scheduled restarts are informational; -p err alone misses both.
const (
	unitFailed  = "be02cf6855d2428ba40df7e9d022f03d"
	unitFailure = "d9b373ed55a64feb8242e02dbe79a49c"
	unitRestart = "5eb03494b6584870a536b337290809b3"
	unitOOM     = "fe6faa94e7774663a0da52717891d8ef"
	unitOomd    = "d989611b15e44c9dbf31e3c81256e4ed"
	coreDump    = "fc2e22bc6ee647b6b90729ab34a250b1"
	dropped     = "a596d6fe7bfa4994828e72309e95d61e"
	missed      = "e9bf28e6e834481bb6f48f548ad13606"
	unitStarted = "39f53479d3a045ac8e11786248231fbf"
	unitSuccess = "7ad2d189f7e94e70a38c781354912448"
	unitSkipped = "0e4284a0caca4bfc81c0bb6786972673"
)

// Only use scalar strings. Journal fields may be absent, binary, repeated or
// null. The cursor and boot IDs added by the JSON renderer never leave here.
type entry map[string]any

func (e entry) get(key string) string { v, _ := e[key].(string); return v }
func (e entry) at() (time.Time, bool) {
	us, ok := number(e.get("__REALTIME_TIMESTAMP"))
	if !ok || us == 0 || us > 253402300799999999 {
		return time.Time{}, false
	}
	return time.UnixMicro(int64(us)).UTC(), true
}
func journalRecords(data []byte, limit int, r *result) []entry {
	records := []entry{}
	for line := range bytes.SplitSeq(data, []byte{'\n'}) {
		if len(line) == 0 {
			continue
		}
		if len(records) >= limit {
			r.gap("entry_limit")
			break
		}
		var e entry
		if json.Unmarshal(line, &e) != nil {
			r.gap("invalid_journal_json")
			continue
		}
		if _, ok := e.at(); !ok {
			r.gap("invalid_timestamp")
			continue
		}
		records = append(records, e)
	}
	return records
}

func (d *doctor) logs(r *result, args ...string) ([]byte, bool) {
	b, reason := d.run(d.ctx, "journalctl", append([]string{"--no-pager"}, args...)...)
	if reason != "" {
		r.gap("journal:" + reason)
		if len(b) == 0 {
			return nil, false
		}
	}
	return b, true
}
func journalTime(t time.Time) string {
	return "@" + strconv.FormatInt(t.Unix(), 10) + fmt.Sprintf(".%06d", t.Nanosecond()/1000)
}

func (d *doctor) journal(r *result) {
	// Limit the two journals separately: a burst in one must not hide the other.
	// Without an explicit selector, wheel members can see other users' journals.
	start := d.now.Add(-d.since)
	var readable bool
	var events []entry
	scopes := map[string]metrics{}
	for _, scope := range []string{"system", "user"} {
		s := result{Metrics: metrics{}}
		records, ok := d.recent(&s, "--"+scope, start)
		if ok {
			readable = true
			s.Metrics["entries_examined"] = len(records)
			events = append(events, records...)
		}
		for _, gap := range s.Gaps {
			r.gap(scope + ":" + gap)
		}
		scopes[scope] = s.Metrics
	}
	// Requested bounds are not evidence when neither scope can be read.
	if !readable {
		return
	}
	r.Metrics["scope"] = "system_and_invoking_user_current_boot"
	r.Metrics["since"] = start.UTC()
	r.Metrics["until"] = d.now.UTC()
	r.Metrics["limit_per_scope"] = d.limit
	r.Metrics["journals"] = scopes
	if len(events) == 0 && len(r.Gaps) > 0 {
		return
	}
	d.summarizeEvents(r, events)
}

func (d *doctor) recent(r *result, scope string, start time.Time) ([]entry, bool) {
	// JSON mode implies --quiet even when no journal files are readable. Verify
	// access separately before interpreting an empty filtered query.
	if _, ok := d.logs(r, scope, "--disk-usage"); !ok {
		return nil, false
	}
	first, ok := d.logs(r, scope, "--boot=0", "-n+1", "-o", "json", "--output-fields=PRIORITY")
	if !ok {
		return nil, false
	}
	entries := journalRecords(first, 1, r)
	if len(entries) == 0 {
		r.gap("no_boot_journal")
		return nil, false
	}
	oldest, _ := entries[0].at()
	r.Metrics["oldest_entry"] = oldest
	// A user session can start long after boot. Only PID 1's journal is
	// expected to cover the machine's entire uptime.
	if scope == "--system" {
		if up, ok := uptime(); ok && oldest.After(d.now.Add(-min(d.since, time.Duration(up)*time.Second)).Add(2*time.Minute)) {
			r.gap("window_not_retained")
		}
	}
	args := []string{scope, "--boot=0", "--since=" + journalTime(start), "--until=" + journalTime(d.now),
		"-r", "-n", strconv.Itoa(d.limit + 1), "-o", "json",
		"--output-fields=PRIORITY,MESSAGE_ID,_TRANSPORT,_PID,_SYSTEMD_UNIT,_SYSTEMD_USER_UNIT,UNIT,USER_UNIT,UNIT_RESULT",
		"PRIORITY=0", "PRIORITY=1", "PRIORITY=2", "PRIORITY=3", "+"}
	for _, id := range []string{unitFailure, unitFailed, unitRestart, unitOOM, unitOomd, coreDump, dropped, missed} {
		args = append(args, "MESSAGE_ID="+id)
	}
	data, ok := d.logs(r, args...)
	if !ok {
		return nil, false
	}
	return journalRecords(data, d.limit, r), true
}

func (e entry) classify() (string, string) {
	sys, usr := e.get("_SYSTEMD_UNIT"), e.get("_SYSTEMD_USER_UNIT")
	pid1 := e.get("_PID") == "1"
	manager := pid1 || usr == "init.scope"
	source := "other"
	switch {
	case e.get("_TRANSPORT") == "kernel":
		source = "kernel"
	case pid1 && e.get("UNIT") != "":
		source = "system:" + unitLabel(e.get("UNIT"))
	case usr == "init.scope" && e.get("USER_UNIT") != "":
		source = "user:" + unitLabel(e.get("USER_UNIT"))
	case usr != "":
		source = "user:" + unitLabel(usr)
	case sys != "":
		source = "system:" + unitLabel(sys)
	}
	switch e.get("MESSAGE_ID") {
	case unitFailure:
		if manager {
			if e.get("UNIT_RESULT") == "oom-kill" {
				return source, "oom_failure"
			}
			return source, "unit_failure"
		}
	case unitFailed:
		if manager {
			return source, "start_failure"
		}
	case unitRestart:
		if manager {
			return source, "restart_scheduled"
		}
	case unitOOM:
		if manager {
			return source, "oom_kill"
		}
	case unitOomd:
		if manager || sys == "systemd-oomd.service" {
			return source, "oomd_kill"
		}
	case coreDump:
		if sys == "systemd-coredumpd.service" || strings.HasPrefix(sys, "systemd-coredump@") {
			return "system:coredump", "coredump"
		}
	case dropped, missed:
		if sys == "systemd-journald.service" {
			return source, "journal_loss"
		}
	}
	if source == "kernel" {
		return source, "kernel_error"
	}
	return source, "error"
}

type eventGroup struct {
	Source string
	Kind   string
	Count  int
	First  time.Time
	Last   time.Time
}

func (d *doctor) summarizeEvents(r *result, events []entry) {
	groups := map[[2]string]*eventGroup{}
	kinds := map[string]int{}
	priorities := map[string]int{}
	recentRestarts := map[string]int{}
	recent := 15 * time.Minute
	if d.since > 0 {
		recent = min(recent, d.since)
	}
	burst := min(recent, 5*time.Minute)
	var oomRecords, dumps int
	errors := 0
	for _, e := range events {
		source, kind := e.classify()
		priority := e.get("PRIORITY")
		n, ok := number(priority)
		if !ok || n > 7 {
			r.gap("invalid_priority")
		} else {
			if n <= 3 {
				errors++
			} else if kind == "error" || kind == "kernel_error" {
				continue
			}
			priorities[strconv.Itoa(int(n))]++
		}
		if kind == "journal_loss" {
			r.gap("journal_reported_loss")
		}
		at, _ := e.at()
		// Historical counts are not current faults. Count OOM records, not
		// incidents: systemd may emit several messages for one kill.
		age := d.now.Sub(at)
		if age >= 0 && age <= recent {
			switch kind {
			case "oom_kill", "oomd_kill", "oom_failure":
				oomRecords++
			case "coredump":
				dumps++
			case "restart_scheduled":
				// Do not infer a loop from multiple redacted instances.
				_, label, _ := strings.Cut(source, ":")
				if age <= burst && strings.HasSuffix(label, ".service") && safeUnit.MatchString(label) {
					recentRestarts[source]++
				}
			}
		}
		key := [2]string{source, kind}
		if groups[key] == nil {
			groups[key] = &eventGroup{Source: source, Kind: kind, First: at, Last: at}
		}
		g := groups[key]
		g.Count++
		kinds[kind]++
		if at.Before(g.First) {
			g.First = at
		}
		if at.After(g.Last) {
			g.Last = at
		}
	}
	top := []eventGroup{}
	for _, g := range groups {
		top = append(top, *g)
	}
	slices.SortFunc(top, func(a, b eventGroup) int {
		if a.Count != b.Count {
			return b.Count - a.Count
		}
		if a.Source != b.Source {
			return strings.Compare(a.Source, b.Source)
		}
		return strings.Compare(a.Kind, b.Kind)
	})
	if oomRecords > 0 {
		detail := fmt.Sprintf("OOM records observed within %s: %d; may overlap; memory may have recovered", span(recent), oomRecords)
		r.issue(warning, "journal.recent_oom", "current boot", detail, "os-doctor resources pressure limits")
	}
	if dumps > 0 {
		detail := fmt.Sprintf("Core dump records observed within %s: %d; no current outage implied", span(recent), dumps)
		r.issue(warning, "journal.recent_crash", "current boot", detail, "os-doctor system user")
	}
	for _, g := range top {
		if n := recentRestarts[g.Source]; g.Kind == "restart_scheduled" && n >= 3 {
			scope, name, _ := strings.Cut(g.Source, ":")
			detail := fmt.Sprintf("Scheduled restarts observed within %s: %d (>=3); loop unconfirmed", span(burst), n)
			r.issue(warning, "journal.restart_burst", g.Source, detail, showUnit("--"+scope, name, restartFields))
		}
	}
	r.Metrics["entries_examined"] = len(events)
	r.Metrics["error_entries"] = errors
	r.Metrics["by_kind"] = kinds
	r.Metrics["by_priority"] = priorities
	r.Metrics["groups_omitted"] = max(0, len(top)-20)
	r.Metrics["top_groups"] = top[:min(len(top), 20)]
}

func (d *doctor) upgrade(r *result) {
	if d.profile == "host" && !d.policy.Upgrade {
		r.Coverage = "skipped"
		r.SkipReason = "automatic_upgrades_disabled"
		return
	}
	if d.profile != "host" {
		data, reason := d.run(d.ctx, "systemctl", "--system", "--no-pager", "--no-ask-password", "show", "-p", "LoadState", "--", "nixos-upgrade.timer")
		if reason != "" {
			r.gap("upgrade_timer:" + reason)
			return
		}
		if properties(string(data))["LoadState"] == "not-found" {
			r.Coverage = "skipped"
			r.SkipReason = "upgrade_timer_not_found"
			return
		}
	}
	defer d.inputFreshness(r)
	args := []string{"--system", "--until=" + journalTime(d.now), "-r", "-n", "129", "-o", "json", "--output-fields=MESSAGE_ID,JOB_RESULT,INVOCATION_ID,_PID,UNIT", "_PID=1", "UNIT=nixos-upgrade.service"}
	for _, id := range []string{unitSuccess, unitStarted, unitFailure, unitSkipped, unitFailed} {
		args = append(args, "MESSAGE_ID="+id)
	}
	data, ok := d.logs(r, args...)
	if !ok {
		return
	}
	records := journalRecords(data, 129, r)
	// Once a recent success is confirmed, older events cannot affect freshness.
	if len(records) > 128 {
		r.Metrics["older_events_omitted"] = true
		records = records[:128]
	}
	d.upgradeHistory(r, records)
}

// A successful timer can keep installing the same old lock. A single old
// revision is normal (e.g. nixos-unstable waiting for Hydra); flag an old set.
func (d *doctor) inputFreshness(r *result) {
	if d.policy.LockSHA256 != "" {
		r.Metrics["lock_sha256"] = d.policy.LockSHA256
	}
	ages := map[string]int64{}
	var newest int64
	for name, stamp := range d.policy.InputTimes {
		if stamp <= 0 || stamp > d.now.Unix() {
			r.gap("input_timestamp:" + name)
			continue
		}
		ages[name] = d.now.Unix() - stamp
		newest = max(newest, stamp)
	}
	if newest == 0 {
		return
	}
	r.Metrics["input_age_seconds"] = ages
	age := d.now.Sub(time.Unix(newest, 0))
	if age > 72*time.Hour && len(ages) == len(d.policy.InputTimes) {
		r.issue(warning, "upgrade.inputs_old", "flake.lock", "All deployed input revisions >72h old", "Check the Update workflow, then compare the deployed and checkout lock digests.")
	}
}

func (d *doctor) upgradeHistory(r *result, records []entry) {
	// A skipped ExecCondition may still finish a start job. Only pair a done
	// job with a successful oneshot deactivation from the same invocation.
	type invocation struct {
		done, success bool
		id, outcome   string
		when          time.Time
	}
	byID := map[string]*invocation{}
	var history []*invocation
	for _, e := range records {
		if e.get("_PID") != "1" || e.get("UNIT") != "nixos-upgrade.service" {
			r.gap("unverified_upgrade_source")
			continue
		}
		id := e.get("INVOCATION_ID")
		job := byID[id]
		if job == nil || id == "" {
			job = &invocation{id: id}
			history = append(history, job)
			if id != "" {
				byID[id] = job
			}
		}
		switch e.get("MESSAGE_ID") {
		case unitSkipped:
			job.outcome = "skipped"
		case unitFailure, unitFailed:
			job.outcome = "failed"
		case unitStarted:
			job.done = e.get("JOB_RESULT") == "done"
		case unitSuccess:
			job.success = true
			job.when, _ = e.at()
		}
	}
	var last time.Time
	latest := ""
	for _, job := range history {
		if job.outcome == "" {
			if job.done && job.success {
				job.outcome = "completed"
			} else {
				job.outcome = "unverified"
			}
		}
		if latest == "" {
			latest = job.outcome
			if latest == "unverified" {
				r.gap("unpaired_latest_upgrade")
			}
		}
		if job.outcome == "completed" {
			last = job.when
			break
		}
	}
	const unit = "nixos-upgrade.service"
	if latest != "" {
		r.Metrics["history_unit"] = unit
		r.Metrics["latest_outcome"] = latest
	}
	if latest == "failed" {
		hint, advice := d.upgradeHint(history[0].id)
		r.Metrics["failure_hint"] = hint
		detail := "Latest service run failed"
		if hint == unknown {
			advice = showUnit("--system", unit, serviceExitFields)
		} else {
			detail += "; " + hint + " error recorded"
		}
		r.issue(warning, "upgrade.failed", unit, detail+"; manual switches excluded", advice)
	}
	if last.IsZero() {
		if r.Metrics["older_events_omitted"] == true {
			r.gap("upgrade_history_limit")
		}
		r.gap("no_confirmed_completion")
		return
	}
	age := d.now.Sub(last)
	r.Metrics["last_success"] = last
	r.Metrics["age_seconds"] = int64(age.Seconds())
	if age > 72*time.Hour && latest != "failed" {
		detail := "Last confirmed success >72h ago; latest=" + latest + "; manual switches excluded"
		r.issue(warning, "upgrade.stale", unit, detail, "systemctl --system show -p ActiveState,LastTriggerUSec,NextElapseUSecRealtime,ConditionResult,Result -- nixos-upgrade.timer nixos-upgrade.service")
	}
}

var invocationID = regexp.MustCompile(`^[0-9a-f]{32}$`)

// PID 1 decides the outcome. A fixed indicator can explain a failure, never
// override it. runuser's output may live in the user's journal, so constrain
// both journals to this unit and invocation. Never request MESSAGE itself.
func (d *doctor) upgradeHint(id string) (string, string) {
	if !invocationID.MatchString(id) {
		return unknown, ""
	}
	ctx, cancel := context.WithTimeout(d.ctx, 150*time.Millisecond)
	defer cancel()
	for _, hint := range []struct{ stage, process, pattern, next string }{
		{"build", "nix", `^error: Cannot build `, "Check the failed derivation against the deployed lock."},
		{"merge", "os-update", `^os-update: Cannot combine local changes and origin/main`, "Compare local edits with upstream changes since the merge base of HEAD and origin/main"},
		{"fetch", "os-update", `^os-update: Cannot refresh origin/main`, "os-doctor network"},
		{"snapshot", "os-update", `^os-update: Checkout or system changed during the build`, "os-doctor deployment"},
	} {
		data, reason := d.run(ctx, "journalctl", "--no-pager", "-r", "-n", "1", "-o", "json", "--output-fields=PRIORITY",
			"--case-sensitive=yes", "--grep="+hint.pattern, "_SYSTEMD_UNIT=nixos-upgrade.service", "_SYSTEMD_INVOCATION_ID="+id, "_TRANSPORT=stdout", "_COMM="+hint.process)
		if reason == "" && len(data) > 0 {
			return hint.stage, hint.next
		}
		if ctx.Err() != nil {
			break
		}
	}
	return unknown, ""
}
