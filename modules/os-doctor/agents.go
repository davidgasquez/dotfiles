package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
)

var agentCLIs = []string{"pi", "pi-roam", "codex", "claude", "t3", "agy"}

func (d *doctor) tools(r *result) {
	required := []string{"bash", "git", "nix", "nixos-rebuild", "systemctl", "journalctl"}
	if d.policy.Upgrade {
		required = append(required, "os-update")
	}
	if d.profile == "host" && !d.owner() {
		r.gap("different_session_user")
	} else if d.profile == "host" {
		required = append(required, "jq", "rg", "gh", "git-lfs", "make", "file", "unzip", "pdftotext", "ffmpeg", "qmd")
		required = append(required, agentCLIs...)
		if d.policy.Desktop {
			required = append(required, "google-chrome-stable", "hypruse", "t3code-desktop", "open-pi-roam-project", "open-t3-project")
			optional := map[string]bool{}
			for _, name := range []string{"gog", "wacli", "slacrawl"} {
				_, err := exec.LookPath(name)
				optional[name] = err == nil
			}
			r.Metrics["optional"] = optional
		}
	}
	checkPath(r, required, filepath.Join("/etc/profiles/per-user", d.policy.User, "bin"))
}

func checkPath(r *result, required []string, bin string) {
	missing := []string{}
	states := map[string]string{}
	for _, name := range required {
		path, err := exec.LookPath(name)
		if err != nil {
			missing = append(missing, name)
		}
		if slices.Contains(agentCLIs, name) {
			if err != nil {
				states[name] = "missing"
			} else {
				states[name] = agentPath(r, name, path, bin)
			}
		}
	}
	if len(states) != 0 {
		r.Metrics["agents"] = states
	}
	r.Metrics["expected"] = required
	r.Metrics["missing"] = missing
	if len(missing) > 0 {
		r.issue(warning, "tools.missing", "PATH", "Unresolved: "+strings.Join(missing, ", "), "Compare caller PATH with the system and user profile bin directories.")
	}
}

// A working CLI in an interactive shell can mask a broken Home Manager
// installation. Compare file identity across symlink chains, never print paths.
func agentPath(r *result, name, path, bin string) string {
	found, err := os.Stat(path)
	deployed, profileErr := os.Stat(filepath.Join(bin, name))
	switch {
	case os.IsNotExist(profileErr):
		r.issue(warning, "tools.not_deployed", name, "On PATH but absent from the deployed user profile", "Inspect Home Manager activation: os-doctor system")
		return "not_deployed"
	case err != nil || profileErr != nil:
		r.gap("profile:" + name)
		return unknown
	case !os.SameFile(found, deployed):
		r.issue(warning, "tools.shadowed", name, "PATH and deployed profile resolve to different files", "Inspect PATH order for an intentional dev-shell override.")
		return "shadowed"
	default:
		return "deployed"
	}
}

func (d *doctor) manifest(r *result) {
	if d.profile != "host" {
		r.Coverage, r.SkipReason = "skipped", "no_managed_checkout"
		return
	}
	if !d.owner() {
		r.gap("different_session_user")
		return
	}
	checkCheckout(r, "/etc/nixos", d.policy.LockSHA256)
}

// Live plugins are deliberately outside the deployed snapshot. Inspect only
// bounded metadata in this checkout, never run plugin code or read home files.
func checkCheckout(r *result, path, deployed string) {
	root, err := os.OpenRoot(path)
	if err != nil {
		r.gap("checkout")
		return
	}
	defer root.Close()
	info, err := root.Lstat("AGENTS.md")
	if err != nil && !os.IsNotExist(err) {
		r.gap("instructions")
	} else {
		var problem string
		switch {
		case err != nil:
			problem = "Missing from checkout"
		case !info.Mode().IsRegular():
			problem = "Not a regular file"
		case info.Size() <= 0:
			problem = "Empty file"
		}
		r.Metrics["instructions_present"] = problem == ""
		if problem != "" {
			r.issue(warning, "manifest.instructions", "AGENTS.md", problem, "Compare /etc/nixos/AGENTS.md type and size with HEAD.")
		}
	}
	if deployed != "" {
		data, err := metadata(root, "flake.lock", MiB)
		switch {
		case os.IsNotExist(err):
			r.issue(warning, "manifest.lock_missing", "flake.lock", "Missing from checkout", "Check whether HEAD tracks flake.lock in /etc/nixos.")
		case err != nil:
			r.gap("checkout_lock")
		case !json.Valid(data):
			r.issue(warning, "manifest.lock_invalid", "flake.lock", "Invalid JSON in checkout", "Compare /etc/nixos/flake.lock with HEAD for unresolved conflicts.")
		default:
			// os-update merges upstream without moving a dirty checkout.
			r.Metrics["lock_matches_deployment"] = fmt.Sprintf("%x", sha256.Sum256(data)) == deployed
		}
	}
	plugins, err := root.OpenRoot("modules/agents/pi-roam/plugins")
	if os.IsNotExist(err) {
		r.issue(warning, "manifest.plugins", "Pi Roam", "Live plugin directory missing", "Check whether HEAD contains modules/agents/pi-roam/plugins/ entries.")
	} else if err != nil {
		r.gap("plugin_directory")
	} else {
		defer plugins.Close()
		checkPlugins(r, plugins)
	}
}

func metadata(root *os.Root, name string, limit int64) ([]byte, error) {
	info, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > limit {
		return nil, os.ErrInvalid
	}
	f, err := root.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if int64(len(data)) > limit {
		return nil, os.ErrInvalid
	}
	return data, err
}

var pluginName = regexp.MustCompile(`^[a-z0-9]+([.-][a-z0-9]+)*$`)

func checkPlugins(r *result, root *os.Root) {
	dir, err := root.Open(".")
	if err != nil {
		r.gap("plugin_directory")
		return
	}
	defer dir.Close()
	entries, err := dir.ReadDir(129)
	if err != nil && err != io.EOF || len(entries) > 128 {
		r.gap("plugin_listing")
		return
	}
	seen := map[string]bool{}
	problems := map[string]int{}
	total := 0
	for _, entry := range entries {
		if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") || entry.Name() == "node_modules" {
			continue
		}
		data, err := metadata(root, entry.Name()+"/plugin.json", 64*1024)
		code, codeErr := root.Lstat(entry.Name() + "/plugin.ts")
		if os.IsNotExist(err) && os.IsNotExist(codeErr) {
			continue // a supporting directory, not a plugin
		}
		total++
		var plugin struct{ Name, Version, Title, Description string }
		switch {
		case os.IsNotExist(err) || os.IsNotExist(codeErr):
			problems["missing_file"]++
		case errors.Is(err, os.ErrInvalid):
			problems["unsafe_or_oversized"]++
		case err != nil || codeErr != nil:
			r.gap("plugin_metadata")
		case !code.Mode().IsRegular() || code.Size() == 0:
			problems["invalid_entrypoint"]++
		case json.Unmarshal(data, &plugin) != nil || !pluginName.MatchString(plugin.Name) || len(plugin.Name) > 128 ||
			plugin.Version == "" || plugin.Title == "" || plugin.Description == "":
			problems["invalid_manifest"]++
		case seen[plugin.Name]:
			problems["duplicate_name"]++
		default:
			seen[plugin.Name] = true
		}
	}
	r.Metrics["plugin_directories"] = total
	r.Metrics["distinct_plugin_manifests"] = len(seen)
	if total > 0 && len(problems) == 0 {
		return
	}
	r.Metrics["plugin_problems"] = problems
	if total == 0 {
		r.issue(warning, "manifest.plugins", "Pi Roam", "No live plugin directories detected", "Compare modules/agents/pi-roam/plugins/ layout with HEAD.")
		return
	}
	var counts []string
	for kind, n := range problems {
		counts = append(counts, fmt.Sprintf("%s=%d", kind, n))
	}
	slices.Sort(counts)
	r.issue(warning, "manifest.plugins", "Pi Roam", strings.Join(counts, ", "), "Check live plugin.json (regular, max 64 KiB, unique name) and plugin.ts (regular, nonempty).")
}

// Optional desktop apps may be closed. Report only the state systemd sees;
// a running Chrome process is not proof of browser control or authentication.
func (d *doctor) agentServices(r *result, units map[string]map[string]string, desktop bool) {
	states := map[string]string{}
	for _, name := range []string{"chrome-background", "t3code", "pi-roam", "codex-remote-control"} {
		unit := name + ".service"
		if !slices.Contains(d.policy.Session, unit) && !(desktop && name != "codex-remote-control") {
			continue
		}
		p := units[unit]
		switch {
		case p["LoadState"] == "not-found":
			states[name] = "not_found"
		case p["ActiveState"] == "active" && p["SubState"] == "running":
			if pid, ok := number(p["MainPID"]); ok && pid > 0 {
				states[name] = "running"
			} else {
				r.gap("main_pid:" + name)
			}
		case safeToken.MatchString(p["ActiveState"]):
			states[name] = p["ActiveState"]
		default:
			r.gap("service_state:" + name)
		}
	}
	if len(states) > 0 {
		r.Metrics["agent_services"] = states
	}
	if !desktop || states["pi-roam"] != "running" {
		return
	}
	data, reason := d.run(d.ctx, "roam")
	if reason == "connection_failed" {
		r.issue(warning, "roam.unreachable", "Pi Roam", "Running but not accepting connections on loopback:8799", "Recheck after startup: os-doctor user")
		return
	}
	if reason != "" {
		r.gap("roam:" + reason)
		return
	}
	// Never print or parse any session data. A generic HTTP 200 on the same
	// port is not positive evidence that the desktop app can reach Roam.
	if len(data) < 4 || data[len(data)-4] != '\n' {
		r.gap("roam:response")
		return
	}
	code, valid := number(string(data[len(data)-3:]))
	if !valid || code < 100 || code > 599 {
		r.gap("roam:response")
		return
	}
	r.Metrics["roam_http"] = code
	if code != 200 {
		r.issue(warning, "roam.unreachable", "Pi Roam", fmt.Sprintf("Desktop URL returned HTTP %d", code), "Check the loopback listener for pi-roam.service on port 8799.")
	} else if !bytes.Contains(data, []byte("<title>Pi Roam</title>")) {
		r.gap("roam:unrecognized_page")
	}
}
