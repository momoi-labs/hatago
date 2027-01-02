import { createContext, use, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { api, asReport, failureOf } from "../../lib/api.js";
import { abortableConnectionStep, connectionPassword } from "../../lib/databaseConnections.js";
import type { Report } from "../../lib/types.js";
import { useToast } from "../Toasts.js";

type Credentials = { url: string; password: string };
type Action = "show" | "password" | "url" | "finish";
type SecretSource = { path: string; onClose: () => void };

async function reveal(path: string, signal: AbortSignal): Promise<Credentials> {
  const response = await api(path, { method: "POST", signal });
  if (!response.ok) throw await failureOf(response);
  const { url } = await response.json() as { url: string };
  return { url, password: connectionPassword(url) };
}

async function copy(text: string, signal: AbortSignal) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const active = document.activeElement;
  const field = document.createElement("textarea");
  field.className = "offscreen";
  field.readOnly = true;
  field.value = text;
  try {
    (active?.closest('[role="dialog"]') ?? document.body).append(field);
    field.select();
    signal.throwIfAborted();
    const copied = document.execCommand("copy");
    signal.throwIfAborted();
    if (!copied) throw new Error("Clipboard access is blocked.");
  } finally {
    field.remove();
    if (!signal.aborted && active instanceof HTMLElement) active.focus({ preventScroll: true });
  }
}

function useSecretState({ path, onClose }: SecretSource) {
  const notify = useToast();
  const [secret, setSecret] = useState<Credentials | null>(null);
  const [pending, setPending] = useState<Action | null>(null);
  const [failure, setFailure] = useState<Report | null>(null);
  const [blocked, setBlocked] = useState(false);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);

  function close() {
    request.current?.abort();
    onClose();
  }

  async function run(action: Action) {
    if (request.current) return;
    setFailure(null);
    setBlocked(false);
    if (action === "show" && secret) {
      setSecret(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setPending(action);
    try {
      const credentials = secret ?? await abortableConnectionStep(signal, () => reveal(path, signal));
      if (signal.aborted) return;
      if (action === "show") {
        setSecret(credentials);
        return;
      }
      try {
        const text = action === "password" ? credentials.password : credentials.url;
        await abortableConnectionStep(signal, () => copy(text, signal));
      } catch {
        if (signal.aborted) return;
        setSecret(credentials);
        setBlocked(true);
        return;
      }
      if (signal.aborted) return;
      notify("success", action === "password" ? "Password copied" : "Connection URL copied");
      if (action === "finish") close();
    } catch (error) {
      if (!signal.aborted) setFailure(asReport(error));
    } finally {
      request.current = null;
      if (!signal.aborted) setPending(null);
    }
  }

  return { state: { secret, pending, failure, blocked }, actions: { run, close } };
}

const SecretContext = createContext<ReturnType<typeof useSecretState> | null>(null);

export function ConnectionSecretProvider({ children, ...source }: SecretSource & { children: ReactNode }) {
  const value = useSecretState(source);
  return <SecretContext value={value}>{children}</SecretContext>;
}

export function useConnectionSecret() {
  const value = use(SecretContext);
  if (!value) throw new Error("Connection secrets need a ConnectionSecretProvider.");
  return value;
}
