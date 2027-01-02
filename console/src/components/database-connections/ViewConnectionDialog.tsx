import { Fragment, useRef, type KeyboardEvent, type ReactNode } from "react";
import {
  Alert, AlertContent, AlertDescription, Button, Dialog, DialogBody, DialogContent, DialogDescription,
  DialogFooter, DialogHeader, DialogTitle, StatusBadge,
} from "@momoi-labs/kiso-react";

import { connectionName, consumerType, isHostClient, maskedConnectionUrl } from "../../lib/databaseConnections.js";
import { statusLabel } from "../../lib/status.js";
import type { App, DatabaseConnection } from "../../lib/types.js";
import { useEvents } from "../../lib/useEvents.js";
import { Failure } from "../Failure.js";
import { Icon } from "../Icon.js";
import { ConnectionSecretProvider, useConnectionSecret } from "./ConnectionSecretProvider.js";

type Details = { connection: DatabaseConnection; apps: App[]; loopbackPort: number | null };

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div className="wizard-row"><dt className="muted">{label}</dt><dd>{children}</dd></div>;
}

function CopyButton({ target }: { target: "password" | "url" }) {
  const { state: { pending }, actions: { run } } = useConnectionSecret();
  const label = target === "password" ? "Copy password" : "Copy connection URL";
  return <Button className="btn-icon" size="sm" variant="ghost" aria-label={label} title={label}
    aria-disabled={pending !== null} aria-busy={pending === target} onClick={() => void run(target)}>
    <Icon name="copy" size="md" />
  </Button>;
}

function selectOnTab(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key === "Tab") event.currentTarget.select();
}

function Password() {
  const { state: { secret, blocked } } = useConnectionSecret();
  return <Fact label="Password">
    <div className="password-field">
      <code>{blocked && secret
        ? <textarea rows={1} readOnly aria-label="Password" autoComplete="off" spellCheck={false}
            onKeyUp={selectOnTab} value={secret.password} />
        : secret?.password ?? "••••••••••••"}</code>
      <CopyButton target="password" />
    </div>
  </Fact>;
}

function ConnectionURL({ mask }: { mask: string }) {
  const { state: { secret, pending, failure, blocked } } = useConnectionSecret();
  return <>
    <div className="connection-url">
      <span className="t-label">Connection URL</span>
      <div className="wizard-copy-field">
        {blocked && secret
          ? <textarea className="mono" rows={2} readOnly aria-label="Connection URL" autoComplete="off"
              spellCheck={false} onKeyUp={selectOnTab} value={secret.url} />
          : <div className="mono" role="textbox" tabIndex={0} aria-label="Connection URL" aria-readonly="true" aria-busy={pending === "show"}>
            {pending === "show" ? "Loading…" : (secret?.url ?? mask).split(/(?=@)/).map((part, index) => (
              <Fragment key={index}>{index > 0 ? <wbr /> : null}{part}</Fragment>
            ))}
          </div>}
        <CopyButton target="url" />
      </div>
    </div>
    {failure ? <Failure failure={failure} /> : null}
    {blocked ? <Alert variant="warning">
      <Icon name="alert" size="md" />
      <AlertContent><AlertDescription>Clipboard access is blocked. Select the URL or password above and copy it manually.</AlertDescription></AlertContent>
    </Alert> : null}
  </>;
}

function ConnectionFailure({ taskId }: { taskId: string | null }) {
  const { events } = useEvents();
  const task = events.find((event) => event.id === taskId);
  return <Failure failure={task?.error ?? "The connection failed. Check the operation in Events, then disconnect and retry."} />;
}

function View({ connection, apps, loopbackPort }: Details) {
  const { state: { secret, pending }, actions: { run, close } } = useConnectionSecret();
  const title = useRef<HTMLHeadingElement>(null);
  const type = consumerType(connection, apps);
  const ready = connection.status === "ready";
  const failed = connection.status === "failed";
  const disabled = !ready || pending !== null;

  return <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
    <DialogContent className="connection-dialog" onOpenAutoFocus={(event) => { event.preventDefault(); title.current?.focus(); }}
      onEscapeKeyDown={(event) => event.preventDefault()}
      onKeyDownCapture={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}>
      <DialogHeader>
        <DialogTitle ref={title} tabIndex={-1}>View connection</DialogTitle>
        <DialogDescription className="mono">{connectionName(connection, apps)}</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <dl className="wizard-group">
          <Fact label="Status"><StatusBadge tone={ready ? "success" : failed ? "danger" : "neutral"} pulse={!ready && !failed}>{statusLabel(connection.status)}</StatusBadge></Fact>
          <Fact label="Type">{type}</Fact>
          <Fact label="Database"><code>{connection.database}</code></Fact>
          <Fact label="User"><code>{connection.role}</code></Fact>
          {ready ? <Password /> : null}
          {isHostClient(connection)
            ? <Fact label="Endpoint">{loopbackPort === null ? "Not open" : <code>127.0.0.1:{loopbackPort}</code>}</Fact>
            : <Fact label="Variable"><code>{connection.variable}</code></Fact>}
        </dl>
        {failed ? <ConnectionFailure taskId={connection.task_id} /> : ready
          ? <ConnectionURL mask={maskedConnectionUrl(connection, type, loopbackPort)} />
          : <Alert variant="info">
            <Icon name="info" size="md" />
            <AlertContent><AlertDescription>Connection URL and password are available once the connection is ready.</AlertDescription></AlertContent>
          </Alert>}
      </DialogBody>
      <DialogFooter>
        {failed ? null : <Button size="sm" variant="ghost" disabled={!ready} aria-disabled={disabled} aria-busy={pending === "show"} onClick={() => void run("show")}>
          <Icon name={secret ? "eye-off" : "eye"} size="md" />{secret ? "Hide secrets" : "Show secrets"}
        </Button>}
        <div className="wizard-foot-right">
          <Button size="sm" onClick={close}>Close</Button>
          {failed ? null : <Button size="sm" variant="primary" disabled={!ready} aria-disabled={disabled}
            aria-busy={pending === "finish"} onClick={() => void run("finish")}>
            <Icon name="copy" />{pending === "finish" ? "Copying…" : "Copy & close"}
          </Button>}
        </div>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function ViewConnectionDialog({ serverId, onClose, ...details }: Details & { serverId: string; onClose: () => void }) {
  const { id, status } = details.connection;
  const path = `/databases/${serverId}/connections/${id}/reveal`;
  return <ConnectionSecretProvider key={`${path}:${status}`} path={path} onClose={onClose}>
    <View {...details} />
  </ConnectionSecretProvider>;
}
