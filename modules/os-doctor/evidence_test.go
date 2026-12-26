package main

import (
	"strings"
	"testing"
	"time"
	"unicode"
	"unicode/utf8"
)

func renderRow(r *result) string {
	var b strings.Builder
	r.details(&b, nil)
	return b.String()
}

func TestEvidenceCells(t *testing.T) {
	r := fresh()
	r.Metrics = metrics{
		"missing": []string{}, "optional": map[string]bool{"z": true, "a": false},
		"versions": map[string]string{"t3": "1.2.3"}, "expected": []string{"git", "nix"},
		"input_age_seconds": map[string]int64{"nixpkgs": 45}, "by_kind": map[string]int{"crash": 0},
		"load": [3]float64{1, 0.1, 1.5}, "psi": averages{Ten: 1, Minute: 2, Five: 3},
		"cpu": 0.000002, "seconds": int64(678), "bytes": uint64(1<<63 + 1), "empty": map[string]int{},
	}
	const want = `  by_kind: crash=0
  bytes: 9223372036854775809
  cpu: 2e-06
  empty: none
  expected: git nix
  input_age_seconds: nixpkgs=45
  load: 1 0.1 1.5
  missing: none
  optional: a=false z=true
  psi: 10s=1% 60s=2% 300s=3%
  seconds: 678
  versions: t3=1.2.3
`
	if got := renderRow(r); got != want {
		t.Fatal(got)
	}
	var b strings.Builder
	evidence(&b, r.Metrics, []string{"missing", "unobserved", "empty"})
	if b.String() != "  missing: none\n  unobserved: not reported\n  empty: none\n" {
		t.Fatal(b.String())
	}
}

func TestEvidenceTables(t *testing.T) {
	ts := time.Date(2026, 12, 12, 12, 0, 0, 0, time.FixedZone("test", 3600))
	r := fresh()
	r.Metrics = metrics{
		"journals": map[string]metrics{"system": {}, "user": {"entries_examined": 0, "oldest_entry": ts}},
		"expected_units": map[string]metrics{
			"worker.service": {"LoadState": "loaded", "ActiveState": "active", "SubState": "running", "memory_bytes": uint64(25), "tasks": 2, "restarts": 3},
			"backup.timer":   {"LoadState": "loaded", "ActiveState": "active", "SubState": "waiting", "service_observation": "nonzero_exit", "exit_status": uint64(123), "last_trigger": ts, "last_service_exit": ts.Add(time.Second), "next_realtime_trigger": ts.Add(time.Hour)},
			"other.timer":    {"LoadState": "loaded", "ActiveState": "active", "service_observation": "unverified"},
		},
		"sampled_services": []usage{{Unit: "user:a.service", Memory: 54, Anonymous: 42, CPU: 0.14, usec: 123456789}},
		"top_groups":       []eventGroup{{Source: "kernel", Kind: "kernel_error", Count: 2, First: ts, Last: ts.Add(time.Second)}, {Source: "other", Kind: "error", Count: 1, First: ts, Last: ts}},
		"filesystems":      []volume{{Path: "/boot", Type: "vfat", ReadOnly: true}, {Path: "/", Type: "ext4", Total: 10, Available: 2, Inodes: 5, FreeInodes: 0, Nix: true}},
	}
	got := renderRow(r)
	for _, want := range []string{
		"backup.timer loaded active waiting - -", "worker.service loaded active running 25 2 restarts=3",
		"service=nonzero_exit exit=123 exited=2026-12-12T11:00:01Z triggered=2026-12-12T11:00:00Z next=2026-12-12T12:00:00Z",
		"other.timer loaded active - - -\n      service=unverified\n", "system: not reported", "user: entries_examined=0 oldest_entry=2026-12-12T11:00:00Z",
		"user:a.service 0.14 54 42", "kernel kernel_error 2 2026-12-12T11:00:00Z..2026-12-12T11:00:01Z", "other error 1 2026-12-12T11:00:00Z\n",
		"/boot vfat ro 0/0 n/a false", "/ ext4 rw 2/10 0/5 true",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("missing %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "123456789") || strings.Contains(got, "unsupported") || got != renderRow(r) {
		t.Fatal(got)
	}
	r.Metrics = metrics{"journals": map[string]metrics{}, "expected_units": map[string]metrics{}, "filesystems": []volume{}, "top_groups": []eventGroup{}, "sampled_services": []usage{}}
	if got := renderRow(r); strings.Count(got, ": none\n") != len(r.Metrics) {
		t.Fatal(got)
	}
}

func TestTerminalSafety(t *testing.T) {
	const attack = "row\nOK\r\x1b[2J\u202econtrol\u2028\x00\xff"
	r := fresh()
	r.Metrics = metrics{attack: map[string]string{attack: attack}, "items": []string{"two words", "x=y", attack}, "private": struct{ Data string }{"SECRET"}}
	r.issue(warning, "tools.missing", attack, attack, attack)
	r.gap(attack)
	r.finish(0)
	r.Next = attack
	got := renderRow(r)
	if !utf8.ValidString(got) || strings.Contains(got, "SECRET") || strings.Contains(got, "\nOK") || !strings.Contains(got, `"two words" "x=y"`) || !strings.Contains(got, `\x1b`) || !strings.Contains(got, `\u202e`) {
		t.Fatal(got)
	}
	for _, c := range got {
		if c != '\n' && !unicode.IsPrint(c) {
			t.Fatalf("nonprinting rune %U", c)
		}
	}
}

func TestOneLineHealthySummary(t *testing.T) {
	r := parseCommand(t, "")
	rep := report{Status: ok, Coverage: "complete", Profile: "host", Host: "SECRET", Duration: 8, Checks: []result{{ID: "tools", Status: ok, Coverage: "complete", Metrics: metrics{"SECRET": 42}}}}
	if got := r.render(rep); got != "OK · 1 check · complete coverage · 8ms\n" {
		t.Fatal(got)
	}
	if got := rep.share(true); got != "OK · complete coverage\n" {
		t.Fatal(got)
	}
}

func TestSharingRejectsUnknownLabels(t *testing.T) {
	rep := report{Status: "SECRET", Coverage: "SECRET", Checks: []result{{ID: "tools", Status: "SECRET", Coverage: "SECRET"}}}
	got := rep.share(false)
	if got != "UNKNOWN · unavailable coverage\ntools: unknown (unavailable)\n" {
		t.Fatal(got)
	}
}

func TestMultiCheckLayout(t *testing.T) {
	rep := report{Status: ok, Profile: "host", Host: "fixture", Collected: time.Unix(1, 0), Coverage: "complete", Checks: []result{
		{ID: "system", Status: ok, Coverage: "complete", Metrics: metrics{"expected_units": map[string]metrics{}, "manager_state": "running"}},
		{ID: "user", Status: ok, Coverage: "complete", Metrics: metrics{"failed_units": 0}},
	}}
	got := parseCommand(t, "system user").render(rep)
	if !strings.Contains(got, "fixture ") || !strings.Contains(got, "1970-01-01T00:00:01Z") || !strings.Contains(got, "manager_state: running\n  expected_units: none\n\nuser: ok") {
		t.Fatal(got)
	}
}
