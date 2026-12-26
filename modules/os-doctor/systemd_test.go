package main

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"
)

func fakeManager(t *testing.T, manager, list, details string) *doctor {
	t.Helper()
	d := newDoctor("none")
	d.run = func(_ context.Context, name string, args ...string) ([]byte, string) {
		if name != "systemctl" || !slices.Contains(args, "--no-ask-password") {
			t.Fatalf("unexpected command %s %v", name, args)
		}
		switch {
		case slices.Contains(args, "SystemState,NFailedUnits,NJobs"):
			return []byte(manager), ""
		case slices.Contains(args, "list-units"):
			return []byte(list), ""
		case slices.Contains(args, "show"):
			return []byte(details), ""
		default:
			t.Fatalf("unexpected systemctl arguments %v", args)
			return nil, "unexpected"
		}
	}
	return d
}

const running = "SystemState=running\nNFailedUnits=0\nNJobs=0\n"

func TestSystemdFailures(t *testing.T) {
	d := fakeManager(t, "SystemState=degraded\nNFailedUnits=2", `[
 {"unit":"nix-daemon.socket","load":"loaded","active":"failed","sub":"failed","description":"SECRET"},
 {"unit":"home-SECRET.mount","load":"loaded","active":"failed","sub":"failed"},
 {"unit":"job@SECRET.service","load":"loaded","active":"activating","sub":"auto-restart"}]`, "Id=nix-daemon.socket\nLoadState=loaded\nActiveState=failed\nSubState=failed")
	d.policy.System = []string{"nix-daemon.socket"}
	r := fresh()
	d.system(r)
	assertStatus(t, r, critical)
	if len(r.findings) != 3 || len(r.Gaps) != 0 {
		t.Fatal(r)
	}
	if text := renderRow(r); strings.Contains(text, "SECRET") || !strings.Contains(text, "systemd.restarting") {
		t.Fatal(text)
	}
}

func TestRedactedUnitAdvice(t *testing.T) {
	for _, name := range []string{"work@SECRET.service", "home-SECRET.mount", "other.mount", "app-SECRET.service", "run-SECRET.service", "--SECRET.service", "a;SECRET.service"} {
		next := showUnit("--user", name, "Result")
		if strings.Contains(next, "SECRET") || strings.Contains(next, unitLabel(name)) || !strings.Contains(next, "user") {
			t.Errorf("unsafe or unscoped advice for %q: %q", name, next)
		}
	}
}

func TestExpectedUnitAdvice(t *testing.T) {
	d := fakeManager(t, running, "[]", `Id=boot.service
LoadState=loaded
ActiveState=activating
SubState=start

Id=gate.service
LoadState=loaded
ActiveState=inactive
SubState=dead
ConditionTimestamp=@21
ConditionResult=no

Id=once.timer
LoadState=loaded
ActiveState=active
SubState=waiting
Unit=once.service

Id=once.service
LoadState=not-found`)
	r := fresh()
	d.manager(r, "--user", []string{"boot.service", "gate.service"}, []string{"once.timer"}, nil)
	if r.Metrics["expected_active"] != 1 || r.Metrics["expected_total"] != 3 || r.Metrics["expected_timers"] != 1 {
		t.Fatal(r.Metrics)
	}
	want := map[string]struct{ field, unit string }{
		"systemd.transition":    {"StateChangeTimestamp", "boot.service"},
		"systemd.condition":     {"ConditionResult", "gate.service"},
		"timer.service_missing": {"LoadState", "once.service"},
	}
	for _, f := range r.findings {
		w, ok := want[f.Code]
		if !ok || !strings.HasPrefix(f.Next, "systemctl --user show -p ") || !strings.Contains(f.Next, w.field) || !strings.HasSuffix(f.Next, " -- "+w.unit) {
			t.Fatal(f)
		}
		delete(want, f.Code)
	}
	if len(want) != 0 {
		t.Fatal(want)
	}
}

func TestManagerAccessAndScope(t *testing.T) {
	for _, tc := range []struct{ manager, list, details, level string }{
		{running, "[]", "Id=core.service\nLoadState=not-found\nActiveState=inactive\nSubState=dead", critical},
		{running, "[]", "Id=core.service\nLoadState=loaded\nActiveState=active\nSubState=exited", ok},
		{running, "[]", "Id=core.service\nLoadState=loaded\nActiveState=activating\nSubState=start", warning},
		{running, "[]", "Id=core.service\nLoadState=loaded\nActiveState=inactive\nSubState=dead\nConditionTimestamp=@21\nConditionResult=no", warning},
		{running, "[]", "", unknown}, {running, "not json", "", unknown}, {"", "[]", "", unknown},
	} {
		d := fakeManager(t, tc.manager, tc.list, tc.details)
		r := fresh()
		d.manager(r, "--system", []string{"core.service"}, nil, nil)
		assertStatus(t, r, tc.level)
	}
	d := fakeManager(t, running, "[]", "Id=graphical-session.target\nActiveState=inactive")
	r := fresh()
	d.manager(r, "--user", nil, nil, []string{"pi-roam.service"})
	assertStatus(t, r, ok)
	if r.Metrics["graphical_session"] != false {
		t.Fatal(r)
	}
	d.run = func(context.Context, string, ...string) ([]byte, string) { return nil, "command_failed" }
	r = fresh()
	d.userManager(r)
	assertStatus(t, r, unknown)
	if r.Coverage != "unavailable" {
		t.Fatal(r)
	}
}

func TestTimerOutcome(t *testing.T) {
	timer := map[string]string{"LastTriggerUSec": "@50"}
	for _, tc := range []struct{ job, want string }{
		{"Result=success", "unverified"}, {"Result=success\nExecMainExitTimestamp=@49", "unverified"},
		{"Result=success\nExecMainExitTimestamp=@51", "unverified"},
		{"Result=success\nExecMainExitTimestamp=@51\nExecMainCode=1\nExecMainStatus=0", "completed"},
		{"Result=success\nExecMainExitTimestamp=@51\nExecMainCode=1\nExecMainStatus=123", "nonzero_exit"},
		{"Result=success\nExecMainExitTimestamp=@51\nExecMainCode=1\nExecMainStatus=65\nSuccessExitStatus=65", "completed"},
		{"Result=success\nConditionResult=no\nConditionTimestamp=@50", "skipped"},
		{"Result=exec-condition\nConditionTimestamp=@51", "skipped"},
		{"Result=success\nConditionResult=no\nConditionTimestamp=", "unverified"},
		{"ActiveState=activating", "running"}, {"ActiveState=failed", "failed"},
	} {
		job := properties("LoadState=loaded\n" + tc.job)
		if got := timerOutcome(timer, job); got != tc.want {
			t.Errorf("%v: got %s, want %s", tc.job, got, tc.want)
		}
	}
	if timerOutcome(nil, nil) != "no_trigger_recorded" {
		t.Fatal("never triggered")
	}
	d := fakeManager(t, running, "[]", "Id=once.timer\nActiveState=active\nSubState=elapsed\nLoadState=loaded\nUnit=once.service\nLastTriggerUSec=@100\n\nId=once.service\nLoadState=loaded\nActiveState=inactive\nResult=success\nExecMainExitTimestamp=@101\nExecMainCode=1\nExecMainStatus=0")
	r := fresh()
	d.manager(r, "--user", nil, []string{"once.timer"}, nil)
	assertStatus(t, r, ok)
}

func TestCalendarAndElapsedTimers(t *testing.T) {
	d := fakeManager(t, running, "[]", `Id=daily.timer
LoadState=loaded
ActiveState=active
SubState=waiting
NextElapseUSecRealtime=@200

Id=once.timer
LoadState=loaded
ActiveState=active
SubState=elapsed
NextElapseUSecRealtime=`)
	r := fresh()
	d.manager(r, "--system", nil, []string{"daily.timer", "once.timer"}, nil)
	assertStatus(t, r, ok)
	observed := r.Metrics["expected_units"].(map[string]metrics)
	if observed["daily.timer"]["next_realtime_trigger"] != time.Unix(200, 0).UTC() || observed["once.timer"]["next_realtime_trigger"] != nil {
		t.Fatal(observed)
	}
}

func TestResetServiceResultDoesNotMaskExit(t *testing.T) {
	d := fakeManager(t, running, "[]", `Id=projects-pull.timer
ActiveState=active
SubState=elapsed
LoadState=loaded
Unit=projects-pull.service
LastTriggerUSec=@100

Id=projects-pull.service
LoadState=loaded
ActiveState=inactive
Result=success
ExecMainExitTimestamp=@101
ExecMainCode=1
ExecMainStatus=123`)
	r := fresh()
	d.manager(r, "--user", nil, []string{"projects-pull.timer"}, nil)
	assertStatus(t, r, warning)
	if len(r.findings) != 1 || r.findings[0].Code != "timer.nonzero_exit" || !strings.Contains(r.findings[0].Detail, "123") {
		t.Fatal(r)
	}
}

func TestUnitRedactionInEvidenceAndGaps(t *testing.T) {
	d := fakeManager(t, running, "[]", `Id=home-SECRET.mount
LoadState=loaded
ActiveState=active
SubState=mounted

Id=graphical-session.target
LoadState=loaded
ActiveState=inactive`)
	r := fresh()
	d.manager(r, "--user", []string{"home-SECRET.mount", "app-SECRET.service"}, nil, []string{"app-SECRET.service"})
	assertStatus(t, r, unknown)
	text := renderRow(r)
	if strings.Contains(text, "SECRET") || !strings.Contains(text, "other.mount loaded active mounted") || !strings.Contains(text, "unit:other-unit") || !strings.Contains(text, "not_applicable: other-unit") {
		t.Fatal(text)
	}
}

func TestFailedServiceExitInFirstReport(t *testing.T) {
	const units = `Id=projects-pull.timer
LoadState=loaded
ActiveState=active
SubState=elapsed
Unit=projects-pull.service
LastTriggerUSec=@100

Id=projects-pull.service
LoadState=loaded
ActiveState=failed
SubState=failed
Result=exit-code
ExecMainExitTimestamp=@101
ExecMainCode=1
ExecMainStatus=123`
	const failed = `[{"unit":"projects-pull.service","load":"loaded","active":"failed","sub":"failed"}]`
	for _, tc := range []struct{ state, list, code string }{
		{"SystemState=degraded\nNFailedUnits=1", failed, "systemd.failed"},
		{running, "[]", "timer.job_failed"}, // changed between list and show
	} {
		d := fakeManager(t, tc.state, tc.list, units)
		r := fresh()
		r.ID = "user"
		d.manager(r, "--user", nil, []string{"projects-pull.timer"}, nil)
		assertStatus(t, r, warning)
		rep := report{Profile: "host", Status: ok, Coverage: "complete"}
		rep.add(*r)
		text := parseCommand(t, "").render(rep)
		if len(r.findings) != 1 || r.findings[0].Code != tc.code || strings.Count(text, "last exit 123") != 1 || !strings.Contains(text, "Next:") || !strings.Contains(text, "Evidence: os-doctor user") {
			t.Fatal(text)
		}
		if got := rep.share(true); strings.Contains(got, "projects-pull") || strings.Contains(got, "123") || !strings.Contains(got, tc.code) {
			t.Fatal(got)
		}
	}
}

func TestExitRequiresProcessEvidence(t *testing.T) {
	p := properties("ActiveState=failed\nExecMainExitTimestamp=@101\nExecMainCode=1\nExecMainStatus=123")
	for key, value := range map[string]string{"ActiveState": "active", "ExecMainCode": "2", "ExecMainStatus": "256", "ExecMainExitTimestamp": "@0"} {
		original := p[key]
		p[key] = value
		if got := failureDetail(p); got != "ActiveState=failed" {
			t.Fatalf("%s: %s", key, got)
		}
		p[key] = original
	}
}

func TestFailedServiceDetailsBounded(t *testing.T) {
	list := `[{"unit":"app-SECRET.service","active":"failed"},{"unit":"a.service","active":"failed"}` + strings.Repeat(`,{"unit":"worker.service","active":"failed"}`, 40) + `]`
	d := fakeManager(t, "SystemState=degraded\nNFailedUnits=42", list, "")
	run := d.run
	queries := 0
	d.run = func(ctx context.Context, name string, args ...string) ([]byte, string) {
		if i := slices.Index(args, "--"); i >= 0 {
			queries++
			if len(args[i+1:]) > maxUnitFindings || !slices.Contains(args, "a.service") || slices.Contains(args, "app-SECRET.service") {
				t.Fatal(args)
			}
			return nil, "timeout"
		}
		return run(ctx, name, args...)
	}
	r := fresh()
	d.manager(r, "--user", nil, nil, nil)
	assertStatus(t, r, warning)
	if queries != 1 || len(r.findings) != maxUnitFindings || !slices.Contains(r.Gaps, "unit_details:timeout") || !slices.Contains(r.Gaps, "unit_findings_truncated") || strings.Contains(renderRow(r), "SECRET") {
		t.Fatal(queries, r.Gaps)
	}
}
