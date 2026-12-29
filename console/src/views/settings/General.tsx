import { useEffect, useRef, useState, type FormEvent } from "react";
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
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingsOriginAction,
  SettingsRow,
  SettingsRowActions,
  SettingsSection,
  SettingsSwitchLabel,
  Switch,
} from "@momoi-labs/kiso-react";

import { Changes, type Change } from "../../components/Changes.js";
import { Icon } from "../../components/Icon.js";
import { api, failureOf } from "../../lib/api.js";
import { timeoutProblem } from "../../lib/format.js";
import { settingsQuery } from "../../lib/queries.js";
import type { Settings } from "../../lib/types.js";
import { isConsoleWidth, useConsoleWidth, type ConsoleWidth } from "../../lib/viewportWidth.js";

const DEFAULT_RETENTION = "30d";

type Unit = "d" | "h" | "m";
const units: { value: Unit; label: string }[] = [
  { value: "d", label: "days" },
  { value: "h", label: "hours" },
  { value: "m", label: "minutes" },
];

function split(text: string): { amount: string; unit: Unit } {
  const match = /^(\d+)([dhm])$/.exec(text.trim());
  return match ? { amount: match[1], unit: match[2] as Unit } : { amount: "", unit: "d" };
}

function join(amount: string, unit: string): string {
  return amount.trim() ? `${amount.trim()}${unit}` : "";
}

export type PaneProps = { id: string };

const widthOptions: { value: ConsoleWidth; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "50", label: "50%" },
  { value: "75", label: "75%" },
  { value: "100", label: "100%" },
];

export function Display({ id }: PaneProps) {
  const [width, setWidth] = useConsoleWidth();

  return (
    <SettingsSection id={`setting-${id}`} title="Display" reserveMeta={false}>
      <SettingsRow
        title="Console width"
        description="Auto adapts to your monitor. 50% keeps a compact 1380px frame, 75% uses three quarters of the window, and 100% fills it. Saved in this browser."
        controlLayout="stack"
        control={(ids) => (
          <RadioGroup
            variant="segmented"
            label={<span className="offscreen">Console width</span>}
            aria-describedby={ids.descriptionId}
            value={width}
            onValueChange={(next) => { if (isConsoleWidth(next)) setWidth(next); }}
          >
            {widthOptions.map((option) => (
              <RadioGroupItem key={option.value} value={option.value} label={option.label} />
            ))}
          </RadioGroup>
        )}
      />
    </SettingsSection>
  );
}

export function AuditHistory({ id }: PaneProps) {
  const { data: settings, refetch } = useQuery(settingsQuery);
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState<Unit>("d");
  const value = join(amount, unit);
  const setValue = (text: string) => {
    const parts = split(text);
    setAmount(parts.amount);
    setUnit(parts.unit);
  };
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<{ retention: string | null; changes: Change[] } | null>(null);

  const started = useRef(false);
  useEffect(() => {
    if (!settings || started.current) return;
    started.current = true;
    setValue(settings.auditEventsMaxAge.setting ?? "");
  }, [settings]);

  const retention = settings?.auditEventsMaxAge;
  const pinned = retention?.source === "command-line";
  const saved = retention?.setting ?? "";
  const dirty = value.trim() !== saved;

  const describe = (setting: string) => (setting ? setting : `${DEFAULT_RETENTION} (default)`);

  function propose(next: string | null, event?: FormEvent) {
    event?.preventDefault();
    setError(null);
    setPending({
      retention: next,
      changes: [{ setting: "audit_events_max_age", from: describe(saved), to: describe(next ?? "") }],
    });
  }

  async function confirm() {
    if (!pending) return;
    setSaving(true);
    try {
      const res = await api("/settings", {
        method: "PUT",
        body: JSON.stringify({ auditEventsMaxAge: pending.retention }),
      });
      if (!res.ok) throw new Error((await failureOf(res)).error);
      const next = await refetch();
      setValue(next.data?.auditEventsMaxAge.setting ?? "");
      setPending(null);
    } catch (cause) {
      setError((cause as Error).message);
      setPending(null);
    } finally {
      setSaving(false);
    }
  }

  const origin = pinned ? (
    <span>Set to {retention?.effective} by <code>--audit-events-max-age</code>.</span>
  ) : saved ? (
    <>
      <span>Default: {DEFAULT_RETENTION}</span>
      <SettingsOriginAction disabled={saving} onClick={() => propose(null)}>
        Reset to default
      </SettingsOriginAction>
    </>
  ) : (
    `Default: ${DEFAULT_RETENTION}`
  );

  const message = pinned ? (
    <>
      <strong>Set by the daemon flag.</strong> Remove <code>--audit-events-max-age</code> from the
      service to change it here.
      {retention?.setting ? ` The value saved here, ${retention.setting}, applies again once the flag is gone.` : ""}
    </>
  ) : dirty ? (
    <><strong>Unsaved changes.</strong> Save shows what will change before anything is written.</>
  ) : retention?.source === "operator" ? (
    `Saved. Events are kept for ${retention.effective}.`
  ) : (
    "Using the default of 30 days."
  );

  return (
    <SettingsSection id={`setting-${id}`} title="Audit history" reserveMeta={false}>
      <form id="general-settings" onSubmit={(event) => propose(value.trim() || null, event)}>
        <SettingsRow
          title="Keep audit events for"
          description="At least 24 hours. Saving deletes events older than this right away."
          origin={origin}
          controlLayout="stack"
          control={(ids) => (
            <div className="settings-duration">
              <Input
                id="audit-events-max-age"
                aria-labelledby={ids.titleId}
                aria-describedby={ids.descriptionId}
                type="number"
                min={1}
                inputMode="numeric"
                placeholder={pinned ? split(retention?.effective ?? "").amount : "30"}
                value={pinned ? split(retention?.effective ?? "").amount : amount}
                disabled={pinned || settings == null}
                onChange={(event) => setAmount(event.target.value)}
              />
              <Select
                value={pinned ? split(retention?.effective ?? "").unit : unit}
                disabled={pinned || settings == null}
                onValueChange={(next) => setUnit(next as Unit)}
              >
                <SelectTrigger aria-label="Time unit"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {units.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
        />

        {error ? (
          <div className="settings-group-alert">
            <Alert variant="error">
              <Icon name="alert" size="md" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          </div>
        ) : null}

        <div className="settings-group-footer">
          <SettingsRowActions status={message}>
            {dirty && !pinned ? (
              <Button size="sm" type="button" onClick={() => setValue(saved)}>
                Discard
              </Button>
            ) : null}
            <Button size="sm" variant="primary" type="submit" disabled={pinned || saving || !dirty}>
              Save
            </Button>
          </SettingsRowActions>
        </div>
      </form>

      <AlertDialog open={pending !== null} onOpenChange={(open) => { if (!open) setPending(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Apply these settings?</AlertDialogTitle>
          </AlertDialogHeader>
          <div className="dialog-body">
            <AlertDialogDescription>
              The change applies as soon as it is confirmed.
            </AlertDialogDescription>
            {pending ? <Changes changes={pending.changes} /> : null}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="primary" disabled={saving} onClick={() => void confirm()}>
              Apply
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsSection>
  );
}

export function ApplicationDefaults({ id }: PaneProps) {
  const queryClient = useQueryClient();
  const { data: settings } = useQuery(settingsQuery);
  const [toggling, setToggling] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);

  async function toggle(change: { pullNewerImages: boolean } | { rewriteHost: boolean }) {
    setToggling(true);
    setToggleError(null);
    try {
      const res = await api("/settings", {
        method: "PUT",
        body: JSON.stringify(change),
      });
      if (!res.ok) throw new Error((await failureOf(res)).error);
      queryClient.setQueryData(settingsQuery.queryKey, (await res.json()) as Settings);
    } catch (cause) {
      setToggleError((cause as Error).message);
    } finally {
      setToggling(false);
    }
  }

  const pullNewerImages = settings?.pullNewerImages.effective ?? false;
  const rewriteHost = settings?.rewriteHost.effective ?? false;

  return (
    <SettingsSection id={`setting-${id}`} title="Applications" reserveMeta={false}>
      <SettingsRow
        title="Pull newer images"
        description='By default, "Restart" and "Save and redeploy" pull each image from its registry first.'
        control={(ids) => (
          <>
            <SettingsSwitchLabel checked={pullNewerImages} onLabel="On" offLabel="Off" />
            <Switch
              id="pull-newer-images"
              aria-labelledby={ids.titleId}
              aria-describedby={ids.descriptionId}
              checked={pullNewerImages}
              disabled={settings == null || toggling}
              onCheckedChange={(checked) => void toggle({ pullNewerImages: checked })}
            />
          </>
        )}
      />
      <SettingsRow
        title="Use the target address as the HTTP Host header"
        description="For Applications that answer only to their loopback address."
        control={(ids) => (
          <>
            <SettingsSwitchLabel checked={rewriteHost} onLabel="On" offLabel="Off" />
            <Switch
              id="rewrite-host"
              aria-labelledby={ids.titleId}
              aria-describedby={ids.descriptionId}
              checked={rewriteHost}
              disabled={settings == null || toggling}
              onCheckedChange={(checked) => void toggle({ rewriteHost: checked })}
            />
          </>
        )}
      />
      {toggleError ? (
        <div className="settings-group-alert">
          <Alert variant="error">
            <Icon name="alert" size="md" />
            <AlertDescription>{toggleError}</AlertDescription>
          </Alert>
        </div>
      ) : null}
    </SettingsSection>
  );
}

export function NativeBuildLimits({ id }: PaneProps) {
  const queryClient = useQueryClient();
  const { data: settings, isError } = useQuery(settingsQuery);
  const saved = settings?.nativeBuildLimits;
  const [draft, setDraft] = useState({ source: "", files: "", payload: "" });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (saved && !dirty) {
      setDraft({
        source: String(saved.max_source_bytes / 1048576),
        files: String(saved.max_files),
        payload: String(saved.max_input_bytes / 1048576),
      });
    }
  }, [saved, dirty]);

  const values = {
    max_source_bytes: Number(draft.source) * 1048576,
    max_files: Number(draft.files),
    max_input_bytes: Number(draft.payload) * 1048576,
  };
  const valid = Object.values(values).every((value) => Number.isSafeInteger(value) && value > 0);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!valid) return;
    setSaving(true);
    setError(null);
    try {
      const response = await api("/settings", { method: "PUT", body: JSON.stringify({ nativeBuildLimits: values }) });
      if (!response.ok) throw new Error((await failureOf(response)).error);
      queryClient.setQueryData(settingsQuery.queryKey, await response.json());
      setDirty(false);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const message = dirty ? "Unsaved changes." : settings ? "Saved." : "Loading…";

  return (
    <SettingsSection
      id={`setting-${id}`}
      title="Native Git build limits"
      description="These limits apply to the next native Git build of any Application on this Host."
      reserveMeta={false}
    >
      <form onSubmit={(event) => void save(event)}>
        {error || isError || (settings && !saved) ? (
          <div className="settings-group-alert">
            <Alert variant="error">
              <AlertDescription>{error ?? "Could not read native build limits. Check the Host configuration."}</AlertDescription>
            </Alert>
          </div>
        ) : null}

        <SettingsRow
          title="Source size limit"
          description="Total size of source files in the build context."
          controlLayout="stack"
          control={(ids) => (
            <div className="settings-unit-field">
              <Input
                id="native-source-limit"
                aria-labelledby={ids.titleId}
                aria-describedby={ids.descriptionId}
                type="number"
                min="0.000001"
                step="any"
                value={draft.source}
                disabled={!settings || saving}
                onChange={(event) => {
                  setDraft({ ...draft, source: event.target.value });
                  setDirty(true);
                }}
              />
              <span className="muted t-label">MiB</span>
            </div>
          )}
        />

        <SettingsRow
          title="Source file count limit"
          controlLayout="stack"
          control={(ids) => (
            <div className="settings-unit-field">
              <Input
                id="native-files-limit"
                aria-labelledby={ids.titleId}
                type="number"
                min="1"
                step="1"
                value={draft.files}
                disabled={!settings || saving}
                onChange={(event) => {
                  setDraft({ ...draft, files: event.target.value });
                  setDirty(true);
                }}
              />
              <span className="muted t-label">files</span>
            </div>
          )}
        />

        <SettingsRow
          title="Build payload limit"
          description="Set this above the source size limit to allow for encoded source and configuration."
          controlLayout="stack"
          control={(ids) => (
            <div className="settings-unit-field">
              <Input
                id="native-payload-limit"
                aria-labelledby={ids.titleId}
                aria-describedby={ids.descriptionId}
                type="number"
                min="0.000001"
                step="any"
                value={draft.payload}
                disabled={!settings || saving}
                onChange={(event) => {
                  setDraft({ ...draft, payload: event.target.value });
                  setDirty(true);
                }}
              />
              <span className="muted t-label">MiB</span>
            </div>
          )}
        />

        <div className="settings-group-footer">
          <SettingsRowActions status={message}>
            {dirty ? (
              <Button
                type="button"
                size="sm"
                disabled={saving || !saved}
                onClick={() => {
                  setDirty(false);
                  setError(null);
                }}
              >
                Discard
              </Button>
            ) : null}
            <Button type="submit" size="sm" variant="primary" disabled={!dirty || !valid || saving}>
              {saving ? "Saving…" : "Save build limits"}
            </Button>
          </SettingsRowActions>
        </div>
      </form>
    </SettingsSection>
  );
}

export function HostAccess({ id }: PaneProps) {
  const queryClient = useQueryClient();
  const { data: settings } = useQuery(settingsQuery);
  const [toggling, setToggling] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);

  async function toggle(change: { remoteScreen: boolean } | { hostTerminal: boolean }) {
    setToggling(true);
    setToggleError(null);
    try {
      const res = await api("/settings", { method: "PUT", body: JSON.stringify(change) });
      if (!res.ok) throw new Error((await failureOf(res)).error);
      queryClient.setQueryData(settingsQuery.queryKey, (await res.json()) as Settings);
      void queryClient.invalidateQueries({ queryKey: ["host"] });
    } catch (cause) {
      setToggleError((cause as Error).message);
    } finally {
      setToggling(false);
    }
  }

  const remoteScreen = settings?.remoteScreen.effective ?? false;
  const hostTerminal = settings?.hostTerminal.effective ?? false;

  return (
    <SettingsSection id={`setting-${id}`} title="Host" reserveMeta={false}>
      <SettingsRow
        title="Remote screen"
        description="Open the Mac's screen in a separate window from the Host page and sign in with a Mac account."
        control={(ids) => (
          <>
            <SettingsSwitchLabel checked={remoteScreen} onLabel="On" offLabel="Off" />
            <Switch
              id="remote-screen"
              aria-labelledby={ids.titleId}
              aria-describedby={ids.descriptionId}
              checked={remoteScreen}
              disabled={settings == null || toggling}
              onCheckedChange={(checked) => void toggle({ remoteScreen: checked })}
            />
          </>
        )}
      />
      <SettingsRow
        title="Host terminal"
        description="Allow a shell with the Platform account's full permissions, including root on Linux if the Platform runs as root."
        control={(ids) => (
          <>
            <SettingsSwitchLabel checked={hostTerminal} onLabel="On" offLabel="Off" />
            <Switch
              id="host-terminal"
              aria-labelledby={ids.titleId}
              aria-describedby={ids.descriptionId}
              checked={hostTerminal}
              disabled={settings == null || toggling}
              onCheckedChange={(checked) => void toggle({ hostTerminal: checked })}
            />
          </>
        )}
      />
      {toggleError ? (
        <div className="settings-group-alert">
          <Alert variant="error">
            <Icon name="alert" size="md" />
            <AlertDescription>{toggleError}</AlertDescription>
          </Alert>
        </div>
      ) : null}
    </SettingsSection>
  );
}

type TimeoutKey = "buildTimeout" | "imageTimeout";
const timeoutFields: { key: TimeoutKey; id: string; label: string; hint: string; flag: string; fallback: string }[] = [
  {
    key: "buildTimeout",
    id: "build-timeout",
    label: "Stop a Docker build after",
    hint: "Each Application can set its own build timeout.",
    flag: "--build-timeout",
    fallback: "15m",
  },
  {
    key: "imageTimeout",
    id: "image-timeout",
    label: "Stop an image pull or inspect after",
    hint: "Applies to the base and Compose images of a Git build.",
    flag: "--image-timeout",
    fallback: "10m",
  },
];
type TimeoutUnit = "h" | "m" | "s";
const timeoutUnits: { value: TimeoutUnit; label: string }[] = [
  { value: "h", label: "hours" },
  { value: "m", label: "minutes" },
  { value: "s", label: "seconds" },
];

function splitTimeout(text: string): { amount: string; unit: TimeoutUnit } {
  const match = /^(\d+)([hms])$/.exec(text.trim());
  return match ? { amount: match[1], unit: match[2] as TimeoutUnit } : { amount: "", unit: "m" };
}

function timeoutError(amount: string, unit: TimeoutUnit): string | null {
  return timeoutProblem(join(amount, unit));
}

export function SourceBuildTimeouts({ id }: PaneProps) {
  const queryClient = useQueryClient();
  const { data: settings } = useQuery(settingsQuery);
  const [draft, setDraft] = useState<Record<TimeoutKey, { amount: string; unit: TimeoutUnit }>>({
    buildTimeout: { amount: "", unit: "m" },
    imageTimeout: { amount: "", unit: "m" },
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = (next: Settings) => {
    setDraft({
      buildTimeout: splitTimeout(next.buildTimeout.setting ?? ""),
      imageTimeout: splitTimeout(next.imageTimeout.setting ?? ""),
    });
  };
  const started = useRef(false);
  useEffect(() => {
    if (!settings || started.current) return;
    started.current = true;
    read(settings);
  }, [settings]);

  const value = (key: TimeoutKey) => join(draft[key].amount, draft[key].unit);
  const editable = (key: TimeoutKey) => settings != null && settings[key].source !== "command-line";
  const changed = timeoutFields.filter(({ key }) => editable(key) && value(key) !== (settings?.[key].setting ?? ""));
  const invalid = changed.some(({ key }) => timeoutError(draft[key].amount, draft[key].unit));

  async function save(body: Partial<Record<TimeoutKey, string | null>>) {
    setSaving(true);
    setError(null);
    try {
      const res = await api("/settings", { method: "PUT", body: JSON.stringify(body) });
      if (!res.ok) throw new Error((await failureOf(res)).error);
      const next = (await res.json()) as Settings;
      queryClient.setQueryData(settingsQuery.queryKey, next);
      read(next);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSaving(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (invalid) return;
    void save(Object.fromEntries(changed.map(({ key }) => [key, value(key) || null])));
  }

  return (
    <SettingsSection id={`setting-${id}`} title="Docker build timeouts" reserveMeta={false}>
      <form onSubmit={submit}>
        {timeoutFields.map((field) => {
          const current = settings?.[field.key];
          const pinned = current?.source === "command-line";
          const shown = pinned ? splitTimeout(current?.effective ?? "") : draft[field.key];
          const problem = timeoutError(draft[field.key].amount, draft[field.key].unit);
          const origin = pinned ? (
            <span>Set to {current?.effective} by <code>{field.flag}</code>.</span>
          ) : current?.setting ? (
            <>
              <span>Saved as {current.effective} · Default: {field.fallback}</span>
              <SettingsOriginAction disabled={saving} onClick={() => void save({ [field.key]: null })}>
                Reset to default
              </SettingsOriginAction>
            </>
          ) : (
            `Default: ${field.fallback}`
          );

          return (
            <SettingsRow
              key={field.key}
              title={field.label}
              description={
                problem ? (
                  <>
                    {field.hint}{" "}
                    <span className="settings-row-error" role="alert">{problem}</span>
                  </>
                ) : field.hint
              }
              origin={origin}
              controlLayout="stack"
              control={(ids) => (
                <div className="settings-duration">
                  <Input
                    id={field.id}
                    aria-labelledby={ids.titleId}
                    aria-describedby={ids.descriptionId}
                    aria-invalid={problem ? true : undefined}
                    type="number"
                    min={1}
                    inputMode="numeric"
                    placeholder={splitTimeout(field.fallback).amount}
                    value={shown.amount}
                    disabled={!editable(field.key) || saving}
                    onChange={(event) => setDraft({ ...draft, [field.key]: { ...draft[field.key], amount: event.target.value } })}
                  />
                  <Select
                    value={shown.unit}
                    disabled={!editable(field.key) || saving}
                    onValueChange={(next) => setDraft({ ...draft, [field.key]: { ...draft[field.key], unit: next as TimeoutUnit } })}
                  >
                    <SelectTrigger aria-label="Time unit"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {timeoutUnits.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
            />
          );
        })}

        {error ? (
          <div className="settings-group-alert">
            <Alert variant="error">
              <Icon name="alert" size="md" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          </div>
        ) : null}

        <div className="settings-group-footer">
          <SettingsRowActions status={changed.length ? "Unsaved changes." : "The next Git build uses these limits."}>
            {changed.length ? (
              <Button size="sm" type="button" disabled={saving} onClick={() => settings && read(settings)}>
                Discard
              </Button>
            ) : null}
            <Button size="sm" variant="primary" type="submit" disabled={saving || invalid || !changed.length}>
              Save
            </Button>
          </SettingsRowActions>
        </div>
      </form>
    </SettingsSection>
  );
}
