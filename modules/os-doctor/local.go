package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	MiB = 1024 * 1024
	GiB = 1024 * MiB
)

type policy struct {
	Version                                              int
	Host, User                                           string
	Mounts                                               map[string]string
	MinFree, MaxFree                                     string
	Upgrade, Zram, Desktop, Linger                       bool
	InotifyWatches, InotifyInstances, OpenFiles          uint64
	LockSHA256, DeviceTree                               string
	InputTimes                                           map[string]int64
	Battery                                              struct{ Low, Critical, Action int }
	System, Session, Graphical, SystemTimers, UserTimers []string
}

type doctor struct {
	ctx                        context.Context
	now                        time.Time
	since                      time.Duration
	limit                      int
	policy                     policy
	host, profile, policyError string
	run                        func(context.Context, string, ...string) ([]byte, string)
}

var (
	safeToken = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.+:-]{0,95}$`)
	safeUnit  = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}\.(service|socket|timer|target|path|slice|scope|mount|automount|device|swap)$`)
	safeMount = regexp.MustCompile(`^/[a-zA-Z0-9_./-]*$`)
)

func newDoctor(path string) *doctor {
	d := &doctor{now: time.Now(), run: command, profile: "generic", host: "localhost"}
	if host, err := os.Hostname(); err == nil && safeToken.MatchString(host) {
		d.host = host
	}
	if path == "none" {
		return d
	}
	optional := path == ""
	if optional {
		path = "/etc/os-doctor.json"
	}
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if optional && os.IsNotExist(err) {
		return d
	}
	if err == nil {
		defer f.Close()
		if info, e := f.Stat(); e == nil && info.Mode().IsRegular() && info.Size() <= 64*1024 {
			var p policy
			dec := json.NewDecoder(io.LimitReader(f, 65537))
			dec.DisallowUnknownFields()
			if dec.Decode(&p) == nil && dec.Decode(new(any)) == io.EOF && p.valid() {
				if p.Host != d.host {
					d.policyError = "host_mismatch"
				} else {
					d.policy = p
					d.profile = "host"
					return d
				}
			}
		}
	}
	d.profile = "invalid"
	if d.policyError == "" {
		d.policyError = "invalid_or_unreadable_config"
	}
	return d
}

func (p policy) valid() bool {
	if p.Version != 1 || !safeToken.MatchString(p.Host) || !safeToken.MatchString(p.User) || p.Mounts["/"] == "" || len(p.System) == 0 {
		return false
	}
	if parseSize(p.MinFree) == 0 || parseSize(p.MaxFree) < parseSize(p.MinFree) {
		return false
	}
	if p.LockSHA256 != "" && !regexp.MustCompile(`^[0-9a-f]{64}$`).MatchString(p.LockSHA256) {
		return false
	}
	for name := range p.InputTimes {
		if !safeToken.MatchString(name) {
			return false
		}
	}
	if p.DeviceTree != "" && (!filepath.IsLocal(p.DeviceTree) || !strings.HasSuffix(p.DeviceTree, ".dtb")) {
		return false
	}
	for path, typ := range p.Mounts {
		if !safeMount.MatchString(path) || filepath.Clean(path) != path || !safeToken.MatchString(typ) {
			return false
		}
	}
	for _, units := range [][]string{p.System, p.Session, p.Graphical, p.SystemTimers, p.UserTimers} {
		for _, u := range units {
			if !safeUnit.MatchString(u) {
				return false
			}
		}
	}
	for _, u := range slices.Concat(p.SystemTimers, p.UserTimers) {
		if !strings.HasSuffix(u, ".timer") {
			return false
		}
	}
	return true
}

func (d *doctor) owner() bool {
	if d.policy.User == "" {
		return true
	}
	u, err := user.Current()
	return err == nil && u.Username == d.policy.User
}

func parseSize(s string) uint64 {
	if len(s) == 0 {
		return 0
	}
	factor := uint64(1)
	if i := strings.IndexByte("KMGT", s[len(s)-1]); i >= 0 {
		factor <<= 10 * (i + 1)
		s = s[:len(s)-1]
	}
	n, err := strconv.ParseUint(s, 10, 64)
	if err != nil || n > ^uint64(0)/factor {
		return 0
	}
	return n * factor
}

// Keep command output bounded even when a unit has an enormous description.
// Closing stdout on overflow also stops journalctl from streaming more data.
type cappedBuffer struct {
	buf       bytes.Buffer
	remaining int
	overflow  bool
}

func (b *cappedBuffer) Write(p []byte) (int, error) {
	if len(p) > b.remaining {
		b.overflow = true
		return 0, io.ErrShortWrite
	}
	b.remaining -= len(p)
	return b.buf.Write(p)
}

func command(ctx context.Context, name string, args ...string) ([]byte, string) {
	// Use the running system's tools, not project-supplied PATH entries, bus
	// addresses, environment overrides, pagers or password prompts.
	path := "/run/current-system/sw/bin/" + name
	env := []string{"LC_ALL=C", "SYSTEMD_COLORS=0", "XDG_RUNTIME_DIR=/run/user/" + strconv.Itoa(os.Getuid())}
	switch name {
	case "roam":
		// Same address as the desktop launcher. Ignore curlrc, proxies and
		// redirects; never use caller-supplied arguments, cookies or URLs.
		path = "/run/current-system/sw/bin/curl"
		args = []string{"-q", "--silent", "--noproxy", "*", "--max-time", "1", "--max-filesize", "131072", "--write-out", "\n%{http_code}", "http://127.0.0.1:8799/"}
	case "systemctl", "journalctl", "prlimit", "tailscale":
		// Leave budget for later calls in the same check.
		if end, ok := ctx.Deadline(); ok {
			var cancel context.CancelFunc
			ctx, cancel = context.WithTimeout(ctx, max(250*time.Millisecond, time.Until(end)/2))
			defer cancel()
		}
	default:
		return nil, "unsupported_command"
	}
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Dir = "/"
	cmd.Env = env
	cmd.WaitDelay = 100 * time.Millisecond
	cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
	stdout := cappedBuffer{remaining: 4 * MiB}
	stderr := cappedBuffer{remaining: 8192}
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	switch {
	case ctx.Err() != nil:
		return nil, "timeout"
	case stdout.overflow || stderr.overflow:
		return nil, "output_limit"
	case errors.Is(err, os.ErrNotExist):
		return nil, "tool_missing"
	case errors.Is(err, os.ErrPermission) || strings.Contains(stderr.buf.String(), "Permission denied") || strings.Contains(stderr.buf.String(), "Access denied"):
		return nil, "permission_denied"
	case strings.Contains(stderr.buf.String(), "No journal files"):
		return nil, "no_journal_files"
	case name == "roam" && err != nil:
		var exit *exec.ExitError
		if errors.As(err, &exit) && exit.ExitCode() == 7 {
			return nil, "connection_failed"
		}
		return nil, "request_incomplete"
	case err != nil:
		return nil, "command_failed"
	case stderr.buf.Len() != 0:
		return stdout.buf.Bytes(), "command_warning"
	}
	return stdout.buf.Bytes(), ""
}

func read(path string) string        { b, _ := os.ReadFile(path); return strings.TrimSpace(string(b)) }
func number(s string) (uint64, bool) { n, err := strconv.ParseUint(s, 10, 64); return n, err == nil }
func fields(s string) map[string]string {
	out := map[string]string{}
	for line := range strings.SplitSeq(s, "\n") {
		f := strings.Fields(line)
		if len(f) >= 2 {
			out[strings.TrimSuffix(f[0], ":")] = f[1]
		}
	}
	return out
}
