package main

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestToolProfiles(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	for _, tc := range []struct {
		profile, user          string
		desktop, agents, other bool
	}{
		{"generic", "", false, false, false}, {"host", "", true, true, false},
		{"host", "", false, true, false}, {"host", "not-a-real-user", true, false, true},
	} {
		d := newDoctor("none")
		d.profile, d.policy.User, d.policy.Desktop = tc.profile, tc.user, tc.desktop
		r := fresh()
		d.tools(r)
		missing := r.Metrics["missing"].([]string)
		for _, name := range []string{"google-chrome-stable", "hypruse"} {
			if slices.Contains(missing, name) != (tc.desktop && tc.agents) {
				t.Fatal(tc, name, r)
			}
		}
		if slices.Contains(missing, "agy") != tc.agents || slices.Contains(missing, "qmd") != tc.agents || slices.Contains(missing, "node") || slices.Contains(missing, "gog") || slices.Contains(r.Gaps, "different_session_user") != tc.other {
			t.Fatal(tc, r)
		}
		if !tc.agents {
			r = fresh()
			d.manifest(r)
			if tc.other && !slices.Contains(r.Gaps, "different_session_user") || !tc.other && r.Coverage != "skipped" {
				t.Fatal(tc, r)
			}
		}
	}
}

func TestShadowedAgentCLI(t *testing.T) {
	bin, profile := t.TempDir(), t.TempDir()
	t.Setenv("PATH", bin)
	marker := filepath.Join(bin, "executed")
	for _, name := range []string{"pi", "codex", "claude"} {
		if err := os.WriteFile(filepath.Join(bin, name), []byte("#!/bin/sh\n: > "+marker), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(filepath.Join(bin, "pi"), filepath.Join(profile, "pi")); err != nil {
		t.Fatal(err)
	}
	put(t, filepath.Join(profile, "codex"), "not the same file")
	r := fresh()
	checkPath(r, []string{"pi", "codex", "claude", "agy"}, profile)
	assertStatus(t, r, warning)
	states := r.Metrics["agents"].(map[string]string)
	if states["pi"] != "deployed" || states["codex"] != "shadowed" || states["claude"] != "not_deployed" || states["agy"] != "missing" || len(r.findings) != 3 {
		t.Fatal(r)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("executed PATH entry")
	}
}

func TestCheckoutMetadata(t *testing.T) {
	base := t.TempDir()
	plugins := base + "/modules/agents/pi-roam/plugins/"
	const good = `{"name":"example.one","title":"test","version":"1.0.0","description":"SECRET"}`
	add := func(name, content string) {
		t.Helper()
		dir := plugins + name
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if content != "" {
			put(t, dir+"/plugin.json", content)
		}
		if name != "support" {
			put(t, dir+"/plugin.ts", "// fixture")
		}
	}
	add("first", good)
	add("support", "")
	put(t, base+"/AGENTS.md", "present")
	put(t, base+"/flake.lock", "{}")
	lock := fmt.Sprintf("%x", sha256.Sum256([]byte("{}")))
	for _, digest := range []string{lock, strings.Repeat("a", 64)} {
		r := fresh()
		checkCheckout(r, base, digest)
		assertStatus(t, r, ok)
		if r.Metrics["lock_matches_deployment"] != (digest == lock) || r.Metrics["plugin_directories"] != 1 || r.Metrics["distinct_plugin_manifests"] != 1 {
			t.Fatal(r)
		}
	}
	add("dupe", good)
	add("broken-SECRET", "{")
	add("missing", "")
	add("empty", "{}")
	add("large", strings.Repeat("a", 65537))
	add("link", "")
	if err := os.Symlink(base+"/AGENTS.md", plugins+"link/plugin.json"); err != nil {
		t.Fatal(err)
	}
	put(t, base+"/AGENTS.md", "")
	put(t, base+"/flake.lock", "{")
	r := fresh()
	checkCheckout(r, base, lock)
	assertStatus(t, r, warning)
	problems := r.Metrics["plugin_problems"].(map[string]int)
	if len(r.findings) != 3 || problems["duplicate_name"] != 1 || problems["invalid_manifest"] != 2 || problems["missing_file"] != 1 || problems["unsafe_or_oversized"] != 2 {
		t.Fatal(r)
	}
	if text := renderRow(r); strings.Contains(text, "SECRET") {
		t.Fatal(text)
	}
	r = fresh()
	checkCheckout(r, t.TempDir(), lock)
	if len(r.findings) != 3 {
		t.Fatal(r)
	}
}

func TestLingerMarker(t *testing.T) {
	path := filepath.Join(t.TempDir(), "marker")
	r := fresh()
	checkLinger(r, path)
	assertStatus(t, r, warning)
	put(t, path, "")
	r = fresh()
	checkLinger(r, path)
	assertStatus(t, r, ok)
	if r.Metrics["linger_marker"] != true {
		t.Fatal(r)
	}
	r = fresh()
	checkLinger(r, path+"/inaccessible")
	assertStatus(t, r, unknown)
}

func TestToolLimits(t *testing.T) {
	for raw, want := range map[string]string{"1024 524288": ok, "524288 unlimited": ok, "unlimited unlimited": ok, "100 200": warning, "bad": unknown, "unlimited 1000": unknown, "3 2": unknown, "-1 5": unknown} {
		r := fresh()
		checkOpenFiles(r, raw, 65536)
		assertStatus(t, r, want)
		if raw == "1024 524288" && r.Metrics["nofile_soft_below_target"] != true {
			t.Fatal(r)
		}
	}
	r := fresh()
	checkOpenFiles(r, "15 15", 0)
	checkInotify(r, "watches", "4096", 0)
	assertStatus(t, r, ok)
	for value, want := range map[string]string{"0": warning, "524287": warning, "524288": ok, "1048576": ok, "bad": unknown} {
		r := fresh()
		checkInotify(r, "watches", value, 524288)
		assertStatus(t, r, want)
	}
}

func TestCgroupDelegation(t *testing.T) {
	root := t.TempDir()
	parent := root + "/slice"
	leaf := parent + "/unit"
	if err := os.MkdirAll(leaf, 0700); err != nil {
		t.Fatal(err)
	}
	put(t, leaf+"/cgroup.controllers", "\n")
	put(t, parent+"/cgroup.controllers", "cpu pids memory\n")
	put(t, parent+"/cpu.max", "150000 100000")
	put(t, parent+"/pids.max", "64")
	put(t, parent+"/pids.current", "50")
	put(t, parent+"/memory.max", "10000")
	put(t, parent+"/memory.current", "9990")
	put(t, parent+"/memory.events", "oom_kill 2")
	put(t, parent+"/memory.pressure", "full avg10=2 avg60=2 avg300=0")
	r := fresh()
	checkCgroup(r, root, "slice/unit")
	assertStatus(t, r, warning)
	if len(r.Gaps) != 0 || len(r.findings) != 2 || r.Metrics["pids_headroom"] != uint64(14) || r.Metrics["cpu_quota_cores"] != 1.5 || r.Metrics["memory_headroom"] != uint64(10) {
		t.Fatal(r)
	}
	put(t, leaf+"/cgroup.controllers", "cpu memory")
	r = fresh()
	checkCgroup(r, root, "slice/unit")
	if !slices.Contains(r.Gaps, "cpu_quota") || !slices.Contains(r.Gaps, "memory_current") {
		t.Fatal(r)
	}
}

func TestClockBootGrace(t *testing.T) {
	for _, tc := range []struct {
		up    int64
		known bool
		want  string
	}{{299, true, ok}, {300, true, warning}, {0, false, warning}} {
		r := fresh()
		checkUnsyncedClock(r, tc.up, tc.known)
		assertStatus(t, r, tc.want)
		if (r.Metrics["boot_grace"] == true) != (tc.want == ok) {
			t.Fatal(tc, r)
		}
	}
}

func TestLocalTailscale(t *testing.T) {
	d := newDoctor("none")
	d.now = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, tc := range []struct{ state, self, reason, want, code string }{
		{"Running", `{"Online":true}`, "", ok, ""},
		{"Running", `{"Online":true,"KeyExpiry":"2026-01-15T00:00:00Z"}`, "", ok, ""},
		{"Running", `{"Online":true,"KeyExpiry":"2026-01-14T23:59:59Z"}`, "", warning, "tailscale.expiring"},
		{"Running", `{"Online":true,"KeyExpiry":"2025-01-15T00:00:00Z"}`, "", warning, "tailscale.expired"},
		{"Running", `{"Online":true,"Expired":true}`, "", warning, "tailscale.expired"},
		{"Running", `{"Online":false}`, "command_warning", warning, "tailscale.offline"},
		{"NeedsLogin", `null`, "", warning, "tailscale.not_running"},
		{"Running", `null`, "", unknown, ""}, {"Running", `{}`, "", unknown, ""},
		{"SECRET", `null`, "", unknown, ""}, {"Running", `bad`, "", unknown, ""},
	} {
		d.run = func(_ context.Context, name string, args ...string) ([]byte, string) {
			if name != "tailscale" || !slices.Equal(args, []string{"status", "--json", "--peers=false"}) {
				t.Fatal(name, args)
			}
			return []byte(`{"AuthURL":"SECRET","Peer":{"SECRET":{}},"BackendState":"` + tc.state + `","Self":` + tc.self + `}`), tc.reason
		}
		r := fresh()
		d.tailscale(r)
		assertStatus(t, r, tc.want)
		if tc.code != "" && (len(r.findings) != 1 || r.findings[0].Code != tc.code) || tc.reason != "" && len(r.Gaps) == 0 {
			t.Fatal(r)
		}
		if strings.Contains(fmt.Sprint(r), "SECRET") {
			t.Fatal(r)
		}
	}
}

func TestLiveAgentServices(t *testing.T) {
	units := map[string]map[string]string{
		"pi-roam.service":              {"ActiveState": "active", "SubState": "running", "MainPID": "52"},
		"chrome-background.service":    {"ActiveState": "inactive"},
		"t3code.service":               {"ActiveState": "active", "SubState": "running", "MainPID": "4"},
		"codex-remote-control.service": {"ActiveState": "active", "SubState": "running", "MainPID": "5"},
	}
	d := newDoctor("none")
	for _, tc := range []struct{ body, reason, want string }{
		{"<title>Pi Roam</title>SECRET\n200", "", ok},
		{"SECRET\n200", "", unknown}, {"SECRET\n302", "", warning},
		{"SECRET\n503", "", warning}, {"SECRET", "", unknown},
		{"", "connection_failed", warning}, {"", "timeout", unknown},
	} {
		d.run = func(_ context.Context, name string, args ...string) ([]byte, string) {
			if name != "roam" || len(args) != 0 {
				t.Fatal(name, args)
			}
			return []byte(tc.body), tc.reason
		}
		r := fresh()
		r.ID = "user"
		d.agentServices(r, units, true)
		assertStatus(t, r, tc.want)
		text := renderRow(r)
		if strings.Contains(text, "SECRET") || !strings.Contains(text, "chrome-background=inactive pi-roam=running t3code=running") || strings.Contains(text, "codex-remote-control") {
			t.Fatal(text)
		}
	}
	d.run = func(context.Context, string, ...string) ([]byte, string) {
		t.Fatal("unexpected request")
		return nil, ""
	}
	d.policy.Session = []string{"codex-remote-control.service", "t3code.service"}
	r := fresh()
	d.agentServices(r, units, false)
	assertStatus(t, r, ok)
	if !strings.Contains(renderRow(r), "codex-remote-control=running t3code=running") {
		t.Fatal(r)
	}
	d.policy.Session = nil
	units["pi-roam.service"]["MainPID"] = "0"
	r = fresh()
	d.agentServices(r, units, true)
	assertStatus(t, r, unknown)
}
