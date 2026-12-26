package main

import (
	"bytes"
	"fmt"
	"io"
	"slices"
	"strings"
	"testing"
	"time"
)

func ids(probes []probe) []string {
	names := make([]string, len(probes))
	for i, p := range probes {
		names[i] = p.id
	}
	return names
}

func parseCommand(t *testing.T, line string) request {
	t.Helper()
	r, err := parse(strings.Fields(line))
	if err != nil {
		t.Fatalf("%q: %+v", line, err)
	}
	return r
}

func call(t *testing.T, line string, want int) string {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := cli(strings.Fields(line), &stdout, &stderr)
	out, other := stdout.String(), stderr.String()
	if want == 64 {
		out, other = other, out
	}
	if code != want || other != "" || !strings.HasSuffix(out, "\n") || strings.HasSuffix(out, "\n\n") || strings.HasPrefix(out, "{") || strings.ContainsAny(out, "\x1b\r\x00") {
		t.Fatalf("%q: exit=%d, stdout=%q, stderr=%q", line, code, stdout.String(), stderr.String())
	}
	return out
}

func TestDiscoveryIsInert(t *testing.T) {
	root := call(t, "--help", 0)
	if root != call(t, "-h", 0) || root != call(t, "help", 0) || root != call(t, "share --help", 0) || !strings.Contains(root, "os-doctor ") || len(root) > 1500 {
		t.Fatal(root)
	}
	_, example, found := strings.Cut(root, "Example: os-doctor ")
	if !found {
		t.Fatal(root)
	}
	line, _, _ := strings.Cut(example, "\n")
	parseCommand(t, line)
	if call(t, "--version", 0) != "os-doctor "+version+"\n" || call(t, "--version", 0) != call(t, "version", 0) {
		t.Fatal("version")
	}
	for _, line := range []string{"list", "list all", "list agents", "help version", "help tools --config /does/not/exist"} {
		data := call(t, line, 0)
		if strings.Contains(data, "invalid_or_unreadable_config") || strings.Contains(data, "/does/not/exist") || strings.Contains(data, "· complete coverage") || strings.Contains(data, "JSON") {
			t.Fatal(line, data)
		}
	}
}

func TestCatalog(t *testing.T) {
	listing := call(t, "list", 0)
	seen := map[string]bool{}
	for _, p := range checks {
		if p.id == "" || seen[p.id] || groups[p.id] != nil || p.fields == "" {
			t.Fatal(p.id)
		}
		seen[p.id] = true
		if !strings.Contains(listing, p.id) || !strings.Contains(listing, p.fields) || !strings.Contains(call(t, "list "+p.id, 0), p.fields) {
			t.Fatal(p.id)
		}
		parseCommand(t, p.id+" --fields "+strings.Join(strings.Fields(p.fields), ","))
	}
	for name, members := range groups {
		for _, id := range members {
			if !contains(checks, id) {
				t.Fatal(name, id)
			}
		}
		if len(parseCommand(t, name).selected) != len(members) || !strings.Contains(listing, strings.Join(members, " ")) {
			t.Fatal(name)
		}
	}
	row := call(t, "list journal", 0)
	if !strings.Contains(row, "by_kind") || strings.Contains(row, "failure_hint") {
		t.Fatal(row)
	}
}

func TestScopeAndBounds(t *testing.T) {
	for _, line := range []string{"", "share", "default"} {
		r := parseCommand(t, line)
		if len(r.selected) != 15 || contains(r.selected, "activity") || r.timeout != 3*time.Second || r.since != time.Hour || r.limit != 500 {
			t.Fatal(line, ids(r.selected))
		}
	}
	r := parseCommand(t, "--timeout 30s user agents --config=none limits tools")
	if r.config != "none" || r.timeout != 30*time.Second || !slices.Equal(ids(r.selected), []string{"limits", "user", "tools", "manifest"}) {
		t.Fatal(ids(r.selected))
	}
	r = parseCommand(t, "--limit 2000 services --since=168h --timeout=1ms")
	if r.limit != 2000 || r.since != 168*time.Hour || r.timeout != time.Millisecond || !contains(r.selected, "journal") {
		t.Fatal(r)
	}
	parseCommand(t, "--since 1s --limit 1")
	parseCommand(t, "share --since 2h --limit 50")
}

func TestAllChecks(t *testing.T) {
	for _, line := range []string{"all", "default activity", "share all", "list"} {
		if got := ids(parseCommand(t, line).selected); !slices.Equal(got, ids(checks)) {
			t.Fatal(line, got)
		}
	}
}

func TestInputErrors(t *testing.T) {
	for line, want := range map[string]string{
		"--json":                         "Text output only",
		"tools --json":                   "Text output only",
		"--share":                        "Use os-doctor share",
		"tools --share":                  "Use os-doctor share",
		"--list":                         "Unknown option",
		"--all":                          "Unknown option",
		"--SECRET":                       "Unknown option",
		"SECRET":                         "Unknown selector",
		"check triage":                   "Unknown selector",
		"share check user":               "Unknown selector",
		"smoke all":                      "Unknown selector",
		"schema":                         "Unknown selector",
		"--smoke":                        "Unknown option",
		"list --timeout 1s":              "list takes no options",
		"tools,limits":                   "Unknown selector",
		"profile":                        "Unknown selector",
		"list unknown":                   "Unknown selector",
		"browser":                        "Unknown selector",
		"share unknown":                  "Unknown selector",
		"journal --since 0s":             "Invalid value",
		"journal --since 169h":           "Invalid value",
		"services --limit 0":             "Invalid value",
		"--limit=2001":                   "Invalid value",
		"--timeout 31s":                  "Invalid value",
		"share --timeout=0s":             "Invalid value",
		"list --config none":             "list takes no options",
		"limits --limit 1":               "requires journal",
		"upgrade --since=2h":             "requires journal",
		"limits --timeout":               "Missing value",
		"--timeout 1s --timeout 2s":      "once",
		"--config ../SECRET":             "Invalid value",
		"tools --config /a/../SECRET":    "Invalid value",
		"--fields missing":               "requires one check ID",
		"agents --fields missing":        "requires one check ID",
		"share tools --fields missing":   "local only",
		"tools --fields=agents,SECRET":   "Unknown field",
		"tools --fields missing,":        "Unknown field",
		"tools --fields=":                "Missing value",
		"tools --fields missing,missing": "each field once",
		"version SECRET":                 "No arguments",
	} {
		data := call(t, line, 64)
		reason, help, found := strings.Cut(strings.TrimSpace(data), "\nSee: os-doctor ")
		if !found || !strings.Contains(reason, want) || strings.Contains(data, "SECRET") || len(data) > 1024 {
			t.Fatalf("%s: %s", line, data)
		}
		call(t, help, 0)
	}
}

func TestSummaryAndEvidence(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	full := call(t, "tools --config none", 1)
	masked := call(t, "tools --config none --fields missing", 1)
	for _, text := range []string{full, masked} {
		if !strings.HasPrefix(text, "WARNING · tools · complete coverage · generic policy") || !strings.Contains(text, "tools.missing: PATH") || !strings.Contains(text, "missing: bash git nix ") {
			t.Fatal(text)
		}
	}
	if !strings.Contains(full, "Next:") || strings.Contains(masked, "Next:") || !strings.Contains(full, "expected:") || strings.Contains(masked, "expected:") {
		t.Fatal(full, masked)
	}
	data := call(t, "manifest --config none", 3)
	if !strings.Contains(data, "all skipped") || !strings.Contains(data, "skipped: no_managed_checkout") || strings.Contains(data, "Evidence:") {
		t.Fatal(data)
	}
	data = call(t, "tools --config "+t.TempDir()+"/SECRET", 1)
	if !strings.Contains(data, "profile: unknown") || !strings.Contains(data, "partial coverage") || strings.Contains(data, "SECRET") {
		t.Fatal(data)
	}
}

func TestProjectionPreservesGapsAndNext(t *testing.T) {
	r := parseCommand(t, "--limit 1 --since 2h --timeout 15s")
	row := result{ID: "journal", Status: ok, Metrics: metrics{"entries_examined": 1}, Gaps: []string{"user:entry_limit"}}
	row.issue(warning, "journal.recent_oom", "current boot", "OOM records", "os-doctor resources pressure limits")
	row.finish(time.Second)
	rep := report{Profile: "host", Status: warning, Coverage: "partial", Checks: []result{row}, Findings: row.findings}
	summary := r.render(rep)
	if !strings.Contains(summary, "journal (journal.recent_oom): current boot — OOM records") ||
		!strings.Contains(summary, "Next: os-doctor resources pressure limits") ||
		!strings.Contains(summary, "journal partial: user:entry_limit") ||
		!strings.Contains(summary, "journal --since 2h --limit 1 --timeout 15s") ||
		strings.Contains(summary, "entries_examined") ||
		rep.Checks[0].Duration != 1000 {
		t.Fatal(summary)
	}
	defaults := parseCommand(t, "").render(rep)
	_, next, found := strings.Cut(defaults, "Evidence: os-doctor ")
	if !found || !slices.Equal(ids(parseCommand(t, next).selected), []string{"journal"}) {
		t.Fatal(defaults)
	}
	masked := parseCommand(t, "journal --fields by_kind").render(rep)
	if !strings.Contains(masked, "by_kind: not reported") || !strings.Contains(masked, "partial coverage") || !strings.Contains(masked, "user:entry_limit") || strings.Contains(masked, "entries_examined") || len(rep.Checks[0].Metrics) != 1 {
		t.Fatal(masked)
	}
	_, args, found := strings.Cut(summary, "Evidence: os-doctor ")
	if !found {
		t.Fatal(summary)
	}
	follow := parseCommand(t, args)
	if follow.since != r.since || follow.limit != r.limit || follow.timeout != r.timeout {
		t.Fatal(follow)
	}
	r.config = "/SECRET"
	if got := r.render(rep); strings.Contains(got, "SECRET") || strings.Contains(got, "Evidence: os-doctor") || !strings.Contains(got, "journal --since 2h --limit 1 --timeout 15s") {
		t.Fatal(got)
	}
	rep.Profile = "invalid"
	if got := r.render(rep); strings.Contains(got, "Evidence:") || strings.Contains(got, "With the same --config") {
		t.Fatal(got)
	}
}

type failedWriter struct{}

func (failedWriter) Write([]byte) (int, error) { return 0, io.ErrShortWrite }

func TestWriteFailure(t *testing.T) {
	var stderr bytes.Buffer
	if cli([]string{"version"}, failedWriter{}, &stderr) != 3 || !strings.Contains(stderr.String(), "Write failed") {
		t.Fatal(stderr.String())
	}
}

func TestNoPartialExecution(t *testing.T) {
	old := checks
	defer func() { checks = old }()
	checks = slices.Clone(checks)
	for i := range checks {
		checks[i].run = func(_ *doctor, r *result) { t.Errorf("unexpected execution: %s", r.ID) }
	}
	for _, line := range []string{"--help", "help", "share --help", "agents --help", "list", "list agents", "version"} {
		call(t, line, 0)
	}
	for _, line := range []string{"tools browser", "share tools providers", "user bad", "system --fields missing", "journal --limit=0", "--share"} {
		call(t, line, 64)
	}
}

func TestRecoveryKeepsPosition(t *testing.T) {
	for _, tc := range []struct {
		line, help string
		arg        int
	}{
		{"unknown", "os-doctor list", 1},
		{"share bad", "os-doctor list", 2},
		{"share --timeout 1s unknown", "os-doctor list", 4},
		{"tools --share", "os-doctor --help", 2},
		{"--share tools", "os-doctor --help", 1},
		{"tools --fields bad", "os-doctor list tools", 2},
	} {
		data := call(t, tc.line, 64)
		if !strings.HasPrefix(data, fmt.Sprintf("Argument %d: ", tc.arg)) || !strings.HasSuffix(data, "See: "+tc.help+"\n") {
			t.Fatal(tc, data)
		}
	}
}

func TestShareIsAnAllowlist(t *testing.T) {
	const secret = `host.SECRET.test/Downloads/foo%40bar%2Fproj\x2dname.service`
	r := fresh()
	r.ID, r.SkipReason = "user", secret
	r.Metrics[secret] = secret
	r.gap("unit:" + secret)
	for _, code := range []string{"systemd.failed", "systemd.failed", "systemd." + secret, "future.code"} {
		r.issue(warning, code, secret, secret, secret)
	}
	r.finish(0)
	r.Next = secret
	rep := report{Host: secret, Profile: secret, Status: ok, Coverage: "complete"}
	rep.add(*r)
	rep.add(result{ID: "tools", Status: ok, Coverage: "complete"})
	rep.add(result{ID: secret, Status: secret, Coverage: secret})
	for _, path := range []string{"share user", "share"} {
		problems := path == "share"
		raw := parseCommand(t, path).render(rep)
		if strings.Contains(raw, "SECRET") || strings.Contains(raw, "future") || strings.Count(raw, "systemd.failed") != 1 || strings.Contains(raw, "tools:") == problems || !strings.Contains(raw, "partial") || !strings.Contains(raw, "user: warning (partial) systemd.failed") {
			t.Fatal(raw)
		}
	}
	var b bytes.Buffer
	t.Setenv("PATH", t.TempDir())
	if cli([]string{"share", "tools", "--config", "none"}, &b, io.Discard) != 1 || !strings.Contains(b.String(), "tools.missing") || strings.Contains(b.String(), "metrics") || strings.Contains(b.String(), "host") {
		t.Fatal(b.String())
	}
}
