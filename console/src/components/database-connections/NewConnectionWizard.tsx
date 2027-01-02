import { useState, type FormEvent } from "react";
import {
  Alert, AlertContent, AlertDescription, Badge, Button, DialogBody, FormField, RadioGroup, RadioGroupItem,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@momoi-labs/kiso-react";

import { connectionRequest, databaseUsage } from "../../lib/databaseConnections.js";
import type { Report } from "../../lib/types.js";
import { Failure } from "../Failure.js";
import { Icon } from "../Icon.js";
import { WizardDialog } from "../WizardDialog.js";
import { ConnectionDraftProvider, useConnectionDraft, type DraftSource } from "./ConnectionDraftProvider.js";

function ConsumerStep() {
  const { state: { draft, attempted, errors }, actions: { update }, meta: { busy, choices } } = useConnectionDraft();
  return <>
    <RadioGroup label="Consumer" variant="tiles" value={draft.kind} disabled={busy}
      onValueChange={(kind) => update({ kind: kind === "host_client" ? kind : "application" })}>
      <RadioGroupItem value="application" label="Application" description="Hatago sets the URL in a variable." />
      <RadioGroupItem value="host_client" label="Host client" description="You give the URL to a service on this Host." />
    </RadioGroup>
    {draft.kind === "host_client" ?
      <FormField id="database-host-client" label="Client name" className="mono" value={draft.clientName} required disabled={busy}
        error={attempted || draft.clientName ? errors.client : undefined} placeholder="sewa-controller"
        autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" hint="Use a unique name for this client on this server."
        onChange={(event) => update({ clientName: event.target.value })} />
      : <>
        <Select value={draft.applicationId} onValueChange={(applicationId) => update({ applicationId })} disabled={busy}>
          <FormField id="database-consumer" label="Application" error={attempted ? errors.application : undefined}>
            <SelectTrigger><SelectValue placeholder="Choose an application" /></SelectTrigger>
          </FormField>
          <SelectContent className="wizard-options">{choices.map((app) => <SelectItem key={app.id} value={app.id}>
            {app.name} ({app.runtime?.kind === "native" ? "Native process" : "Container"})
          </SelectItem>)}</SelectContent>
        </Select>
        <FormField id="database-variable" label="Variable" className="mono" value={draft.variable} required disabled={busy}
          error={errors.variable} autoComplete="off" spellCheck={false} onChange={(event) => update({ variable: event.target.value })} />
      </>}
  </>;
}

function DatabaseStep() {
  const { state: { draft, attempted, consumer, newName, nameError, existingError }, actions: { update },
    meta: { apps, available, hint, busy, restart } } = useConnectionDraft();
  return <>
    <div className="consumer-summary"><span className="muted">Consumer</span><Badge>{consumer}</Badge></div>
    <RadioGroup label="Database" variant="tiles" value={draft.mode} disabled={busy}
      onValueChange={(mode) => update({ mode: mode === "existing" ? mode : "new" })}>
      <RadioGroupItem value="new" label="New database" description="Create a database with its own login." />
      <RadioGroupItem value="existing" label="Existing database" description="Give the login access to existing data." />
    </RadioGroup>
    {draft.mode === "new" ?
      <FormField id="database-name" label="Database name" className="mono" value={newName} required disabled={busy} error={nameError}
        autoCapitalize="none" autoComplete="off" spellCheck={false} onChange={(event) => update({ databaseName: event.target.value })} />
      : <Select value={draft.existing} onValueChange={(existing) => update({ existing })} disabled={busy || !available.length}>
        <FormField id="database-existing" label="Existing database" hint={hint} error={attempted && available.length ? existingError : undefined}>
          <SelectTrigger><SelectValue placeholder="Choose a database" /></SelectTrigger>
        </FormField>
        <SelectContent className="wizard-options">{available.map((database) => <SelectItem key={database.name} value={database.name}>
          {`${database.name} (${databaseUsage(database, apps)})`}
        </SelectItem>)}</SelectContent>
      </Select>}
    {restart ? <Alert variant="warning">
      <Icon name="alert" size="md" />
      <AlertContent><AlertDescription>PostgreSQL restarts to open a port on <code>127.0.0.1</code>. This disconnects active sessions on this server.</AlertDescription></AlertContent>
    </Alert> : null}
  </>;
}

type ConnectProps = {
  serverId: string;
  failure: Report | null;
  onOperation: (path: string, method: string, body: object) => Promise<boolean>;
  onClose: () => void;
};

function ConnectionForm({ serverId, failure, onOperation, onClose }: ConnectProps) {
  const { state: { step, draft, newName, errors, nameError, existingError },
    actions: { goTo, validate }, meta: { busy, available } } = useConnectionDraft();
  const [rejected, setRejected] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const invalidConsumer = errors.client || errors.application || errors.variable;
    const invalidDatabase = draft.mode === "new" ? nameError : existingError;
    if (invalidConsumer || (step === 2 && invalidDatabase)) {
      const form = event.currentTarget;
      if (invalidConsumer && step !== 1) goTo(1);
      validate();
      requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    if (step === 1) {
      goTo(2);
      return;
    }
    setRejected(false);
    const { path, body } = connectionRequest(serverId, draft, newName);
    if (await onOperation(path, "POST", body)) onClose();
    else setRejected(true);
  }

  return <WizardDialog.Root labels={["Consumer", "Database"]} step={step} busy={busy} onClose={onClose}>
    <WizardDialog.Header>New connection</WizardDialog.Header>
    <form onSubmit={submit} noValidate aria-busy={busy}>
      <DialogBody key={step}>
        {step === 1 ? <ConsumerStep /> : <DatabaseStep />}
        {rejected && failure ? <Failure failure={failure} /> : null}
      </DialogBody>
      <WizardDialog.Footer onBack={() => goTo(1)}>
        <Button size="sm" type="submit" variant="primary" disabled={busy || (draft.mode === "existing" && !available.length)}>
          {busy ? "Connecting…" : "Connect"}
        </Button>
      </WizardDialog.Footer>
    </form>
  </WizardDialog.Root>;
}

export function NewConnectionWizard({ failure, onOperation, onClose, ...source }: DraftSource & ConnectProps) {
  return <ConnectionDraftProvider {...source}>
    <ConnectionForm serverId={source.serverId} failure={failure} onOperation={onOperation} onClose={onClose} />
  </ConnectionDraftProvider>;
}
