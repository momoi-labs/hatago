import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingsRow,
  SettingsRowActions,
  SettingsSection,
  SettingsSwitchLabel,
  Switch,
} from "@momoi-labs/kiso-react";

import { Failure } from "../../components/Failure.js";
import { useToast } from "../../components/Toasts.js";
import { api, asReport, failureOf } from "../../lib/api.js";
import { backupStorageQuery, maintenanceWindowQuery } from "../../lib/queries.js";
import type { BackupStorage as Storage, MaintenanceWindow as Window, Report } from "../../lib/types.js";
import type { PaneProps } from "./General.js";

const emptyStorage = { endpoint: "", region: "", bucket: "", prefix: "", pathStyle: true, verifyTls: true, accessKeyId: "", secret: "" };

export function BackupStorage({ id }: PaneProps) {
  const queryClient = useQueryClient();
  const notify = useToast();
  const { data: saved, error: loadError } = useQuery(backupStorageQuery);
  const [draft, setDraft] = useState(emptyStorage);
  const [dirty, setDirty] = useState(false);
  const [working, setWorking] = useState<"save" | "test" | "remove" | null>(null);
  const [failure, setFailure] = useState<Report | null>(null);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    if (saved && !dirty) setDraft({ endpoint: saved.endpoint, region: saved.region, bucket: saved.bucket, prefix: saved.prefix, pathStyle: saved.path_style, verifyTls: saved.verify_tls, accessKeyId: saved.access_key_id, secret: "" });
  }, [saved, dirty]);

  const change = (next: Partial<typeof draft>) => { setDraft({ ...draft, ...next }); setDirty(true); };
  const body = () => JSON.stringify({
    endpoint: draft.endpoint, region: draft.region, bucket: draft.bucket, prefix: draft.prefix,
    path_style: draft.pathStyle, verify_tls: draft.verifyTls, access_key_id: draft.accessKeyId,
    ...(draft.secret ? { secret_access_key: draft.secret } : {}),
  });
  const complete = Boolean(draft.region.trim() && draft.bucket.trim() && draft.accessKeyId.trim() && (draft.secret || saved?.has_secret));
  const disabled = !saved || working !== null;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!complete || working) return;
    setWorking("save"); setFailure(null);
    try {
      const response = await api("/backups/storage", { method: "PUT", body: body() });
      if (!response.ok) throw await failureOf(response);
      queryClient.setQueryData(backupStorageQuery.queryKey, await response.json() as Storage);
      setDirty(false);
      void queryClient.invalidateQueries({ queryKey: ["databases"] });
    } catch (error) { setFailure(asReport(error)); }
    finally { setWorking(null); }
  }

  async function test() {
    if (!complete || working) return;
    setWorking("test"); setFailure(null);
    try {
      const response = await api("/backups/storage/test", { method: "POST", body: body() });
      if (!response.ok) throw await failureOf(response);
      notify("success", "The backup storage works", { error: "A test object was written, read and deleted.", caused_by: [] });
    } catch (error) { setFailure(asReport(error)); }
    finally { setWorking(null); }
  }

  async function remove() {
    setWorking("remove"); setFailure(null);
    try {
      const response = await api("/backups/storage", { method: "DELETE" });
      if (!response.ok) throw await failureOf(response);
      setDirty(false);
      await queryClient.invalidateQueries({ queryKey: backupStorageQuery.queryKey });
      void queryClient.invalidateQueries({ queryKey: ["databases"] });
    } catch (error) { setFailure(asReport(error)); }
    finally { setWorking(null); }
  }

  const message = dirty ? "Unsaved changes." : !saved ? "Loading…" : saved.configured ? "Saved." : "Configure Backup storage before running Backups.";

  return (
    <SettingsSection
      id={`setting-${id}`}
      title="Backup storage"
      description="S3-compatible bucket over HTTPS for PostgreSQL backups. Use a private bucket."
      reserveMeta={false}
    >
      <form onSubmit={(event: FormEvent) => void save(event)}>
        {loadError ? <div className="settings-group-alert"><Failure failure={asReport(loadError)} /></div> : null}
        {failure ? <div className="settings-group-alert"><Failure failure={failure} /></div> : null}

        <SettingsRow
          title="Endpoint"
          description="HTTPS address, or leave empty for AWS S3."
          controlLayout="stack"
          control={(ids) => (
            <Input
              id="backup-storage-endpoint"
              aria-labelledby={ids.titleId}
              aria-describedby={ids.descriptionId}
              className="mono settings-input-wide"
              placeholder="https://s3.example.com"
              value={draft.endpoint}
              disabled={disabled}
              onChange={(event) => change({ endpoint: event.target.value })}
            />
          )}
        />
        <SettingsRow
          title="Region"
          controlLayout="stack"
          control={(ids) => (
            <Input
              id="backup-storage-region"
              aria-labelledby={ids.titleId}
              className="mono settings-input-wide"
              placeholder="us-east-1"
              value={draft.region}
              required
              disabled={disabled}
              onChange={(event) => change({ region: event.target.value })}
            />
          )}
        />
        <SettingsRow
          title="Bucket"
          description="Create the bucket before saving these settings."
          controlLayout="stack"
          control={(ids) => (
            <Input
              id="backup-storage-bucket"
              aria-labelledby={ids.titleId}
              aria-describedby={ids.descriptionId}
              className="mono settings-input-wide"
              value={draft.bucket}
              required
              disabled={disabled}
              onChange={(event) => change({ bucket: event.target.value })}
            />
          )}
        />
        <SettingsRow
          title="Prefix"
          description="Separate folder path for each Host that shares this bucket."
          controlLayout="stack"
          control={(ids) => (
            <Input
              id="backup-storage-prefix"
              aria-labelledby={ids.titleId}
              aria-describedby={ids.descriptionId}
              className="mono settings-input-wide"
              placeholder="backups/home"
              value={draft.prefix}
              disabled={disabled}
              onChange={(event) => change({ prefix: event.target.value })}
            />
          )}
        />
        <SettingsRow
          title="Path-style addresses"
          description="Turn off if your provider puts the bucket name in the hostname."
          control={(ids) => (
            <>
              <SettingsSwitchLabel checked={draft.pathStyle} onLabel="On" offLabel="Off" />
              <Switch
                id="backup-storage-path-style"
                aria-labelledby={ids.titleId}
                aria-describedby={ids.descriptionId}
                checked={draft.pathStyle}
                disabled={disabled}
                onCheckedChange={(checked) => change({ pathStyle: checked === true })}
              />
            </>
          )}
        />
        <SettingsRow
          title="Verify TLS certificate"
          description="Turn off only for a bucket on your LAN with a self-signed certificate."
          control={(ids) => (
            <>
              <SettingsSwitchLabel checked={draft.verifyTls} onLabel="On" offLabel="Off" />
              <Switch
                id="backup-storage-verify-tls"
                aria-labelledby={ids.titleId}
                aria-describedby={ids.descriptionId}
                checked={draft.verifyTls}
                disabled={disabled}
                onCheckedChange={(checked) => change({ verifyTls: checked === true })}
              />
            </>
          )}
        />
        <SettingsRow
          title="Access key ID"
          controlLayout="stack"
          control={(ids) => (
            <Input
              id="backup-storage-access-key"
              aria-labelledby={ids.titleId}
              className="mono settings-input-wide"
              autoComplete="off"
              value={draft.accessKeyId}
              required
              disabled={disabled}
              onChange={(event) => change({ accessKeyId: event.target.value })}
            />
          )}
        />
        <SettingsRow
          title="Secret access key"
          description="Stored privately on the Host and never returned through the console or API."
          controlLayout="stack"
          control={(ids) => (
            <Input
              id="backup-storage-secret"
              aria-labelledby={ids.titleId}
              aria-describedby={ids.descriptionId}
              type="password"
              className="settings-input-wide"
              autoComplete="new-password"
              value={draft.secret}
              disabled={disabled}
              placeholder={saved?.has_secret ? "Saved. Type a new one to replace" : ""}
              onChange={(event) => change({ secret: event.target.value })}
            />
          )}
        />

        <div className="settings-group-footer">
          <SettingsRowActions status={message}>
            {saved?.configured ? <Button size="sm" type="button" variant="ghost" className="btn-danger-ghost" disabled={disabled} onClick={() => setRemoving(true)}>Remove</Button> : null}
            {dirty ? <Button size="sm" type="button" disabled={disabled} onClick={() => { setDirty(false); setFailure(null); }}>Discard</Button> : null}
            <Button size="sm" type="button" disabled={disabled || !complete} onClick={() => void test()}>{working === "test" ? "Testing…" : "Test connection"}</Button>
            <Button size="sm" type="submit" variant="primary" disabled={disabled || !dirty || !complete}>{working === "save" ? "Saving…" : "Save storage"}</Button>
          </SettingsRowActions>
        </div>
      </form>

      <AlertDialog open={removing} onOpenChange={setRemoving}><AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>Remove backup storage</AlertDialogTitle></AlertDialogHeader>
        <div className="dialog-body stack"><AlertDialogDescription>
          The Host forgets the bucket and its keys. The repositories stay in the bucket. No backup, restore or verification runs until you save a storage again.
        </AlertDialogDescription></div>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction className="btn-danger" onClick={() => { setRemoving(false); void remove(); }}>Remove storage</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent></AlertDialog>
    </SettingsSection>
  );
}

const startHours = Array.from({ length: 24 }, (_, hour) => hour);
const lengths = Array.from({ length: 24 }, (_, index) => index + 1);
const clock = (hour: number) => `${String(hour % 24).padStart(2, "0")}:00`;

export function MaintenanceWindow({ id }: PaneProps) {
  const queryClient = useQueryClient();
  const { data: saved, error: loadError } = useQuery(maintenanceWindowQuery);
  const [draft, setDraft] = useState({ start: 2, hours: 4 });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<Report | null>(null);

  useEffect(() => {
    if (saved && !dirty) setDraft({ start: saved.start_hour, hours: saved.hours });
  }, [saved, dirty]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true); setFailure(null);
    try {
      const response = await api("/maintenance-window", { method: "PUT", body: JSON.stringify({ start_hour: draft.start, hours: draft.hours }) });
      if (!response.ok) throw await failureOf(response);
      queryClient.setQueryData(maintenanceWindowQuery.queryKey, await response.json() as Window);
      setDirty(false);
      void queryClient.invalidateQueries({ queryKey: ["databases"] });
    } catch (error) { setFailure(asReport(error)); }
    finally { setSaving(false); }
  }

  const message = dirty ? "Unsaved changes."
    : saved ? `Planned work starts between ${clock(saved.start_hour)} and ${clock(saved.start_hour + saved.hours)}, Host time (UTC${saved.utc_offset}).`
    : "Loading…";

  return (
    <SettingsSection
      id={`setting-${id}`}
      title="Maintenance window"
      description="Hours in Host local time when planned database work and scheduled Backups start."
      reserveMeta={false}
    >
      <form onSubmit={(event: FormEvent) => void save(event)}>
        {loadError ? <div className="settings-group-alert"><Failure failure={asReport(loadError)} /></div> : null}
        {failure ? <div className="settings-group-alert"><Alert variant="error"><AlertDescription>{failure.error}</AlertDescription></Alert></div> : null}
        <SettingsRow
          title="Starts at"
          controlLayout="stack"
          control={(ids) => (
            <Select value={String(draft.start)} disabled={!saved || saving} onValueChange={(start) => { setDraft({ ...draft, start: Number(start) }); setDirty(true); }}>
              <SelectTrigger id="maintenance-window-start" aria-labelledby={ids.titleId}><SelectValue /></SelectTrigger>
              <SelectContent>{startHours.map((hour) => <SelectItem key={hour} value={String(hour)}>{clock(hour)}</SelectItem>)}</SelectContent>
            </Select>
          )}
        />
        <SettingsRow
          title="Duration"
          description="Work that starts inside the window may end after it."
          controlLayout="stack"
          control={(ids) => (
            <Select value={String(draft.hours)} disabled={!saved || saving} onValueChange={(hours) => { setDraft({ ...draft, hours: Number(hours) }); setDirty(true); }}>
              <SelectTrigger id="maintenance-window-hours" aria-labelledby={ids.titleId} aria-describedby={ids.descriptionId}><SelectValue /></SelectTrigger>
              <SelectContent>{lengths.map((hours) => <SelectItem key={hours} value={String(hours)}>{hours === 1 ? "1 hour" : `${hours} hours`}</SelectItem>)}</SelectContent>
            </Select>
          )}
        />
        <div className="settings-group-footer">
          <SettingsRowActions status={message}>
            {dirty ? <Button size="sm" type="button" disabled={saving} onClick={() => { setDirty(false); setFailure(null); }}>Discard</Button> : null}
            <Button size="sm" type="submit" variant="primary" disabled={!saved || !dirty || saving}>{saving ? "Saving…" : "Save window"}</Button>
          </SettingsRowActions>
        </div>
      </form>
    </SettingsSection>
  );
}
