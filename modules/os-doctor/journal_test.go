package main

import (
	"context"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestJournalMetadata(t *testing.T) {
	records := `{"__REALTIME_TIMESTAMP":"5000000","_SYSTEMD_UNIT":"worker@SECRET.service","PRIORITY":"3","_BOOT_ID":"SECRET","MESSAGE":"SECRET"}
{"__REALTIME_TIMESTAMP":"4000000","_PID":"1","UNIT":"app-SECRET.service","PRIORITY":"6","MESSAGE_ID":"` + unitRestart + `"}
{"__REALTIME_TIMESTAMP":"3000000","_SYSTEMD_USER_UNIT":"init.scope","USER_UNIT":"pull.service","PRIORITY":"4","MESSAGE_ID":"` + unitFailure + `"}
{"__REALTIME_TIMESTAMP":"2000000","_SYSTEMD_UNIT":"systemd-coredumpd.service","PRIORITY":"2","MESSAGE_ID":"` + coreDump + `"}
{"__REALTIME_TIMESTAMP":"1000000","_SYSTEMD_UNIT":"worker@SECRET.service","PRIORITY":"3","MESSAGE_ID":"` + unitOomd + `"}`
	d := newDoctor("none")
	r := fresh()
	events := journalRecords([]byte(records), 5, r)
	d.summarizeEvents(r, events)
	assertStatus(t, r, ok)
	kinds := r.Metrics["by_kind"].(map[string]int)
	if kinds["unit_failure"] != 1 || kinds["restart_scheduled"] != 1 || kinds["coredump"] != 1 || kinds["oomd_kill"] != 0 || r.Metrics["error_entries"] != 3 {
		t.Fatal(r)
	}
	top := r.Metrics["top_groups"].([]eventGroup)[0]
	if top.Count != 2 || top.First.Unix() != 1 || top.Last.Unix() != 5 {
		t.Fatal(top)
	}
	if text := renderRow(r); strings.Contains(text, "SECRET") {
		t.Fatal(text)
	}
	r = fresh()
	if len(journalRecords([]byte(records), 4, r)) != 4 || !slices.Contains(r.Gaps, "entry_limit") {
		t.Fatal("limit not enforced")
	}
	for _, msg := range []string{"bad json", `{"__REALTIME_TIMESTAMP":[0]}`, `{"__REALTIME_TIMESTAMP":"1","PRIORITY":[2,3],"UNIT":null,"_SYSTEMD_UNIT":["SECRET"]}`} {
		r = fresh()
		d.summarizeEvents(r, journalRecords([]byte(msg), 1, r))
		assertStatus(t, r, unknown)
	}
}

func TestEmptyOrUnavailableJournals(t *testing.T) {
	for _, state := range []string{"ok", "denied", "both_denied", "empty_boot", "timeout"} {
		d := newDoctor("none")
		d.limit = 50
		d.since = time.Hour
		calls := 0
		d.run = func(_ context.Context, name string, args ...string) ([]byte, string) {
			if name != "journalctl" || slices.Contains(args, "--user") == slices.Contains(args, "--system") {
				t.Fatalf("implicit scope: %v", args)
			}
			for _, arg := range args {
				if f, ok := strings.CutPrefix(arg, "--output-fields="); ok {
					for _, field := range strings.Split(f, ",") {
						switch field {
						case "PRIORITY", "_TRANSPORT", "_PID", "_SYSTEMD_UNIT", "_SYSTEMD_USER_UNIT", "UNIT", "USER_UNIT", "MESSAGE_ID", "UNIT_RESULT":
						default:
							t.Fatalf("forbidden field: %s", field)
						}
					}
				}
			}
			if state == "both_denied" || state == "denied" && slices.Contains(args, "--system") {
				return nil, "permission_denied"
			}
			if slices.Contains(args, "--disk-usage") {
				return nil, ""
			}
			if slices.Contains(args, "-n+1") {
				if state == "empty_boot" {
					return nil, ""
				}
				return []byte(`{"__REALTIME_TIMESTAMP":"1000000"}`), ""
			}
			if !slices.Contains(args, "51") || !slices.Contains(args, "MESSAGE_ID="+unitOOM) || !slices.Contains(args, "--boot=0") {
				t.Fatal(args)
			}
			if state == "timeout" {
				return nil, "timeout"
			}
			calls++
			return nil, ""
		}
		r := fresh()
		d.journal(r)
		if state == "ok" {
			assertStatus(t, r, ok)
			if calls != 2 || r.Metrics["error_entries"] != 0 {
				t.Fatal(r)
			}
		} else {
			assertStatus(t, r, unknown)
			if (r.Coverage == "partial") != (state == "denied") {
				t.Fatalf("%s: %s coverage", state, r.Coverage)
			}
			if r.Metrics["error_entries"] != nil {
				t.Fatal("missing data reported as zero")
			}
		}
	}
}

func TestUpgradeSkipReasons(t *testing.T) {
	for profile, reason := range map[string]string{"host": "automatic_upgrades_disabled", "generic": "upgrade_timer_not_found"} {
		d := newDoctor("none")
		d.profile = profile
		d.run = func(_ context.Context, name string, args ...string) ([]byte, string) {
			if profile != "generic" || name != "systemctl" || !slices.Contains(args, "nixos-upgrade.timer") {
				t.Fatal(profile, name, args)
			}
			return []byte("LoadState=not-found"), ""
		}
		r := fresh()
		d.upgrade(r)
		if r.Coverage != "skipped" || r.SkipReason != reason {
			t.Fatal(r)
		}
	}
}

func TestInputFreshness(t *testing.T) {
	d := newDoctor("none")
	d.policy.Upgrade = true
	d.policy.LockSHA256 = strings.Repeat("a", 64)
	old := d.now.Add(-10 * 24 * time.Hour).Unix()
	for _, tc := range []struct {
		stamp int64
		want  string
	}{
		{d.now.Add(-time.Hour).Unix(), ok}, {old, warning}, {0, unknown}, {d.now.Add(time.Hour).Unix(), unknown},
	} {
		d.policy.InputTimes = map[string]int64{"nixpkgs": old, "llm-agents": tc.stamp}
		r := fresh()
		d.inputFreshness(r)
		assertStatus(t, r, tc.want)
		if r.Metrics["input_age_seconds"].(map[string]int64)["nixpkgs"] != 864000 || r.Metrics["lock_sha256"] != d.policy.LockSHA256 {
			t.Fatal(r)
		}
		if tc.want == warning && r.findings[0].Code != "upgrade.inputs_old" {
			t.Fatal(r.findings)
		}
	}
}

func TestUpgradeEvidence(t *testing.T) {
	d := newDoctor("none")
	event := func(id, kind string, age time.Duration) entry {
		return entry{"__REALTIME_TIMESTAMP": strconv.FormatInt(d.now.Add(-age).UnixMicro(), 10), "_PID": "1", "UNIT": "nixos-upgrade.service", "INVOCATION_ID": id, "MESSAGE_ID": kind, "JOB_RESULT": "done"}
	}
	done := event("success", unitStarted, time.Hour)
	success := event("success", unitSuccess, time.Hour)
	skipped := event("skip", unitSkipped, 0)
	unmatched := event("other", unitStarted, 0)
	failed := event("failure", unitFailure, 0)
	for _, tc := range []struct {
		events        []entry
		want, outcome string
		complete      bool
	}{
		{nil, unknown, "", false}, {[]entry{done}, unknown, "unverified", false}, {[]entry{success}, unknown, "unverified", false},
		{[]entry{unmatched, success}, unknown, "unverified", false}, {[]entry{done, success}, ok, "completed", true}, {[]entry{success, done}, ok, "completed", true},
		{[]entry{event("skip", unitStarted, 0), skipped}, unknown, "skipped", false},
		{[]entry{skipped, done, success}, ok, "skipped", true}, {[]entry{failed, done, success}, warning, "failed", true},
		{[]entry{unmatched, done, success}, unknown, "unverified", true},
		{[]entry{event("a", unitStarted, 80*time.Hour), event("a", unitSuccess, 80*time.Hour)}, warning, "completed", true},
	} {
		r := fresh()
		d.upgradeHistory(r, tc.events)
		assertStatus(t, r, tc.want)
		if (r.Metrics["last_success"] != nil) != tc.complete || tc.outcome != "" && r.Metrics["latest_outcome"] != tc.outcome {
			t.Fatal(r)
		}
	}
}

func TestJournalRecencyAndAttribution(t *testing.T) {
	d := newDoctor("none")
	d.since = 24 * time.Hour
	event := func(id, service string, age time.Duration) entry {
		return entry{"__REALTIME_TIMESTAMP": strconv.FormatInt(d.now.Add(-age).UnixMicro(), 10), "_PID": "1", "UNIT": service, "PRIORITY": "6", "MESSAGE_ID": id}
	}
	restart := event(unitRestart, "sample.service", time.Minute)
	instance := event(unitRestart, "sample@private.service", time.Minute)
	old := event(unitRestart, "sample.service", 10*time.Minute)
	dump := event(coreDump, "", time.Minute)
	dump["_SYSTEMD_UNIT"] = "systemd-coredumpd.service"
	for _, tc := range []struct {
		events []entry
		code   string
	}{
		{[]entry{restart, restart, old}, ""},
		{[]entry{restart, restart, restart}, "journal.restart_burst"},
		{[]entry{instance, instance, instance}, ""},
		{[]entry{event(unitOOM, "test.service", time.Hour)}, ""},
		{[]entry{event(unitOOM, "test.service", time.Minute), event(unitOomd, "test.service", time.Minute)}, "journal.recent_oom"},
		{[]entry{dump}, "journal.recent_crash"},
	} {
		r := fresh()
		d.summarizeEvents(r, tc.events)
		if tc.code == "" {
			assertStatus(t, r, ok)
			continue
		}
		assertStatus(t, r, warning)
		if len(r.findings) != 1 || r.findings[0].Code != tc.code {
			t.Fatalf("want %s, got %+v", tc.code, r.findings)
		}
	}
}

func TestJournalFindingWindows(t *testing.T) {
	d := newDoctor("none")
	d.now = time.Unix(1000, 0)
	stamp := func(age time.Duration) string { return strconv.FormatInt(d.now.Add(-age).UnixMicro(), 10) }
	oom := entry{"__REALTIME_TIMESTAMP": stamp(15 * time.Minute), "_PID": "1", "PRIORITY": "4", "MESSAGE_ID": unitOOM}
	dump := entry{"__REALTIME_TIMESTAMP": stamp(15 * time.Minute), "_SYSTEMD_UNIT": "systemd-coredumpd.service", "PRIORITY": "2", "MESSAGE_ID": coreDump}
	oldDump := entry{"__REALTIME_TIMESTAMP": stamp(15*time.Minute + time.Second), "_SYSTEMD_UNIT": "systemd-coredumpd.service", "PRIORITY": "2", "MESSAGE_ID": coreDump}
	restart := entry{"__REALTIME_TIMESTAMP": stamp(5 * time.Minute), "_SYSTEMD_USER_UNIT": "init.scope", "USER_UNIT": "worker.service", "PRIORITY": "6", "MESSAGE_ID": unitRestart}
	r := fresh()
	d.summarizeEvents(r, []entry{oom, oom, dump, oldDump, restart, restart, restart})
	if len(r.findings) != 3 || !strings.Contains(r.findings[0].Detail, "15m: 2") || !strings.Contains(r.findings[1].Detail, "15m: 1") {
		t.Fatal(r.findings)
	}
	f := r.findings[2]
	if !strings.Contains(f.Detail, "5m: 3") || !strings.HasPrefix(f.Next, "systemctl --user show -p ") || !strings.HasSuffix(f.Next, " -- worker.service") {
		t.Fatal(f)
	}
	d.since = 30 * time.Second
	restart["__REALTIME_TIMESTAMP"], dump["__REALTIME_TIMESTAMP"] = stamp(time.Second), stamp(2*time.Second)
	r = fresh()
	d.summarizeEvents(r, []entry{oom, dump, restart, restart, restart})
	if len(r.findings) != 2 || !strings.Contains(r.findings[0].Detail, "30s: 1") || !strings.Contains(r.findings[1].Detail, "30s: 3") {
		t.Fatal(r.findings)
	}
}

func TestUpgradeHint(t *testing.T) {
	const id = "0123456789abcdef0123456789abcdef"
	for _, tc := range []struct{ match, stage string }{
		{"Cannot build", "build"}, {"Cannot combine", "merge"}, {"Cannot refresh", "fetch"},
		{"Checkout or system changed", "snapshot"}, {"not present", unknown},
	} {
		d := newDoctor("none")
		d.ctx = context.Background()
		calls := 0
		d.run = func(_ context.Context, name string, args ...string) ([]byte, string) {
			calls++
			if name != "journalctl" || slices.Contains(args, "--system") || !slices.Contains(args, "--output-fields=PRIORITY") ||
				!slices.Contains(args, "_SYSTEMD_INVOCATION_ID="+id) || !slices.Contains(args, "_SYSTEMD_UNIT=nixos-upgrade.service") || !slices.Contains(args, "_TRANSPORT=stdout") {
				t.Fatal(name, args)
			}
			if strings.Contains(strings.Join(args, " "), tc.match) {
				return []byte(`{"PRIORITY":"6"}`), ""
			}
			return nil, "command_failed"
		}
		if stage, _ := d.upgradeHint("--other"); stage != unknown || calls != 0 {
			t.Fatal(stage, calls)
		}
		r := fresh()
		d.upgradeHistory(r, []entry{{"_PID": "1", "UNIT": "nixos-upgrade.service", "INVOCATION_ID": id, "MESSAGE_ID": unitFailed}})
		if got := r.Metrics["failure_hint"]; got != tc.stage || r.Status != warning || len(r.findings) != 1 || r.findings[0].Code != "upgrade.failed" || r.findings[0].Next == "" {
			t.Fatal(tc, r)
		}
	}
}
