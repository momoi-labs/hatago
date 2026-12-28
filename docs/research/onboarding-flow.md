# Unified Onboarding Flow (Cross-Origin Setup Wizard)

## Goal

Give a new Operator or a new LAN device **one continuous, 4-step guided flow**
from initial network connection to a signed-in console session, even though the
browser must switch from plain HTTP on the Host's LAN IP (`http://<host-ip>/setup`)
to trusted HTTPS on the canonical console origin (`https://console.<suffix>/console/login.html`)
halfway through.

```
[ 1. DNS ] ──▶ [ 2. Certificate ] ═══(HTTP → HTTPS handoff)═══▶ [ 3. Passkey ] ──▶ [ 4. Ready ]
   └──── Pre-HTTPS (http://<host-ip>/setup) ────┘   └──── Post-HTTPS (https://console.<suffix>) ────┘
```

## Why the Origin Changes Mid-Flow

Browser WebAuthn (`navigator.credentials.create` / `get`) and `__Host-` session
cookies strictly require a **secure HTTPS context on the canonical console
hostname** (`https://console.<suffix>`).

On a brand-new LAN client device, neither `console.<suffix>` DNS resolution nor
the Platform CA trust exists yet. Therefore:

- **Before HTTPS (`http://<host-ip>/setup`)**: only public, unauthenticated
  Host metadata (`/setup/info`: `console_hostname`, `dns_suffix`, `fingerprint`)
  and the public CA certificate (`/setup/ca.pem`) are served. **No keys,
  passkeys, credentials, or cookies are ever entered or issued over HTTP.**
- **After HTTPS (`https://console.<suffix>/console/login.html`)**: once DNS
  resolves and the browser trusts the Platform CA, all credential work
  (Platform/recovery key submission, WebAuthn passkey registration, passkey
  sign-in, `__Host-` session cookie, and optional CLI Person key creation)
  happens exclusively over trusted HTTPS.

## Continuity Across the URL Switch (and Browser Restart)

Installing a CA certificate often requires restarting the browser, which clears
`sessionStorage` and drops ephemeral UI state. Instead of storing wizard state
in the browser, **the origin itself is the state machine**:

1. **On `http://<host-ip>/setup`**: the user sees the 4-step wizard starting at
   **Step 1 (`DNS`)**, advancing to **Step 2 (`Certificate`)**.
2. **Handoff from Step 2 → Step 3**: clicking **Continue over HTTPS →** links
   to `https://<console_hostname>/console/login.html?wizard=device`.
   - If the user restarts their browser and opens `https://<console_hostname>`
     manually (losing `?wizard=device`), reaching the canonical HTTPS origin
     *proves* Steps 1 and 2 succeeded.
3. **On `https://console.<suffix>/console/login.html`**: `/account/status`
   determines the exact entry point:

| Entry condition | Wizard shown | Active step |
| --- | --- | --- |
| `http://<host-ip>/setup` | 4-step wizard (`DNS → Certificate → Passkey → Ready`) | Step 1 (`DNS`) |
| `https://console.<suffix>` + `usable === false` (first-run, with or without `?wizard=device`) | Same 4-step wizard (`✓ DNS`, `✓ Certificate` pre-checked) | Step 3 (`Passkey`) |
| `https://console.<suffix>` + `usable === true` + `?wizard=device` (connecting a second device) | Same 4-step wizard (`✓ DNS`, `✓ Certificate`, `Sign in`, `Ready`) | Step 3 (`Sign in`) |
| `https://console.<suffix>` + `usable === true` (everyday login, no wizard param) | No stepper — single focused **Log in with a passkey** card | Login only |
| Non-canonical HTTPS origin (`canonical === false`) | Redirect card to `console_url` (preserving `?wizard=device` if set) | Redirect |

## Step-by-Step Breakdown

### Pre-HTTPS (`http://<host-ip>/setup`)

#### Step 1 — DNS
- **Goal**: route `*.<dns_suffix>` queries on this device to `<host-ip>`.
- **UI**: selectable OS tiles (`macOS`, `Linux with systemd-resolved`) + copyable
  command block (with HTTP selection-copy fallback).
- **Action**: `Continue →` advances to Step 2.

#### Step 2 — Certificate
- **Goal**: verify the Platform CA fingerprint out of band (via Host terminal /
  SSH) and trust the CA on this device — **without assuming `self-host` is
  already installed on the external client machine**.
- **Backend metadata (`/setup/info`)**: extend the existing JSON payload
  (`dns_suffix`, `console_hostname`, `fingerprint`) with:
  - `version`: the Host's exact `self-host` version (e.g. `v0.12.3`), so client
    install instructions pin the matching release.
  - `host_os`, `host_arch` (and optional `binary_sha256` if `/setup/binary` is
    enabled), so the UI knows whether the Host's own binary matches the
    client's OS/architecture.
- **UI & layout invariants**:
  - **Context header & segmented progress bar**: brand row reads
    `Setting up self-host` with the current host/origin on the right; step
    title sits on the left, monospace `Step N of 4` counter on the right, and
    a 4-segment rounded progress bar sits directly underneath (filled in
    primary for completed and current steps, muted for upcoming steps).
  - **Footer navigation**: no duplicate step counter in the footer; show
    `← Back` on every step from Step 2 onwards (`step >= 2`) and the primary
    CTA on the right.
  - **Minimal copy**: keep step headings and labels direct; omit filler
    descriptions.
  - **Complete, copyable values**: never truncate the SHA-256 fingerprint or
    any shell command with an ellipsis; render each inside a fixed-height
    single-line scrollable monospace field with a trailing copy-icon button.
  - **Zero layout shift**: toggling `Use self-host CLI` On/Off or switching
    `GitHub` / `Host (LAN)` must keep the card height completely fixed
    (`0.0px` shift). Sub-step 1 stays in place and becomes disabled (`inert`)
    rather than collapsing/unmounting when the toggle is off.
  - **Leading toggle (`Use self-host CLI`)**: a `SettingsRow` + `Switch`
    controlling whether the device uses the `self-host` CLI.
  - **CA SHA-256 row**: full SHA-256 fingerprint in a copyable field + Host
    version badge (`Host v<version>`).
  - **Sub-step 1 — Install CLI (collapsible, optional, collapsed by default)**:
    - Starts collapsed; disabled (`inert`) when `Use self-host CLI` is off.
    - Segmented toggle between:
      - `GitHub (v<version>)`: `install.sh | SELF_HOST_BINARY_ONLY=1 bash -s -- v<version>`
      - `Host (LAN)`: `GET /setup/binary` + explicit `shasum -a 256` check.
  - **Sub-step 2 — Import certificate**:
    - CLI On: `self-host trust-ca --from <console_hostname> --fingerprint <full-fingerprint>`.
    - CLI Off: inline `macOS | Linux` segmented toggle in the sub-step header
      (defaulting to the OS picked in Step 1) switching the native OS command
      (`/setup/ca.pem`, `openssl x509` SHA-256 check, and
      `security add-trusted-cert` or `update-ca-certificates`) with `0.0px`
      vertical shift.
- **Handoff**: `Continue over HTTPS →` navigates to
  `https://<console_hostname>/console/login.html?wizard=device`, with a clear
  note that restarting the browser after CA installation and opening
  `https://<console_hostname>` resumes automatically at Step 3.

### Post-HTTPS (`https://console.<suffix>/console/login.html`)

#### Step 3 — Passkey (or Sign in on a second device)
- **First-run (`usable === false`)**:
  - Combines passkey registration and first verification into **one step** (no
    artificial split between "Create passkey" and "Verify login"):
    1. Paste the one-time **Platform key** (or recovery setup key) + **Passkey
       name** inside grouped Aresta rows, with a collapsible *"How to get the
       Platform key?"* disclosure showing copyable
       `self-host init --show-key` and `self-host account recover`.
    2. `Create passkey` calls `setUpPasskey(key, name)` (Bearer header only;
       never persisted in storage).
    3. Immediately upon registration, the same card transitions inline to a
       green confirmation state (**Sign in with passkey**) to complete `logIn()`,
       issue the `__Host-` session cookie, and retire the one-time Platform key.
- **Second device (`usable === true` + `?wizard=device`)**:
  - Shows a green confirmation that HTTPS is trusted and offers a single
    **Log in with passkey** button, then advances to Step 4 (`Ready`) or
    directly into `/console/`.

#### Step 4 — Ready
- **Goal**: confirm setup is complete and handle optional CLI key setup cleanly
  without forcing an extra mandatory screen.
- **UI**:
  - Green confirmation banner (*"Passkey verified and the one-time Platform key
    has been retired."*).
  - Optional **CLI key** row: clicking **Create CLI key** runs `createKey`
    (with passkey step-up), reveals the key once with a 1-click **Copy key**
    button, and shows a copyable `self-host account use-key` command.
  - Primary CTA: **Open console →** (`/console/`).

## Key Lifecycle Summary

| Key | Issued by | Where used | Lifetime |
| --- | --- | --- | --- |
| **Platform key** | `self-host init` (`self-host init --show-key`) | Step 3 (`Passkey`) as `Authorization: Bearer` to `/account/setup/*`; never sent over HTTP or stored by the console | One-time; retired automatically on first successful passkey login |
| **Setup / recovery key** | `self-host account recover` on Host | Recovery flow (*Use a setup key* → Step 3) when all passkeys are lost | One-time; registers a replacement passkey |
| **Passkey (WebAuthn)** | Browser / password manager on Step 3 | Everyday console sign-in + step-up confirmation for powerful API keys / adding passkeys | Persistent; manage multiple in Settings → Passkeys |
| **CLI Person key** | Optional on Step 4 (`Ready`) or later in Settings → API keys | Host or remote terminal (`self-host account use-key`) after Platform key retirement | Persistent (or expiring); revocable in Settings → API keys |

## Open Decisions to Align Before Implementation

1. **Two WebAuthn prompts vs one during first-run Step 3**:
   - Today `setUpPasskey` (`POST /account/setup/finish`) registers the passkey
     without issuing a session cookie, so `logIn()` (`POST /account/login/finish`)
     triggers a second WebAuthn prompt to verify the passkey and retire the
     Platform key.
   - **Option 1 (frontend-only, zero backend changes)**: keep both prompts
     inside Step 3 with an inline transition (*"Passkey registered — touch once
     more to sign in and retire the Platform key"*). Proves the passkey works
     before retiring the Platform key.
   - **Option 2 (backend change)**: issue the session cookie during
     `/account/setup/finish` (only 1 prompt), though retiring the Platform key
     without a round-trip login check carries slightly higher lockout risk.
2. **CLI key on Step 4 (`Ready`)**:
   - Keep it as an optional inline action inside Step 4 (so users who only use
     the web console just click **Open console →** immediately), or also allow
     naming the CLI key / choosing expiry?
3. **Second-device finish (`?wizard=device` when account already exists)**:
   - After signing in on Step 3, enter `/console/` immediately (faster) or show
     Step 4 (`Ready`) briefly with **Open console →**?
4. **Platform key ergonomic helper**:
   - Should `self-host init` keep printing `http://<host-ip>/setup` and the
     Platform key separately (recommended — never put secrets in URLs), and
     keep the copyable `self-host init --show-key` reminder inside Step 3's
     disclosure?
