import { StrictMode, useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  Alert,
  AlertDescription,
  Button,
  Input,
  PasswordInput,
  Spinner,
} from "@momoi-labs/kiso-react";

import { Icon } from "./components/Icon.js";
import { CopyField, WizardCard } from "./components/OnboardingWizard.js";
import { accountStatus, ceremonyMessage, createKey, logIn, setUpPasskey, type AccountStatus } from "./lib/passkey.js";
import "./console.css";

type Screen =
  | "loading"
  | "unreachable"
  | "elsewhere"
  | "login"
  | "setup-create"
  | "setup-confirm"
  | "device-signin"
  | "ready";

function Failure({ message }: { message: string | null }) {
  return message ? (
    <Alert variant="error">
      <Icon name="alert" size="md" />
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  ) : null;
}

function Login() {
  const fromDeviceWizard = new URLSearchParams(window.location.search).get("wizard") === "device";
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const [screen, setScreen] = useState<Screen>("loading");
  const [recoveryMode, setRecoveryMode] = useState(false);

  const [setupKey, setSetupKey] = useState("");
  const [passkeyName, setPasskeyName] = useState("");
  const [keyError, setKeyError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retiredRootKey, setRetiredRootKey] = useState(false);
  const [cliKey, setCliKey] = useState<string | null>(null);

  const keyInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void (async () => {
      try {
        const who = await fetch("/whoami");
        if (who.ok) return window.location.replace("/console/");
        const current = await accountStatus();
        setStatus(current);
        if (!current.canonical) setScreen("elsewhere");
        else if (!current.usable) setScreen("setup-create");
        else if (fromDeviceWizard) setScreen("device-signin");
        else setScreen("login");
      } catch {
        setScreen("unreachable");
      }
    })();
  }, [fromDeviceWizard]);

  async function handleCreatePasskey(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setError(null);
    setKeyError(null);
    if (!setupKey.trim()) {
      setKeyError("Paste the Platform key or setup key.");
      keyInput.current?.focus();
      return;
    }
    setPending(true);
    try {
      await setUpPasskey(setupKey.trim(), passkeyName.trim() || "Passkey");
      setSetupKey("");
      setScreen("setup-confirm");
    } catch (cause) {
      setError(ceremonyMessage(cause));
    } finally {
      setPending(false);
    }
  }

  async function handleSignIn(showReadyOnDone: boolean) {
    if (pending) return;
    setError(null);
    setPending(true);
    try {
      const result = await logIn();
      setRetiredRootKey(result.retired_root_key);
      if (result.retired_root_key || showReadyOnDone) setScreen("ready");
      else window.location.replace("/console/");
    } catch (cause) {
      setError(ceremonyMessage(cause));
    } finally {
      setPending(false);
    }
  }

  async function handleCreateCliKey() {
    if (pending) return;
    setError(null);
    setPending(true);
    try {
      const label = `CLI ${new Date().toISOString().slice(0, 10)}`;
      const created = (await createKey({ label, kind: "human", expires_in_days: "never" }, true)) as { key: string };
      setCliKey(created.key);
    } catch (cause) {
      setError(ceremonyMessage(cause));
    } finally {
      setPending(false);
    }
  }

  const origin = window.location.host;

  if (screen === "loading") {
    return (
      <WizardCard title="Opening console" origin={origin} compact>
        <div className="wizard-loading">
          <Spinner size="md" label="Loading" />
        </div>
      </WizardCard>
    );
  }

  if (screen === "unreachable") {
    return (
      <WizardCard title="Host unreachable" origin={origin} compact>
        <Failure message="Could not reach the Host. Check your connection and reload the page." />
      </WizardCard>
    );
  }

  if (screen === "elsewhere") {
    const targetUrl = status?.console_url
      ? fromDeviceWizard
        ? new URL("/console/login.html?wizard=device", status.console_url).toString()
        : status.console_url
      : "/";
    return (
      <WizardCard
        title="Open at console address"
        origin={origin}
        compact
        footerRight={
          <Button asChild size="sm" variant="primary">
            <a href={targetUrl}>Open {status?.console_url} →</a>
          </Button>
        }
      >
        <p className="muted t-label">Passkeys work only at the console's canonical HTTPS address.</p>
      </WizardCard>
    );
  }

  if (screen === "login") {
    return (
      <WizardCard title="Log in to the console" origin={origin} compact>
        <div className="stack" aria-busy={pending}>
          <Failure message={error} />
          <Button variant="primary" size="lg" className="btn-block" autoFocus disabled={pending} onClick={() => void handleSignIn(false)}>
            {pending ? <Spinner size="sm" aria-hidden="true" /> : <Icon name="key" />}
            {pending ? "Waiting for your passkey…" : "Log in with a passkey"}
          </Button>
          <Button
            variant="ghost"
            className="btn-block"
            disabled={pending}
            onClick={() => {
              setError(null);
              setRecoveryMode(true);
              setScreen("setup-create");
            }}
          >
            Use a setup key
          </Button>
          <p className="auth-announcement" role="status">{pending ? "Waiting for your passkey." : ""}</p>
        </div>
      </WizardCard>
    );
  }

  if (screen === "setup-create") {
    const showBack = recoveryMode || fromDeviceWizard;
    const keyLabel = recoveryMode ? "Setup key" : "Platform key";
    return (
      <WizardCard
        title={recoveryMode ? "Recover access" : "Create passkey"}
        origin={origin}
        step={recoveryMode ? undefined : 3}
        compact={recoveryMode}
        footerLeft={
          showBack ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => {
                setError(null);
                setKeyError(null);
                setSetupKey("");
                if (recoveryMode) {
                  setRecoveryMode(false);
                  setScreen(fromDeviceWizard ? "device-signin" : "login");
                } else {
                  window.history.back();
                }
              }}
            >
              ← Back
            </Button>
          ) : undefined
        }
        footerRight={
          <Button type="submit" form="setup-passkey-form" size="sm" variant="primary" disabled={pending}>
            {pending ? <Spinner size="sm" aria-hidden="true" /> : null}
            {pending ? "Waiting for passkey…" : "Create passkey"}
          </Button>
        }
      >
        <form id="setup-passkey-form" className="wizard-form" onSubmit={handleCreatePasskey} noValidate aria-busy={pending}>
          <div className="wizard-group">
            <div className="wizard-row wizard-row-input">
              <label htmlFor="key" className="wizard-row-label">{keyLabel}</label>
              <div className="wizard-input-wrap">
                <PasswordInput
                  ref={keyInput}
                  id="key"
                  name="setup_key"
                  placeholder="Paste key"
                  required
                  autoFocus
                  readOnly={pending}
                  value={setupKey}
                  aria-invalid={keyError ? true : undefined}
                  labels={{ showName: "Show key", hideName: "Hide key", shown: "The key is visible", hidden: "The key is hidden" }}
                  onChange={(event) => { setSetupKey(event.target.value); setKeyError(null); }}
                />
                {keyError ? <span className="settings-row-error t-metadata" role="alert">{keyError}</span> : null}
              </div>
            </div>
            <div className="wizard-row wizard-row-input">
              <label htmlFor="passkey-name" className="wizard-row-label">Passkey name</label>
              <Input
                id="passkey-name"
                placeholder="iCloud Keychain"
                value={passkeyName}
                readOnly={pending}
                onChange={(event) => setPasskeyName(event.target.value)}
              />
            </div>
          </div>

          <Failure message={error} />

          <details className="wizard-disclosure">
            <summary>{recoveryMode ? "How to get a setup key?" : "How to get the Platform key?"}</summary>
            <div className="wizard-disclosure-body">
              {recoveryMode ? (
                <CopyField text="self-host account recover" label="Copy account recover command" />
              ) : (
                <>
                  <CopyField text="self-host init --show-key" label="Copy show-key command" />
                  <CopyField text="self-host account recover" label="Copy account recover command" />
                </>
              )}
            </div>
          </details>
          <p className="auth-announcement" role="status">{pending ? "Waiting for your passkey." : ""}</p>
        </form>
      </WizardCard>
    );
  }

  if (screen === "setup-confirm") {
    return (
      <WizardCard
        title="Confirm passkey"
        origin={origin}
        step={recoveryMode ? undefined : 3}
        compact={recoveryMode}
        footerRight={
          <Button size="sm" variant="primary" autoFocus disabled={pending} onClick={() => void handleSignIn(!recoveryMode)}>
            {pending ? <Spinner size="sm" aria-hidden="true" /> : null}
            {pending ? "Waiting for passkey…" : "Sign in with passkey"}
          </Button>
        }
      >
        <div className="wizard-banner-ok">
          <Icon name="check" size="sm" />
          <span><strong>{passkeyName.trim() || "Passkey"}</strong> registered</span>
        </div>
        <Failure message={error} />
        <p className="auth-announcement" role="status">{pending ? "Waiting for your passkey." : ""}</p>
      </WizardCard>
    );
  }

  if (screen === "device-signin") {
    return (
      <WizardCard
        title="Sign in"
        origin={origin}
        step={3}
        footerLeft={
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => window.history.back()}>
            ← Back
          </Button>
        }
        footerRight={
          <Button size="sm" variant="primary" autoFocus disabled={pending} onClick={() => void handleSignIn(true)}>
            {pending ? <Spinner size="sm" aria-hidden="true" /> : null}
            {pending ? "Waiting for passkey…" : "Sign in with passkey"}
          </Button>
        }
      >
        <div className="wizard-banner-ok">
          <Icon name="check" size="sm" />
          <span>HTTPS verified on <code className="mono">{origin}</code></span>
        </div>
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => {
            setError(null);
            setRecoveryMode(true);
            setScreen("setup-create");
          }}
        >
          Use a setup key
        </Button>
        <Failure message={error} />
        <p className="auth-announcement" role="status">{pending ? "Waiting for your passkey." : ""}</p>
      </WizardCard>
    );
  }

  return (
    <WizardCard
      title="Ready"
      origin={origin}
      step={4}
      footerRight={
        <Button size="sm" variant="primary" disabled={pending} onClick={() => window.location.replace("/console/")}>
          Open console →
        </Button>
      }
    >
      <div className="wizard-banner-ok">
        <Icon name="check" size="sm" />
        <span>{retiredRootKey ? "Passkey active · Platform key retired" : "Signed in"}</span>
      </div>

      {retiredRootKey ? (
        <div className="wizard-group">
          <div className={`wizard-row${cliKey ? " wizard-row-stack" : ""}`}>
            <div className="wizard-row-top">
              <span className="wizard-row-label">CLI key</span>
              {cliKey ? (
                <span className="wizard-tag">Shown once</span>
              ) : (
                <Button size="sm" disabled={pending} onClick={() => void handleCreateCliKey()}>
                  {pending ? <Spinner size="sm" aria-hidden="true" /> : null}
                  {pending ? "Waiting…" : "Create key"}
                </Button>
              )}
            </div>
            {cliKey ? (
              <>
                <CopyField text={cliKey} label="Copy CLI key" />
                <CopyField text="self-host account use-key" label="Copy use-key command" />
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      <Failure message={error} />
    </WizardCard>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><Login /></StrictMode>);
