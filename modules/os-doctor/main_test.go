package main

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func fresh() *result {
	return &result{ID: "test", Status: ok, Coverage: "complete", Metrics: metrics{}}
}
func put(t *testing.T, path, data string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
}
func assertStatus(t *testing.T, r *result, want string) {
	t.Helper()
	r.finish(0)
	if r.Status != want {
		t.Fatalf("want %s, got %+v", want, r)
	}
}

func TestStatusAndFiltering(t *testing.T) {
	healthy := probe{"healthy", "", "", func(*doctor, *result) {}}
	gap := probe{"inaccessible", "", "", func(_ *doctor, r *result) { r.gap("permission_denied") }}
	warn := probe{"warn", "", "", func(_ *doctor, r *result) { r.issue(warning, "warn", "", "", "inspect") }}
	fault := probe{"fault", "", "", func(_ *doctor, r *result) { r.issue(critical, "fault", "", "", "inspect") }}
	skip := probe{"skip", "", "", func(_ *doctor, r *result) { r.Coverage = "skipped" }}
	for _, tc := range []struct {
		checks           []probe
		status, coverage string
		visible          int
	}{
		{[]probe{healthy}, ok, "complete", 0}, {[]probe{healthy, skip}, ok, "complete", 1},
		{[]probe{skip}, unknown, "skipped", 1}, {[]probe{healthy, gap}, unknown, "partial", 1},
		{[]probe{warn, gap}, warning, "partial", 1}, {[]probe{healthy, warn, gap, fault}, critical, "partial", 1},
	} {
		rep := newDoctor("none").collect(tc.checks, time.Second)
		if rep.Status != tc.status || rep.Coverage != tc.coverage {
			t.Fatal(rep)
		}
		if rep.Status == critical && rep.Findings[0].Code != "fault" {
			t.Fatal("critical finding must sort first")
		}
		data := parseCommand(t, "").render(rep)
		if !strings.HasPrefix(data, strings.ToUpper(tc.status)+" · ") || !strings.Contains(data, coverageLabel(tc.coverage)) || strings.Count(data, "skipped:")+strings.Count(data, "unavailable:") != tc.visible || strings.Contains(data, "healthy (") {
			t.Fatalf("bad filtered output %s", data)
		}
		if rep.Status == critical && (!strings.Contains(data, "CRITICAL fault (fault):") || strings.Index(data, "CRITICAL fault (fault):") >= strings.Index(data, "WARNING warn (warn):") || !strings.Contains(data, "Next: inspect")) {
			t.Fatalf("mixed severities: %s", data)
		}
		for i, p := range tc.checks {
			if rep.Checks[i].ID != p.id {
				t.Fatal("render mutated source report")
			}
		}
	}
}

func TestTimeoutDoesNotMaskCritical(t *testing.T) {
	d := newDoctor("none")
	rep := d.collect([]probe{
		{"blocked", "", "", func(d *doctor, r *result) { <-d.ctx.Done(); r.gap("timeout") }},
		{"bad", "", "", func(_ *doctor, r *result) { r.issue(critical, "test.critical", "", "", "inspect") }},
	}, 75*time.Millisecond)
	if rep.Status != critical || rep.Coverage != "partial" || !slices.Contains(rep.Checks[0].Gaps, "timeout") || rep.Duration > 1500 {
		t.Fatal(rep)
	}
}

func TestCapsApplyToCopy(t *testing.T) {
	// os/exec uses io.Copy. An embedded buffer would bypass Write via ReadFrom.
	dst := cappedBuffer{remaining: 64}
	src := struct{ io.Reader }{strings.NewReader(strings.Repeat("x", 4096))}
	if _, err := io.Copy(&dst, src); err == nil || !dst.overflow || dst.buf.Len() > 64 {
		t.Fatal("unbounded copy")
	}
	if _, reason := command(context.Background(), "other-tool"); reason != "unsupported_command" {
		t.Fatal(reason)
	}
}

func TestProfile(t *testing.T) {
	file := filepath.Join(t.TempDir(), "config")
	host := newDoctor("none").host
	valid := `{"version":1,"host":"` + host + `","user":"owner","mounts":{"/":"ext4"},"minFree":"2G","maxFree":"5G","system":["test.service"]}`
	put(t, file, valid)
	if d := newDoctor(file); d.profile != "host" || d.policy.System[0] != "test.service" {
		t.Fatal(d)
	}
	for _, invalid := range []string{valid + "{}", `{}`, strings.Replace(valid, "test.service", "--bad.service", 1), strings.Replace(valid, "test.service", "app-*.service", 1), strings.Replace(valid, `"/"`, `"/../home"`, 1), strings.Replace(valid, `"host":"`, `"host":"other-`, 1), strings.Replace(valid, "2G", "-1", 1)} {
		put(t, file, invalid)
		d := newDoctor(file)
		if d.profile != "invalid" || len(d.policy.System) != 0 || d.policyError == "" {
			t.Fatalf("applied invalid config %s", invalid)
		}
	}
}
