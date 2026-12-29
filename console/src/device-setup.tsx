import { useEffect, useState } from "react";
import { Alert, AlertDescription, Button, SettingsSwitchLabel, Spinner, Switch } from "@momoi-labs/kiso-react";

import { Icon } from "./components/Icon.js";
import { CopyField, WizardCard } from "./components/OnboardingWizard.js";
import {
  dnsCommand,
  installLocalCommand,
  installReleaseCommand,
  trustCliCommand,
  trustNativeCommand,
  type SetupPlatform,
} from "./lib/setupCommands.js";
import "./console.css";

type SetupInfo = {
  console_hostname: string;
  console_url?: string;
  dns_suffix: string;
  fingerprint: string;
  version?: string;
  host_os?: string;
  host_arch?: string;
  binary_sha256?: string | null;
};

type InstallSource = "release" | "local";

function detectPlatform(): SetupPlatform {
  if (typeof navigator === "undefined") return "macos";
  const hint = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`.toLowerCase();
  return hint.includes("linux") && !hint.includes("mac") ? "linux" : "macos";
}

const VERSION_RE = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[0-9a-f]{64}$/i;
const FINGERPRINT_RE = /^([0-9a-f]{2}:){31}[0-9a-f]{2}$/i;
const ARCH_RE = /^[0-9a-z_]+$/i;
const DNS_SUFFIX_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i;

function validDnsSuffix(suffix?: string | null): string | null {
  return suffix && DNS_SUFFIX_RE.test(suffix) && !suffix.includes("..") ? suffix : null;
}

function validVersionTag(version?: string): string {
  if (!version || !VERSION_RE.test(version)) return "latest";
  return `v${version.replace(/^v/, "")}`;
}

function validSha256(digest?: string | null): string | null {
  return digest && SHA256_RE.test(digest) ? digest.toLowerCase() : null;
}

function validFingerprint(fp?: string | null): string | null {
  return fp && FINGERPRINT_RE.test(fp) ? fp.toUpperCase() : null;
}

function normalizedArch(arch?: string | null): string | null {
  if (!arch || !ARCH_RE.test(arch)) return null;
  const lower = arch.toLowerCase();
  if (lower === "aarch64") return "arm64";
  if (lower === "amd64") return "x86_64";
  return lower;
}

export function DeviceSetup() {
  const [info, setInfo] = useState<SetupInfo | null>(null);
  const [error, setError] = useState(false);
  const [step, setStep] = useState<1 | 2>(1);
  const [platform, setPlatform] = useState<SetupPlatform>(detectPlatform);
  const [useCli, setUseCli] = useState(true);
  const [installOpen, setInstallOpen] = useState(false);
  const [installSource, setInstallSource] = useState<InstallSource>("release");
  const ip = window.location.hostname.replace(/^\[|\]$/g, "");
  const originHost = window.location.host;

  useEffect(() => {
    document.title = "Setting up hatago";
    void fetch("/setup/info", { cache: "no-store", credentials: "omit" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Setup unavailable");
        setInfo(await response.json() as SetupInfo);
      })
      .catch(() => setError(true));
  }, []);

  const versionTag = validVersionTag(info?.version);
  const binarySha256 = validSha256(info?.binary_sha256);
  const fingerprint = validFingerprint(info?.fingerprint);
  const dnsSuffix = validDnsSuffix(info?.dns_suffix);
  const hostArch = normalizedArch(info?.host_arch);
  const hostOsMatches = info?.host_os === platform;
  const canInstallLocal = Boolean(hostOsMatches && hostArch && binarySha256);
  const activeInstallSource: InstallSource = canInstallLocal ? installSource : "release";

  useEffect(() => {
    if (!canInstallLocal && installSource === "local") setInstallSource("release");
  }, [canInstallLocal, installSource]);

  const dnsCmd = info && dnsSuffix ? dnsCommand(platform, ip, dnsSuffix) : "";
  const installReleaseCmd = installReleaseCommand(versionTag);
  const installLocalCmd = binarySha256 && hostArch
    ? installLocalCommand(platform, `http://${originHost}/setup/binary`, binarySha256, hostArch)
    : "";

  const consoleOrigin = (() => {
    if (!info) return null;
    const raw = info.console_url ?? `https://${info.console_hostname}`;
    try {
      const parsed = new URL(raw);
      return parsed.protocol === "https:" ? parsed.origin : `https://${info.console_hostname}`;
    } catch {
      return `https://${info.console_hostname}`;
    }
  })();
  const trustFrom = consoleOrigin
    ? new URL(consoleOrigin).port
      ? new URL(consoleOrigin).host
      : info!.console_hostname
    : "";

  const trustCliCmd = info && fingerprint ? trustCliCommand(trustFrom, fingerprint) : "";
  const trustNativeCmd = fingerprint
    ? trustNativeCommand(platform, `http://${originHost}/setup/ca.pem`, fingerprint)
    : "";

  const httpsUrl = consoleOrigin ? `${consoleOrigin}/console/login.html?wizard=device` : "#";
  const hostTargetLabel = info?.host_os && info?.host_arch ? `${info.host_os}/${info.host_arch}` : "Host";

  if (error || (info && (!fingerprint || !dnsSuffix))) {
    return (
      <WizardCard title="Setup unavailable" origin={ip} step={1} compact>
        <Alert variant="error">
          <Icon name="alert" size="md" />
          <AlertDescription>Check that the Host has been initialized, then reload this page.</AlertDescription>
        </Alert>
      </WizardCard>
    );
  }

  if (!info || !fingerprint || !dnsSuffix) {
    return (
      <WizardCard title="Configure DNS" origin={ip} step={1}>
        <div className="wizard-loading">
          <Spinner size="md" label="Loading setup" />
        </div>
      </WizardCard>
    );
  }

  return (
    <WizardCard
      title={step === 1 ? "Configure DNS" : "Trust certificate"}
      origin={ip}
      step={step}
      footerLeft={
        step === 2 ? (
          <Button size="sm" variant="ghost" onClick={() => setStep(1)}>
            ← Back
          </Button>
        ) : undefined
      }
      footerRight={
        step === 1 ? (
          <Button size="sm" variant="primary" onClick={() => setStep(2)}>
            Continue →
          </Button>
        ) : (
          <Button size="sm" variant="primary" asChild>
            <a href={httpsUrl}>Continue over HTTPS →</a>
          </Button>
        )
      }
    >
      {step === 1 ? (
        <>
          <div className="wizard-tile-grid" role="group" aria-label="Operating system">
            <button
              type="button"
              className="wizard-choice-tile"
              aria-pressed={platform === "macos"}
              onClick={() => setPlatform("macos")}
            >
              <span>macOS</span>
              {platform === "macos" ? <span className="wizard-choice-check" aria-hidden="true"><Icon name="check" size="sm" /></span> : null}
            </button>
            <button
              type="button"
              className="wizard-choice-tile"
              aria-pressed={platform === "linux"}
              onClick={() => setPlatform("linux")}
            >
              <span>Linux (systemd 258+)</span>
              {platform === "linux" ? <span className="wizard-choice-check" aria-hidden="true"><Icon name="check" size="sm" /></span> : null}
            </button>
          </div>
          <CopyField text={dnsCmd} label="Copy DNS command" />
        </>
      ) : (
        <>
          <div className="wizard-group">
            <div className="wizard-row">
              <span className="wizard-row-label">Use hatago CLI</span>
              <div className="wizard-switch-cell">
                <SettingsSwitchLabel checked={useCli} onLabel="On" offLabel="Off" />
                <Switch
                  id="setup-use-cli"
                  aria-label="Use hatago CLI"
                  checked={useCli}
                  onCheckedChange={(checked) => {
                    const next = checked === true;
                    setUseCli(next);
                    if (!next) setInstallOpen(false);
                  }}
                />
              </div>
            </div>
            <div className="wizard-row wizard-row-stack">
              <div className="wizard-row-top">
                <span className="wizard-row-label">CA SHA-256</span>
                {info.version ? <span className="muted mono t-metadata">Host {versionTag}</span> : null}
              </div>
              <CopyField text={fingerprint} label="Copy CA SHA-256 fingerprint" />
              <span className="muted t-metadata">
                Confirm against the Host terminal before trusting (HTTP cannot prove identity).
              </span>
            </div>
          </div>

          <div className={`wizard-substep${useCli ? "" : " is-disabled"}`} aria-disabled={!useCli}>
            <button
              type="button"
              className="wizard-substep-head"
              aria-expanded={installOpen}
              disabled={!useCli}
              onClick={() => setInstallOpen((open) => !open)}
            >
              <span className="wizard-substep-left">
                <span className="wizard-substep-num">1</span>
                <span className="wizard-row-label">Install CLI</span>
                <span className="wizard-tag">Optional</span>
              </span>
              <Icon name={installOpen ? "chevron-down" : "chevron-right"} size="sm" className="muted" />
            </button>
            {installOpen && useCli ? (
              <div className="wizard-substep-body">
                <div className="wizard-segmented" role="group" aria-label="CLI source">
                  <button
                    type="button"
                    className="wizard-seg-opt"
                    aria-pressed={activeInstallSource === "release"}
                    onClick={() => setInstallSource("release")}
                  >
                    GitHub ({versionTag})
                  </button>
                  <button
                    type="button"
                    className="wizard-seg-opt"
                    aria-pressed={activeInstallSource === "local"}
                    disabled={!canInstallLocal}
                    title={canInstallLocal ? `Download ${hostTargetLabel} binary from this Host` : `Host binary is ${hostTargetLabel}`}
                    onClick={() => setInstallSource("local")}
                  >
                    Host ({hostTargetLabel})
                  </button>
                </div>
                <CopyField
                  text={activeInstallSource === "release" ? installReleaseCmd : installLocalCmd}
                  label="Copy CLI install command"
                />
                {activeInstallSource === "local" ? (
                  <span className="muted t-metadata">
                    Requires matching {hostTargetLabel} client. Verify the SHA-256 on the Host before running.
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="wizard-substep">
            <div className="wizard-substep-static">
              <div className="wizard-row-top">
                <span className="wizard-substep-left">
                  <span className="wizard-substep-num">2</span>
                  <span className="wizard-row-label">Import certificate</span>
                </span>
                {useCli ? (
                  <span className="wizard-tag">CLI</span>
                ) : (
                  <div className="wizard-segmented" role="group" aria-label="Operating system">
                    <button
                      type="button"
                      className="wizard-seg-opt"
                      aria-pressed={platform === "macos"}
                      onClick={() => setPlatform("macos")}
                    >
                      macOS
                    </button>
                    <button
                      type="button"
                      className="wizard-seg-opt"
                      aria-pressed={platform === "linux"}
                      onClick={() => setPlatform("linux")}
                    >
                      Linux
                    </button>
                  </div>
                )}
              </div>
              <CopyField
                text={useCli ? trustCliCmd : trustNativeCmd}
                label="Copy certificate import command"
              />
              <span className="muted t-metadata">Restart your browser after trusting the certificate.</span>
            </div>
          </div>
        </>
      )}
    </WizardCard>
  );
}
