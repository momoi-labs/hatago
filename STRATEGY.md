# hatago Product Strategy

## Posture

hatago is a single self-contained Rust binary for a developer Operator who runs
applications, databases, DNS, and HTTPS on one LAN Host or VPS - keeping full
developer control, visible commands, and secure defaults without cluster suites.

## Trade-offs

1. **Single self-contained binary over multi-service cluster suites.** Platform
   state stays in one embedded SQLite file alongside built-in DNS, HTTPS proxy,
   and private CA; therefore we never require an external database, message
   broker, or multi-node orchestrator to bootstrap a Host, verified on fresh
   `init` + `serve` and the Onboarding Wizard (`J1`).
2. **Transparent glass-box execution over black-box magic.** The Operator always
   sees what the Platform ran and why a workload failed; therefore critical
   operations (deploy, backup, restore) surface the exact commands executed
   (with an option to show all commands) and crash views show root causes and
   runtime logs without hiding container or native failures, visible on
   Application Detail, Database Backups, and the Events Drawer (`J2`, `J4`).
3. **Secure defaults with visible diffs over unguarded knobs.** Every Host and
   workload starts locked down (passkey console, loopback API, scoped agent
   keys, local TLS or ACME); therefore we never ship password auth or default
   host-wide agent permissions, and Settings always highlights changed values
   via the Changed filter (`Settings` modal, `J5`).
4. **Identical LAN and VPS workflows over separate product modes.** Running at
   home (`*.home.lan`, local CA) and on a public VPS (ACME, `--tailnet-console`)
   use the same screens, CLI verbs, and mental model; therefore we never split
   console flows by environment or assume LAN-only reachability, visible on
   Overview, Routes, and Settings (`J1`, `J3`).
5. **Warm calm craft over clinical SaaS glare.** Surfaces follow Kiso `snes` +
   `noren` (warm linen and cedar by day, warm charcoal and steel-indigo by
   night) while letting the Operator pick viewport density; therefore light mode
   never uses blinding `#ffffff` backgrounds or pale-blue chrome tints, and
   Settings provides a persisted console width control (`Auto`, `50%`, `75%`,
   `100%`) across all console screens.

## Anti-vision

- **Cluster or Kubernetes orchestrator:** never add multi-node scheduling,
  consensus, or distributed state (no "Add node to cluster" flow).
- **Hidden 1-click magic buttons:** never install apps through opaque scripts
  the Operator cannot inspect or edit before deploy (no CasaOS-style black-box
  App Store).
- **Silent runtime failures:** never show a generic "Failed" badge without
  surfacing the failing step, command, or container/native log tail.
- **Clinical SaaS chrome and telemetry walls:** never flood Overview with
  Grafana-style real-time chart walls or pure `#ffffff` glare.

### Binding "what if" decisions

- **Multiple Hosts:** `only-if` independent API-only Hosts are connected from a
  future desktop client over LAN or Tailscale, with zero cluster state or
  cross-Host scheduling.
- **Multiple Operator accounts:** `yes`, allowed when needed, without adding
  multi-tenant enterprise RBAC screens.
- **App catalog / templates:** `only-if` expressed as inspectable YAML
  templates (`hatago apply <url>` or editable recipe forms), never opaque
  one-click installers.
- **Public VPS deployment:** `yes`, first-class alongside LAN, sharing the same
  console and CLI workflows.
- **Command visibility on operations:** `yes`, always shown for critical
  operations (deploy, backup, restore) with an optional setting to expose every
  command executed.

## Profiles

| Profile | Primary job | Context / device | UI rules | Critical journeys |
| --- | --- | --- | --- | --- |
| Operator (Desktop) | Deploy, configure, and debug apps, databases, DNS, routes, and backups | LAN workstation or remote laptop over Tailscale (`1280px+`) | Full console, editable configs/Compose/recipes, visible commands and root-cause logs, persisted console width control (`Auto`/`50%`/`75%`/`100%`) | J1, J2, J4, J5 |
| Operator (Mobile triage) | Check health, read logs, and stop/start/restart workloads away from home | Phone over Tailscale (`390px`) | Bottom nav, compact triage Overview, one-tap lifecycle actions and log view, no horizontal table overflow | J3 |
| AI Agent (MCP) | Deploy and maintain apps or settings via scoped `/mcp` tools | Headless client over Tailscale HTTPS | No web UI; every mutation records an auditable Event with actor, scope, and outcome visible to the Operator | J5 |
| Consumer | Use published LAN apps and trust local DNS/CA once | Household or team device on LAN | Never enters the authenticated console; only reaches published `https://<app>.<suffix>` and optional unauthenticated `/setup` | J1 |

## Critical journeys

1. **J1 (Bootstrap and first reach):** Operator (Desktop) initializes one Host
   (`init`, `serve`, passkey wizard) and deploys a published Application;
   pass: the app answers over HTTPS on its Hostname and a Consumer device can
   complete `/setup` (or manual DNS/CA trust) and load it.
2. **J2 (Deploy and diagnose a failure):** Operator (Desktop) deploys a
   container or native Application that fails due to bad config or missing
   dependency; pass: Needs attention and Application Detail surface the root
   cause, failing command/step, and readable runtime logs without shell SSH.
3. **J3 (Remote triage over Tailscale):** Operator (Mobile, `390px`) opens the
   console over Tailscale, locates an unhealthy app from Overview, inspects its
   logs, and restarts or stops it; pass: completes with zero horizontal scroll
   and live status updates within one refresh.
4. **J4 (Transparent backup and restore):** Operator (Desktop) triggers a
   managed PostgreSQL backup or restores into a new server; pass: the task
   progress and Events Drawer show the exact operation commands and verify
   completion.
5. **J5 (Scoped agent automation with safe defaults):** Operator (Desktop)
   creates a scoped Agent key in Settings (passkey-confirmed for `host` scope)
   and reviews an MCP deployment in Events; pass: changed settings appear under
   the Changed filter and every agent action is traceable in Events.
