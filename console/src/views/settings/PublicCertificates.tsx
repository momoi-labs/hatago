import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  EmptyState,
  EmptyStateDescription,
  EmptyStateTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingsRow,
  SettingsRowActions,
  SettingsSection,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
} from "@momoi-labs/kiso-react";

import { Failure } from "../../components/Failure.js";
import { api, asReport, failureOf, readJson } from "../../lib/api.js";
import { bootstrapStatusQuery, certificatesQuery } from "../../lib/queries.js";
import type { AcmeSettings, Certificate, Report } from "../../lib/types.js";
import type { PaneProps } from "./General.js";

const LETS_ENCRYPT = "https://acme-v02.api.letsencrypt.org/directory";
const LETS_ENCRYPT_STAGING = "https://acme-staging-v02.api.letsencrypt.org/directory";

const authorities = [
  { value: LETS_ENCRYPT, label: "Let's Encrypt" },
  { value: LETS_ENCRYPT_STAGING, label: "Let's Encrypt staging" },
  { value: "custom", label: "Another ACME service" },
] as const;

function authorityOf(directoryUrl: string): string {
  return authorities.some((one) => one.value === directoryUrl) ? directoryUrl : "custom";
}

const noCertificates: Certificate[] = [];

const tone: Record<Certificate["state"], "success" | "danger" | "neutral"> = {
  valid: "success",
  renewal_failed: "danger",
  expired: "danger",
  pending: "neutral",
};

const label: Record<Certificate["state"], string> = {
  valid: "Valid",
  renewal_failed: "Renewal failed",
  expired: "Expired",
  pending: "Pending",
};

function day(seconds: number | null): string {
  return seconds === null ? "" : new Date(seconds * 1000).toLocaleDateString();
}

export function PublicCertificates({ id }: PaneProps) {
  const queryClient = useQueryClient();
  const acmeKey = ["certificates", "acme"];
  const acme = useQuery({
    queryKey: acmeKey,
    queryFn: ({ signal }) => readJson<AcmeSettings | null>("/certificates/acme", signal),
  });
  const saved = acme.data ?? null;
  const enabled = saved !== null;
  const certificates = useQuery({ ...certificatesQuery, refetchInterval: 15_000 });
  const suffix = useQuery(bootstrapStatusQuery).data?.dns_suffix;

  const [authority, setAuthority] = useState<string>(LETS_ENCRYPT);
  const [directoryUrl, setDirectoryUrl] = useState(LETS_ENCRYPT);
  const [email, setEmail] = useState("");
  const [zone, setZone] = useState("");
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Report | null>(null);

  const started = useRef(false);
  useEffect(() => {
    if (acme.data === undefined || started.current) return;
    started.current = true;
    reset(acme.data);
  }, [acme.data]);

  function reset(settings: AcmeSettings | null) {
    const url = settings?.directory_url ?? LETS_ENCRYPT;
    setAuthority(authorityOf(url));
    setDirectoryUrl(url);
    setEmail(settings?.email ?? "");
    setZone(settings?.dns?.zone ?? "");
    setToken("");
  }

  const url = authority === "custom" ? directoryUrl.trim() : authority;
  const savedZone = saved?.dns?.zone ?? "";
  const tokenSet = saved?.dns?.token_set ?? false;
  const dirty = !saved
    ? email.trim() !== "" || url !== LETS_ENCRYPT || zone.trim() !== "" || token !== ""
    : url !== saved.directory_url || email.trim() !== saved.email || zone.trim() !== savedZone || token !== "";
  const dnsValid = zone.trim() === "" || tokenSet || token.trim() !== "";
  const valid = email.trim().includes("@") && url.startsWith("https://") && dnsValid;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    setError(null);
    try {
      const response = await api("/certificates/acme", {
        method: "PUT",
        body: JSON.stringify({
          directory_url: url,
          email: email.trim(),
          dns: zone.trim() === "" ? null : { provider: "desec", zone: zone.trim(), ...(token.trim() ? { token: token.trim() } : {}) },
        }),
      });
      if (!response.ok) { setError(await failureOf(response)); return; }
      const next = (await response.json()) as AcmeSettings;
      queryClient.setQueryData(acmeKey, next);
      reset(next);
    } catch (cause) {
      setError(asReport(cause));
    } finally {
      setSaving(false);
    }
  }

  async function turnOff() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const response = await api("/certificates/acme", { method: "DELETE" });
      if (!response.ok) { setError(await failureOf(response)); return; }
      queryClient.setQueryData(acmeKey, null);
      queryClient.setQueryData(["certificates"], noCertificates);
    } catch (cause) {
      setError(asReport(cause));
    } finally {
      setSaving(false);
    }
  }

  const authorityName = authorities.find((one) => one.value === saved?.directory_url)?.label ?? saved?.directory_url;
  const message = dirty ? (
    <><strong>Unsaved changes.</strong> The daemon picks the account up within a minute of saving.</>
  ) : enabled ? (
    `Saved. Every Hostname outside .${suffix ?? "the Suffix"} gets a certificate from ${authorityName}.${savedZone ? ` Names in ${savedZone} are validated through DNS.` : ""}`
  ) : (
    "Save an ACME account to turn this on. Until then, browsers reject the certificate of Hostnames outside the DNS Suffix."
  );

  const rows = certificates.data ?? noCertificates;
  const directoryInvalid = Boolean(directoryUrl.trim() && !directoryUrl.trim().startsWith("https://"));

  return (
    <SettingsSection
      id={`setting-${id}`}
      title="Public certificates"
      description="Hostnames in the DNS zone below validate through DNS. Other Hostnames need public DNS that points to this Host and port 80 open to the CA."
      reserveMeta={false}
    >
      <form id="public-certificates" onSubmit={(event) => void save(event)}>
        {error ? <div className="settings-group-alert"><Failure failure={error} /></div> : null}
        {acme.error ? <div className="settings-group-alert"><Failure failure={acme.error} actionLabel="Retry" onAction={() => void acme.refetch()} /></div> : null}

        <SettingsRow
          title="Certificate authority"
          controlLayout="stack"
          control={(ids) => (
            <Select
              value={authority}
              disabled={acme.data === undefined || saving}
              onValueChange={(next) => {
                if (!next) return;
                setAuthority(next);
                if (next !== "custom") setDirectoryUrl(next);
              }}
            >
              <SelectTrigger id="acme-authority" aria-labelledby={ids.titleId} className="settings-input-wide">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {authorities.map((one) => <SelectItem key={one.value} value={one.value}>{one.label}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
        />

        {authority === "custom" ? (
          <SettingsRow
            title="Directory URL"
            description={directoryInvalid ? <span className="settings-row-error" role="alert">The directory must be an https:// URL.</span> : undefined}
            controlLayout="stack"
            control={(ids) => (
              <Input
                id="acme-directory-url"
                aria-labelledby={ids.titleId}
                aria-describedby={ids.descriptionId}
                aria-invalid={directoryInvalid || undefined}
                className="mono settings-input-wide"
                placeholder="https://acme.example.com/directory"
                value={directoryUrl}
                disabled={saving}
                onChange={(event) => setDirectoryUrl(event.target.value)}
              />
            )}
          />
        ) : null}

        <SettingsRow
          title="Contact email"
          description="Saving shares this email with the CA and accepts its terms of service."
          controlLayout="stack"
          control={(ids) => (
            <Input
              id="acme-email"
              aria-labelledby={ids.titleId}
              aria-describedby={ids.descriptionId}
              type="email"
              className="settings-input-wide"
              placeholder="operator@example.com"
              autoComplete="off"
              value={email}
              disabled={acme.data === undefined || saving}
              onChange={(event) => setEmail(event.target.value)}
            />
          )}
        />

        <SettingsRow
          title="DNS zone"
          description="Optional deSEC zone for validation without port 80. Clear it to use port 80 instead."
          controlLayout="stack"
          control={(ids) => (
            <Input
              id="acme-dns-zone"
              aria-labelledby={ids.titleId}
              aria-describedby={ids.descriptionId}
              className="mono settings-input-wide"
              placeholder="int.example.com"
              autoComplete="off"
              value={zone}
              disabled={acme.data === undefined || saving}
              onChange={(event) => setZone(event.target.value)}
            />
          )}
        />

        <SettingsRow
          title="deSEC token"
          description="A deSEC token limited to TXT records in this zone. It is not shown again after saving."
          controlLayout="stack"
          control={(ids) => (
            <Input
              id="acme-dns-token"
              aria-labelledby={ids.titleId}
              aria-describedby={ids.descriptionId}
              type="password"
              className="mono settings-input-wide"
              autoComplete="new-password"
              placeholder={tokenSet ? "Saved. Type to replace it." : ""}
              value={token}
              disabled={acme.data === undefined || saving || zone.trim() === ""}
              onChange={(event) => setToken(event.target.value)}
            />
          )}
        />

        <div className="settings-group-footer">
          <SettingsRowActions status={message}>
            {dirty ? <Button size="sm" type="button" disabled={saving} onClick={() => reset(saved)}>Discard</Button> : null}
            {enabled ? <Button size="sm" type="button" variant="ghost" className="btn-danger-ghost" disabled={saving} onClick={() => void turnOff()}>Turn off</Button> : null}
            <Button size="sm" variant="primary" type="submit" disabled={saving || !dirty || !valid}>Save</Button>
          </SettingsRowActions>
        </div>
      </form>

      {enabled && certificates.isSuccess && rows.length === 0 ? (
        <div className="empty-frame"><EmptyState variant="first-run">
          <EmptyStateTitle>No public Hostnames yet</EmptyStateTitle>
          <EmptyStateDescription>Give an Application a Hostname outside .{suffix ?? "the Suffix"} and it shows here within a minute.</EmptyStateDescription>
        </EmptyState></div>
      ) : enabled && rows.length ? (
        <div className="settings-group-subpanel">
          <TableFrame frame="none">
            <Table aria-label="Public certificates">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Hostname</TableHead>
                  <TableHead scope="col">Status</TableHead>
                  <TableHead scope="col">Expires</TableHead>
                  <TableHead scope="col">Renews</TableHead>
                  <TableHead scope="col">Last error</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((certificate) => (
                  <TableRow key={certificate.hostname}>
                    <TableCell className="mono cell-name">{certificate.hostname}</TableCell>
                    <TableCell><StatusBadge tone={tone[certificate.state]}>{label[certificate.state]}</StatusBadge></TableCell>
                    <TableCell>{day(certificate.expires_at)}</TableCell>
                    <TableCell>{day(certificate.renew_at)}</TableCell>
                    <TableCell className="muted">{certificate.last_error ?? ""}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableFrame>
        </div>
      ) : null}
    </SettingsSection>
  );
}
