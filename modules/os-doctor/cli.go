package main

import (
	"fmt"
	"maps"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const (
	usageExit      = 64
	minTimeout     = time.Millisecond
	maxTimeout     = 30 * time.Second
	defaultTimeout = 3 * time.Second
	minSince       = time.Second
	maxSince       = 168 * time.Hour
	defaultSince   = time.Hour
	defaultEntries = 500
	maxEntries     = 2000
)

var version = "dev" // set by package.nix

type request struct {
	mode           string // empty for local diagnosis
	summary        bool   // no explicit selectors
	selected       []probe
	config         string
	timeout, since time.Duration
	limit          int
	fields         []string
}

// The same bounds and explanations serve help, validation and error recovery.
type option struct{ name, usage string }

var options = []option{
	{"--fields", "A,B         Measurements from one local check; keeps findings and gaps"},
	{"--since", fmt.Sprintf("DURATION    Journal window this boot (default %s; %s–%s)", span(defaultSince), minSince, span(maxSince))},
	{"--limit", fmt.Sprintf("N           Records per journal (default %d; 1–%d)", defaultEntries, maxEntries)},
	{"--timeout", fmt.Sprintf("DURATION    Overall deadline (default %s; %s–%s)", defaultTimeout, minTimeout, maxTimeout)},
	{"--config", "PATH|none   Absolute policy path (default /etc/os-doctor.json); none for generic checks"},
}

// Never echo untrusted argv. Only known names and catalog values reach stderr.
func invalid(pos int, reason, help string) error {
	return fmt.Errorf("Argument %d: %s\nSee: os-doctor %s", pos, reason, help)
}

// Parse the entire invocation before loading policy or running any check.
func parse(args []string) (request, error) {
	r := request{timeout: defaultTimeout, since: defaultSince, limit: defaultEntries}
	if slices.Contains(args, "--help") || slices.Contains(args, "-h") {
		return request{mode: "help"}, nil
	}
	i := 0
	if len(args) > 0 {
		switch args[0] {
		case "help":
			return request{mode: "help"}, nil
		case "version", "--version":
			if len(args) > 1 {
				return r, invalid(2, "No arguments expected.", "--help")
			}
			return request{mode: "version"}, nil
		case "list", "share":
			r.mode, i = args[0], 1
		}
	}
	seen := map[string]int{}
	want := selection{}
	for ; i < len(args); i++ {
		arg, pos := args[i], i+1
		if !strings.HasPrefix(arg, "-") {
			if !want.add(arg) {
				return r, invalid(pos, "Unknown selector. Omit selectors for defaults, or use space-separated IDs or groups:\n"+strings.TrimSpace(groupsText()), "list")
			}
			continue
		}
		key, value, inline := strings.Cut(arg, "=")
		switch {
		case r.mode == "list":
			return r, invalid(pos, "list takes no options.", "--help")
		case key == "--share":
			return r, invalid(pos, "Use os-doctor share, not --share.", "--help")
		case key == "--json":
			return r, invalid(pos, "Text output only. Omit --json.", "--help")
		case key == "--fields" && r.mode == "share":
			return r, invalid(pos, "--fields is local only. Omit it for sharing.", "--help")
		case seen[key] != 0:
			return r, invalid(pos, "Specify "+key+" once.", "--help")
		}
		idx := slices.IndexFunc(options, func(o option) bool { return o.name == key })
		if idx < 0 {
			return r, invalid(pos, "Unknown option.", "--help")
		}
		seen[key] = pos
		if !inline && i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
			i++
			value = args[i]
		}
		if value == "" {
			return r, invalid(pos, "Missing value. Use "+key+" "+options[idx].usage, "--help")
		}
		if !r.setOption(key, value) {
			return r, invalid(pos, "Invalid value. Use "+key+" "+options[idx].usage, "--help")
		}
	}
	r.summary = len(want) == 0
	if r.summary {
		want["default"] = true
		want["all"] = r.mode == "list"
	}
	r.selected = want.probes()
	for _, key := range []string{"--since", "--limit"} {
		if seen[key] != 0 && !contains(r.selected, "journal") {
			return r, invalid(seen[key], key+" requires journal.", "--help")
		}
	}
	if pos := seen["--fields"]; pos > 0 {
		if len(r.selected) != 1 {
			return r, invalid(pos, "--fields requires one check ID.", "--help")
		}
		p := r.selected[0]
		allowed := strings.Fields(p.fields)
		for i, name := range r.fields {
			if !slices.Contains(allowed, name) {
				return r, invalid(pos, "Unknown field. Choose from: "+p.fields, "list "+p.id)
			}
			if slices.Contains(r.fields[:i], name) {
				return r, invalid(pos, "Specify each field once.", "list "+p.id)
			}
		}
	}
	return r, nil
}

func (r *request) setOption(key, value string) bool {
	var err error
	switch key {
	case "--timeout":
		r.timeout, err = time.ParseDuration(value)
		return err == nil && r.timeout >= minTimeout && r.timeout <= maxTimeout
	case "--since":
		r.since, err = time.ParseDuration(value)
		return err == nil && r.since >= minSince && r.since <= maxSince
	case "--limit":
		r.limit, err = strconv.Atoi(value)
		return err == nil && r.limit > 0 && r.limit <= maxEntries
	case "--config":
		r.config = value
		return value == "none" || filepath.IsAbs(value) && filepath.Clean(value) == value && strings.IndexFunc(value, unicode.IsControl) < 0
	case "--fields":
		r.fields = strings.Split(value, ",")
		return true
	}
	return false
}

func groupsText() string {
	var b strings.Builder
	for _, name := range slices.Sorted(maps.Keys(groups)) {
		fmt.Fprintf(&b, "%-13s%s\n", name, strings.Join(groups[name], " "))
	}
	b.WriteString("default      All except activity\nall          Includes activity (500ms sample)\n")
	return b.String()
}

func help() string {
	var b strings.Builder
	b.WriteString(`os-doctor                       Run fast checks; show faults, next steps and gaps
os-doctor ID|GROUP ...          Show evidence; overlapping checks run once
os-doctor share [ID|GROUP ...]  Safe to share; no upload, no measurements
os-doctor list [ID|GROUP ...]   Check descriptions and fields
os-doctor version

Options before or after IDs (--name value or --name=value; --since and --limit require journal):
`)
	for _, opt := range options {
		fmt.Fprintf(&b, "%-11s%s\n", opt.name, opt.usage)
	}
	b.WriteString("\nGroups and check IDs:\n" + groupsText())
	b.WriteString(`
Example: os-doctor journal --since 2h --fields error_entries,by_kind
Read-only as the session user. Read stdout and coverage on exits 0 OK, 1 warning, 2 critical, 3 unknown. Usage error: 64.
`)
	return b.String()
}

func (r request) list() string {
	var b strings.Builder
	if r.summary {
		b.WriteString(groupsText() + "\n")
	}
	for _, p := range r.selected {
		fmt.Fprintf(&b, "%s: %s\n  Fields: %s\n", p.id, p.purpose, p.fields)
	}
	return b.String()
}

// Omit the zero minutes/seconds Go adds to whole hours and minutes.
func span(d time.Duration) string {
	if d%time.Hour == 0 {
		return fmt.Sprintf("%dh", d/time.Hour)
	}
	if d%time.Minute == 0 {
		return fmt.Sprintf("%dm", d/time.Minute)
	}
	return d.String()
}
