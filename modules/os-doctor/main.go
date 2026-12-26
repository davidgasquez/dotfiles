// os-doctor diagnoses one snapshot before projecting any response.
package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/signal"
	"slices"
	"syscall"
	"time"
)

const (
	ok       = "ok"
	warning  = "warning"
	critical = "critical"
	unknown  = "unknown"
)

var exits = map[string]int{ok: 0, warning: 1, critical: 2, unknown: 3}

type finding struct {
	Check    string
	Code     string
	Severity string
	Subject  string
	Detail   string
	Next     string
}

type metrics map[string]any

type result struct {
	ID         string
	Status     string
	Coverage   string
	SkipReason string
	Duration   int64
	Metrics    metrics
	Gaps       []string
	Next       string
	findings   []finding
}

func (r *result) issue(level, code, subject, detail, next string) {
	r.findings = append(r.findings, finding{r.ID, code, level, subject, detail, next})
	if level == critical || r.Status == ok {
		r.Status = level
	}
}

func (r *result) gap(reason string) {
	if !slices.Contains(r.Gaps, reason) {
		r.Gaps = append(r.Gaps, reason)
	}
}

func (r *result) finish(elapsed time.Duration) {
	r.Duration = elapsed.Milliseconds()
	if r.Coverage == "skipped" {
		r.Status = unknown
	}
	if len(r.Gaps) > 0 {
		r.Coverage = "partial"
		if len(r.Metrics) == 0 {
			r.Coverage = "unavailable"
		}
		if r.Status == ok {
			r.Status = unknown
		}
		r.Next = r.followUp()
	}
}

type report struct {
	Host, Profile    string
	Collected        time.Time
	Duration         int64
	Status, Coverage string
	Skipped          int
	Checks           []result
	Findings         []finding
}

func (d *doctor) collect(selected []probe, timeout time.Duration) report {
	ctx, cancel := context.WithDeadline(context.Background(), d.now.Add(timeout))
	defer cancel()
	d.ctx = ctx
	rep := report{Host: d.host, Profile: d.profile, Collected: d.now.UTC(), Status: ok, Coverage: "complete"}
	// Independent, fixed fan-out. A blocked kernel/sysfs read must not hold up
	// other results or the caller. Only the receiver mutates the final report.
	done := make(chan result, len(selected))
	for _, p := range selected {
		if ctx.Err() != nil {
			break
		}
		go func() {
			start := time.Now()
			r := result{ID: p.id, Status: ok, Coverage: "complete", Metrics: metrics{}}
			p.run(d, &r)
			r.finish(time.Since(start))
			done <- r
		}()
	}
	completed := make(map[string]result)
wait:
	for len(completed) < len(selected) {
		select {
		case r := <-done:
			completed[r.ID] = r
		case <-ctx.Done():
			// The deadline may race with delivery of an already finished result.
			for {
				select {
				case r := <-done:
					completed[r.ID] = r
				default:
					break wait
				}
			}
		}
	}
	if d.policyError != "" {
		r := result{ID: "profile", Status: ok}
		r.gap(d.policyError)
		r.finish(0)
		rep.add(r)
	}
	for _, p := range selected {
		r, found := completed[p.id]
		if !found {
			r = result{ID: p.id, Status: ok}
			r.gap("timeout")
			r.finish(timeout)
		}
		rep.add(r)
	}
	slices.SortStableFunc(rep.Findings, func(a, b finding) int { return exits[b.Severity] - exits[a.Severity] })
	if rep.Skipped == len(rep.Checks) {
		rep.Coverage = "skipped"
	}
	if rep.Status == ok && rep.Coverage != "complete" {
		rep.Status = unknown
	}
	rep.Duration = time.Since(d.now).Milliseconds()
	return rep
}

func (rep *report) add(r result) {
	rep.Checks = append(rep.Checks, r)
	if r.Coverage == "skipped" {
		rep.Skipped++
	}
	rep.Findings = append(rep.Findings, r.findings...)
	if len(r.Gaps) > 0 {
		rep.Coverage = "partial"
	}
	if r.Status == critical || r.Status == warning && rep.Status == ok {
		rep.Status = r.Status
	}
}

func (r request) run() (string, int) {
	switch r.mode {
	case "help":
		return help(), 0
	case "version":
		return "os-doctor " + version + "\n", 0
	case "list":
		return r.list(), 0
	}
	start := time.Now()
	loaded := make(chan *doctor, 1)
	go func() { loaded <- newDoctor(r.config) }()
	var d *doctor
	select {
	case d = <-loaded:
	case <-time.After(r.timeout):
		d = &doctor{host: "localhost", profile: "invalid", policyError: "config_timeout", run: command}
	}
	d.now, d.since, d.limit = start, r.since, r.limit
	rep := d.collect(r.selected, r.timeout)
	return r.render(rep), exits[rep.Status]
}

func cli(args []string, out, errOut io.Writer) int {
	r, err := parse(args)
	if err != nil {
		fmt.Fprintln(errOut, err)
		return usageExit
	}
	text, code := r.run()
	if n, err := io.WriteString(out, text); err != nil || n != len(text) {
		fmt.Fprintln(errOut, "Write failed. Discard partial output and check the destination.")
		return 3
	}
	return code
}

func main() {
	// Handle a broken pipe like any other failed output write.
	signal.Notify(make(chan os.Signal, 1), syscall.SIGPIPE)
	os.Exit(cli(os.Args[1:], os.Stdout, os.Stderr))
}
