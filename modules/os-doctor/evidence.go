package main

import (
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Keep field names identical to `os-doctor list`. A requested but absent field is
// different from an empty collection, false or zero. Filtering is display-only.
func evidence(b *strings.Builder, data metrics, fields []string) {
	if len(fields) == 0 {
		fields = slices.Sorted(maps.Keys(data))
		// Keep manager state and failed counts above the long unit table.
		if i := slices.Index(fields, "expected_units"); i >= 0 {
			fields = append(slices.Delete(fields, i, i+1), "expected_units")
		}
	}
	for _, key := range fields {
		fmt.Fprintf(b, "  %s:", atom(key))
		v, found := data[key]
		if !found {
			b.WriteString(" not reported\n")
			continue
		}
		switch rows := v.(type) {
		case map[string]metrics:
			if key == "expected_units" {
				unitTable(b, rows)
				continue
			}
			if !table(b, len(rows), "") {
				continue
			}
			for _, name := range slices.Sorted(maps.Keys(rows)) {
				details := "not reported"
				if len(rows[name]) != 0 {
					details = pairs(rows[name])
				}
				fmt.Fprintf(b, "    %s: %s\n", atom(name), details)
			}
		case []volume:
			if !table(b, len(rows), "mount type mode available/total_bytes free/total_inodes nix_store") {
				continue
			}
			for _, v := range rows {
				mode := "rw"
				if v.ReadOnly {
					mode = "ro"
				}
				inodes := "n/a"
				if v.Inodes > 0 {
					inodes = fmt.Sprintf("%d/%d", v.FreeInodes, v.Inodes)
				}
				fmt.Fprintf(b, "    %s %s %s %d/%d %s %t\n", atom(v.Path), atom(v.Type), mode, v.Available, v.Total, inodes, v.Nix)
			}
		case []usage:
			if !table(b, len(rows), "unit cpu_cores memory_bytes anonymous_bytes") {
				continue
			}
			for _, u := range rows {
				fmt.Fprintf(b, "    %s %s %d %d\n", atom(u.Unit), decimalText(u.CPU), u.Memory, u.Anonymous)
			}
		case []eventGroup:
			if !table(b, len(rows), "source kind count first..last (UTC)") {
				continue
			}
			for _, g := range rows {
				interval := stamp(g.First)
				if !g.First.Equal(g.Last) {
					interval += ".." + stamp(g.Last)
				}
				fmt.Fprintf(b, "    %s %s %d %s\n", atom(g.Source), atom(g.Kind), g.Count, interval)
			}
		default:
			fmt.Fprintf(b, " %s\n", value(v))
		}
	}
}

// A timer's state and the last observed service exit are independent. Never
// fill an absent exit status, counter or trigger timestamp with a zero.
func unitTable(b *strings.Builder, rows map[string]metrics) {
	if !table(b, len(rows), "unit load active sub memory_bytes tasks (- = not reported)") {
		return
	}
	for _, name := range slices.Sorted(maps.Keys(rows)) {
		unit := rows[name]
		b.WriteString("    " + atom(unitLabel(name)))
		for _, k := range []string{"LoadState", "ActiveState", "SubState", "memory_bytes", "tasks"} {
			cell := "-"
			if v, found := unit[k]; found {
				cell = value(v)
			}
			b.WriteString(" " + cell)
		}
		if count, found := unit["restarts"]; found {
			b.WriteString(" restarts=" + value(count))
		}
		b.WriteByte('\n')
		if outcome, found := unit["service_observation"]; found {
			b.WriteString("      service=" + value(outcome))
			for _, f := range []struct{ key, label string }{
				{"exit_status", "exit"}, {"last_service_exit", "exited"},
				{"last_trigger", "triggered"}, {"next_realtime_trigger", "next"},
			} {
				if v, ok := unit[f.key]; ok {
					fmt.Fprintf(b, " %s=%s", f.label, value(v))
				}
			}
			b.WriteByte('\n')
		}
	}
}

func table(b *strings.Builder, count int, header string) bool {
	if count == 0 {
		b.WriteString(" none\n")
		return false
	}
	if header != "" {
		b.WriteString(" " + header)
	}
	b.WriteByte('\n')
	return true
}

// Quote ambiguous cells, including whitespace, control characters and bidi
// overrides. Never print a Go object or its private fields as a fallback.
func atom(s string) string {
	if s == "" || strings.ContainsAny(s, " =,\"\\") {
		return strconv.Quote(s)
	}
	return line(s)
}

func stamp(t time.Time) string     { return t.UTC().Format(time.RFC3339Nano) }
func decimalText(n float64) string { return strconv.FormatFloat(n, 'g', 5, 64) }

func pairs[T any](items map[string]T) string {
	var parts []string
	for _, k := range slices.Sorted(maps.Keys(items)) {
		parts = append(parts, atom(k)+"="+value(items[k]))
	}
	if len(parts) == 0 {
		return "none"
	}
	return strings.Join(parts, " ")
}

func value(v any) string {
	switch x := v.(type) {
	case bool, int, int64, uint64:
		return fmt.Sprint(x)
	case float64:
		return decimalText(x)
	case string:
		return atom(x)
	case time.Time:
		return stamp(x)
	case averages:
		return fmt.Sprintf("10s=%g%% 60s=%g%% 300s=%g%%", x.Ten, x.Minute, x.Five)
	case [3]float64:
		return fmt.Sprintf("%g %g %g", x[0], x[1], x[2])
	case []string:
		if len(x) == 0 {
			return "none"
		}
		parts := make([]string, len(x))
		for i, s := range x {
			parts[i] = atom(s)
		}
		return strings.Join(parts, " ")
	case map[string]string:
		return pairs(x)
	case map[string]bool:
		return pairs(x)
	case map[string]int:
		return pairs(x)
	case map[string]int64:
		return pairs(x)
	default:
		return "unsupported metric type"
	}
}
