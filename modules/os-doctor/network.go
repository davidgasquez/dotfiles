package main

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net"
	"slices"
	"syscall"
	"time"
)

// Netlink dumps the local tables. A default is configuration evidence, not
// proof that a policy rule selects it, DNS works or the internet is reachable.
func (d *doctor) network(r *result) {
	if slices.Contains(d.policy.System, "tailscaled.service") {
		defer d.tailscale(r)
	}
	links, err := net.Interfaces()
	up := 0
	running := map[int]bool{}
	if err != nil {
		r.gap("interfaces")
	} else {
		for _, link := range links {
			if link.Flags&net.FlagLoopback != 0 || link.Flags&net.FlagUp == 0 {
				continue
			}
			up++
			if link.Flags&net.FlagRunning != 0 {
				running[link.Index] = true
			}
		}
		r.Metrics["non_loopback_up"] = up
		r.Metrics["running"] = len(running)
	}
	data, err := syscall.NetlinkRIB(syscall.RTM_GETROUTE, syscall.AF_UNSPEC)
	if err != nil {
		r.gap("routes")
		return
	}
	msgs, err := syscall.ParseNetlinkMessage(data)
	if err != nil {
		r.gap("routes")
		return
	}
	checkRoutes(r, msgs, running)
}

func checkRoutes(r *result, msgs []syscall.NetlinkMessage, running map[int]bool) {
	const linkDown = 16 // RTNH_F_LINKDOWN, linux/rtnetlink.h
	v4, v6 := 0, 0
	for _, m := range msgs {
		if m.Header.Flags&0x10 != 0 {
			r.gap("route_dump_interrupted")
		} // NLM_F_DUMP_INTR
		if m.Header.Type != syscall.RTM_NEWROUTE {
			continue
		}
		var route syscall.RtMsg
		if _, err := binary.Decode(m.Data, binary.NativeEndian, &route); err != nil {
			r.gap("route_record")
			continue
		}
		if route.Dst_len != 0 || route.Type != syscall.RTN_UNICAST || route.Flags&syscall.RTM_F_CLONED != 0 {
			continue
		}
		if route.Flags&(linkDown|syscall.RTNH_F_DEAD) != 0 {
			continue
		}
		attrs, err := syscall.ParseNetlinkRouteAttr(&m)
		if err != nil {
			r.gap("route_attributes")
			continue
		}
		out := 0
		for _, attr := range attrs {
			if attr.Attr.Type == syscall.RTA_OIF && len(attr.Value) == 4 {
				out = int(binary.NativeEndian.Uint32(attr.Value))
			}
		}
		if out == 0 {
			r.gap("unresolved_nexthop")
			continue
		}
		if !running[out] {
			continue
		}
		switch route.Family {
		case syscall.AF_INET:
			v4++
		case syscall.AF_INET6:
			v6++
		}
	}
	r.Metrics["ipv4_defaults"] = v4
	r.Metrics["ipv6_defaults"] = v6
	if len(r.Gaps) == 0 && v4+v6 == 0 {
		if len(running) == 0 {
			r.issue(warning, "network.no_path", "routing", "No running non-loopback link; offline may be intentional", "Inspect carrier state on the intended uplink.")
		} else {
			r.issue(warning, "network.no_path", "routing", "No unicast default route on a running link; not proof of outage", "Inspect local IPv4 and IPv6 rules for intentional policy routing.")
		}
	}
}

// Ask only the local daemon, without the peer inventory. Do not retain node
// names, addresses, identity, login URLs, key material or arbitrary messages.
func (d *doctor) tailscale(r *result) {
	data, reason := d.run(d.ctx, "tailscale", "status", "--json", "--peers=false")
	if reason != "" {
		r.gap("tailscale:" + reason)
		if len(data) == 0 {
			return
		}
	}
	var status struct {
		BackendState string
		Self         *struct {
			Online    *bool
			Expired   bool
			KeyExpiry *time.Time
		}
	}
	if json.Unmarshal(data, &status) != nil {
		r.gap("tailscale_format")
		return
	}
	state := status.BackendState
	var next string
	switch state {
	case "Running":
	case "NeedsLogin":
		next = "Check sign-in status for the intended Tailscale profile."
	case "NeedsMachineAuth":
		next = "Check this node's approval status in the tailnet."
	case "InUseOtherUser":
		next = "Compare the session user with the active Tailscale profile owner."
	case "Stopped":
		next = "Check whether the local Tailscale profile is intentionally disconnected."
	case "Starting", "NoState":
		next = "Inspect tailscaled.service state: os-doctor system"
	default:
		r.gap("tailscale_state")
		return
	}
	r.Metrics["tailscale_state"] = state
	if state != "Running" {
		r.issue(warning, "tailscale.not_running", "Tailscale", "Local backend: "+state, next)
		return
	}
	self := status.Self
	if self == nil {
		r.gap("tailscale_self")
		return
	}
	if self.Online == nil {
		r.gap("tailscale_online")
	} else {
		r.Metrics["tailscale_online"] = *self.Online
		if !*self.Online {
			r.issue(warning, "tailscale.offline", "Tailscale", "Running backend reports this node offline", "Inspect local routes and node key status: os-doctor network")
		}
	}
	expires := self.KeyExpiry
	if self.Expired || expires != nil && !expires.IsZero() && !expires.After(d.now) {
		r.Metrics["tailscale_key_expired"] = true
		r.issue(warning, "tailscale.expired", "Tailscale", "Node key expired", "Verify node key validity in the tailnet before relying on remote access.")
	} else if expires != nil && !expires.IsZero() {
		left := expires.Sub(d.now)
		seconds := int64(left.Seconds())
		r.Metrics["tailscale_key_remaining_seconds"] = seconds
		if left < 14*24*time.Hour {
			r.issue(warning, "tailscale.expiring", "Tailscale", fmt.Sprintf("Node key: %ds remaining (<14d)", seconds), "Compare key lifetime with the next unattended access window.")
		}
	}
}

func (d *doctor) clock(r *result) {
	// Modes=0 only reads kernel status; it cannot adjust time.
	var tx syscall.Timex
	state, err := syscall.Adjtimex(&tx)
	if err != nil {
		r.gap("adjtimex")
		return
	}
	const timeError = 5
	r.Metrics["synchronized"] = state != timeError
	r.Metrics["max_error_us"] = tx.Maxerror
	if state == timeError {
		up, known := uptime()
		checkUnsyncedClock(r, up, known)
	}
}

func checkUnsyncedClock(r *result, up int64, known bool) {
	if known && up < 300 {
		r.Metrics["boot_grace"] = true
		return
	}
	detail := "Kernel clock unsynchronized; uptime unknown"
	if known {
		detail = "Kernel clock unsynchronized after 300s boot grace"
	}
	r.issue(warning, "clock.unsynced", "clock", detail, "Inspect systemd-timesyncd.service before diagnosing TLS or timer failures: os-doctor system")
}
