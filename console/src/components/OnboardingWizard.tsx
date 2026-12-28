import { useEffect, useRef, useState, type ReactNode } from "react";
import { Card, ThemeSelector } from "@momoi-labs/kiso-react";

import { useTheme } from "../lib/theme.js";
import { Icon } from "./Icon.js";
import { BrandSymbol, Lockup } from "./Logo.js";

export function CopyField({ text, label = "Copy", disabled = false }: { text: string; label?: string; disabled?: boolean }) {
  const code = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    setStatus("idle");
    return () => window.clearTimeout(timer.current);
  }, [text]);

  function announce(next: "copied" | "failed") {
    setStatus(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setStatus("idle"), next === "copied" ? 1500 : 3500);
  }

  function fallbackCopy() {
    if (!code.current) {
      announce("failed");
      return;
    }
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(code.current);
    selection?.removeAllRanges();
    selection?.addRange(range);
    try {
      if (document.execCommand("copy")) {
        announce("copied");
        return;
      }
    } catch {
      // Keep text selected for manual copy over plain HTTP.
    }
    announce("failed");
  }

  async function copy() {
    if (disabled) return;
    if (window.isSecureContext && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(text);
        announce("copied");
        return;
      } catch {
        // Fall through to selection copy on plain HTTP or restricted clipboards.
      }
    }
    fallbackCopy();
  }

  const copied = status === "copied";
  const failed = status === "failed";
  const buttonLabel = copied ? "Copied" : failed ? "Selected — press Ctrl/Cmd+C" : label;
  const fieldLabel = label.replace(/^Copy\s+/i, "") || "Command";

  return (
    <div className="wizard-copy-field">
      <div
        ref={code}
        className="wizard-copy-text mono"
        role="textbox"
        aria-readonly="true"
        tabIndex={disabled ? -1 : 0}
        aria-label={fieldLabel}
        title={text}
      >
        {text}
      </div>
      <button
        type="button"
        className={`wizard-copy-btn${copied ? " is-copied" : ""}`}
        disabled={disabled}
        aria-label={buttonLabel}
        title={buttonLabel}
        onClick={() => void copy()}
      >
        <Icon name={copied ? "check" : "copy"} size="sm" />
      </button>
      <span className="offscreen" role="status">
        {copied ? "Copied to clipboard." : failed ? "Automatic copy blocked. Command is selected; press Ctrl+C or Cmd+C." : ""}
      </span>
    </div>
  );
}

export function WizardCard({
  title,
  origin,
  step,
  total = 4,
  compact = false,
  footerLeft,
  footerRight,
  children,
}: {
  title: string;
  origin: string;
  step?: number;
  total?: number;
  compact?: boolean;
  footerLeft?: ReactNode;
  footerRight?: ReactNode;
  children: ReactNode;
}) {
  const [theme, setTheme] = useTheme();
  const isWizard = step !== undefined;

  return (
    <main className="wizard-shell">
      <div className={`wizard-frame${compact ? " wizard-frame-compact" : ""}`}>
        <Card className="wizard-card">
          <div className="wizard-head">
            <div className="wizard-brand-row">
              {isWizard ? (
                <span className="wizard-brand">
                  <BrandSymbol />
                  <span>Setting up self-host</span>
                </span>
              ) : (
                <span className="wizard-lockup">
                  <Lockup />
                </span>
              )}
              <span className="wizard-origin mono muted">{origin}</span>
            </div>
            <div className="wizard-title-row">
              <h1 id="wizard-title" className="wizard-title">{title}</h1>
              {isWizard ? (
                <span className="wizard-counter mono num muted">Step {step} of {total}</span>
              ) : null}
            </div>
            {isWizard ? (
              <div
                className="wizard-progress"
                role="progressbar"
                aria-valuemin={1}
                aria-valuemax={total}
                aria-valuenow={step}
                aria-label={`Step ${step} of ${total}`}
                style={{ gridTemplateColumns: `repeat(${total}, minmax(0, 1fr))` }}
              >
                {Array.from({ length: total }, (_, index) => (
                  <span
                    key={index}
                    className={`wizard-seg${index < step ? " is-filled" : ""}`}
                  />
                ))}
              </div>
            ) : null}
          </div>

          <div className="wizard-body">{children}</div>

          {footerLeft || footerRight ? (
            <div className="wizard-foot">
              <div className="wizard-foot-left">{footerLeft}</div>
              <div className="wizard-foot-right">{footerRight}</div>
            </div>
          ) : null}
        </Card>

        <div className="wizard-meta">
          <ThemeSelector theme={theme} onChange={setTheme} />
          <span className="t-metadata muted mono">{import.meta.env.SELF_HOST_BUILD}</span>
        </div>
      </div>
    </main>
  );
}
