import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Alert, AlertContent, AlertDescription, Button, Card, CardContent, Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle,
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
  EmptyState, EmptyStateDescription, EmptyStateTitle, FormField, PageHeader, PageHeaderTitle, RadioGroup, RadioGroupItem, Search, Skeleton,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, StatusBadge,
  Table, TableFrame, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@momoi-labs/kiso-react";
import type { App, DatabaseConnection, Report } from "../lib/types.js";
import { api, asReport, failureOf } from "../lib/api.js";
import { closesLoopback, connectionName, databaseUsage, isHostClient, validHostClientName } from "../lib/databaseConnections.js";
import { defaultDatabaseName, validDatabaseName } from "../lib/databaseName.js";
import { consumerDatabasesQuery } from "../lib/queries.js";
import { isApplication } from "../lib/overview.js";
import { statusLabel } from "../lib/status.js";
import { Failure } from "./Failure.js";
import { Icon } from "./Icon.js";

import { useNativeCapabilities } from "../lib/useNativeCapabilities.js";

export function DatabaseConnections({ app, apps, connections, loopbackPort, loading, busy, failure, onOperation }: {
  app: App; apps: App[]; connections: DatabaseConnection[]; loopbackPort: number | null; loading: boolean; busy: boolean; failure: Report | null;
  onOperation: (path: string, method: string, body?: object) => Promise<boolean>;
}) {
  const { capabilities } = useNativeCapabilities();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [editor, setEditor] = useState<"connect" | "view" | "disconnect" | null>(null);
  const [selected, setSelected] = useState<DatabaseConnection | null>(null);
  const [consumerKind, setConsumerKind] = useState<"application" | "host_client">("application");
  const [hostClient, setHostClient] = useState("");
  const [consumer, setConsumer] = useState("");
  const [variable, setVariable] = useState("DATABASE_URL");
  const [url, setUrl] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);
  const [revealFailure, setRevealFailure] = useState<Report | null>(null);
  const [databaseMode, setDatabaseMode] = useState<"new" | "existing">("new");
  const [databaseName, setDatabaseName] = useState<string | null>(null);
  const [existing, setExisting] = useState("");
  const databases = useQuery({ ...consumerDatabasesQuery(app.id), enabled: editor === "connect" });
  const choices = apps.filter((candidate) => isApplication(candidate) && (candidate.runtime?.kind !== "native" || capabilities?.managed_postgres));
  const appName = (connection: DatabaseConnection) => connectionName(connection, apps);
  const kindOf = (connection: DatabaseConnection) => isHostClient(connection) ? "Host client"
    : apps.find((candidate) => candidate.id === connection.consumer_application_id)?.runtime?.kind === "native" ? "Native process" : "Container";
  const forHost = consumerKind === "host_client";
  const endpoint = loopbackPort ? `127.0.0.1:${loopbackPort}` : null;
  const consumerName = forHost ? hostClient : apps.find((candidate) => candidate.id === consumer)?.name ?? "";
  const holder = connections.find((connection) => isHostClient(connection) && connection.host_client === hostClient);
  const hostClientError = !hostClient ? undefined
    : !validHostClientName(hostClient) ? "Use lowercase letters, digits, hyphens and underscores, starting with a letter or digit. 63 characters at most."
    : holder ? holder.status === "failed" ? `A failed connection holds ${hostClient}. Disconnect it first.` : `${hostClient} already has a connection on this server.` : undefined;
  const consumerChosen = forHost ? Boolean(hostClient) && !hostClientError : Boolean(consumer) && Boolean(variable.trim());
  // The name follows the chosen Application or Host client until the Operator edits it.
  const newName = databaseName ?? (consumerName ? defaultDatabaseName(consumerName) : "");
  const nameError = newName && !validDatabaseName(newName)
    ? "Use lowercase letters, digits and underscores, starting with a letter or underscore. It cannot start with pg_ or be postgres, template0 or template1."
    : databases.data?.some((database) => database.name === newName) ? `${newName} already exists on this server. Choose it as an existing database, or name another.` : undefined;
  const databaseChosen = databaseMode === "new" ? Boolean(newName) && !nameError : Boolean(existing);
  const visible = connections.filter((connection) => `${appName(connection)} ${kindOf(connection)} ${connection.database} ${connection.variable}`.toLowerCase().includes(query.trim().toLowerCase()) && (status === "all" || connection.status === status));
  function close() { setEditor(null); setSelected(null); setUrl(null); setRevealFailure(null); }
  async function submit(event: FormEvent) {
    event.preventDefault();
    const path = `/databases/${app.id}/connections`;
    const database = databaseMode === "new" ? { new: newName } : { existing };
    const ok = editor === "connect"
      ? forHost ? await onOperation(`/databases/${app.id}/host-connections`, "POST", { name: hostClient, database })
        : await onOperation(path, "POST", { consumer_application_id: consumer, variable, database })
      : selected ? await onOperation(`${path}/${selected.id}`, "DELETE") : false;
    if (ok) close();
  }
  async function reveal() {
    if (!selected || revealing) return;
    setRevealing(true); setRevealFailure(null);
    try {
      const response = await api(`/databases/${app.id}/connections/${selected.id}/reveal`, { method: "POST" });
      if (!response.ok) throw await failureOf(response);
      setUrl((await response.json() as { url: string }).url);
    } catch (error) { setRevealFailure(asReport(error)); }
    finally { setRevealing(false); }
  }

  return <div className="panel-stack">
    <PageHeader actions={<Button size="sm" variant="primary" disabled={busy || loading || app.status !== "running"} onClick={() => { setConsumerKind("application"); setHostClient(""); setConsumer(""); setVariable("DATABASE_URL"); setDatabaseMode("new"); setDatabaseName(null); setExisting(""); setEditor("connect"); }}><Icon name="plus" />New connection</Button>}>
      <PageHeaderTitle asChild><h2 className="t-h2">Connections</h2></PageHeaderTitle>
    </PageHeader>
    {!loading && !connections.length ? null : <div className="list-filters">
      <Search aria-label="Search connections" placeholder="Search connections..." value={query} onChange={(event) => setQuery(event.target.value)} />
      <Select value={status} onValueChange={setStatus}><SelectTrigger aria-label="Filter connection status"><SelectValue /></SelectTrigger><SelectContent>
        <SelectItem value="all">All statuses</SelectItem>
        {Array.from(new Set(connections.map((connection) => connection.status))).sort().map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}
      </SelectContent></Select>
      {query || status !== "all" ? <Button size="sm" variant="ghost" onClick={() => { setQuery(""); setStatus("all"); }}>Clear filters</Button> : null}
    </div>}
    {!loading && !connections.length ? <Card><CardContent><EmptyState variant="first-run"><EmptyStateTitle>No connections</EmptyStateTitle><EmptyStateDescription>An Application gets this server's URL in a variable. A Host client, a service on this Host, connects through 127.0.0.1.</EmptyStateDescription></EmptyState></CardContent></Card> : <TableFrame frame="none"><div className="table-scroll"><Table aria-label="Database connections" aria-busy={loading}>
      <TableHeader><TableRow><TableHead>Consumer</TableHead><TableHead className="wide-only">Database</TableHead><TableHead className="wide-only">Variable</TableHead><TableHead>Status</TableHead><TableHead className="col-tight">Actions</TableHead></TableRow></TableHeader>
      <TableBody>{loading ? <TableRow>{[0, 1, 2, 3, 4].map((cell) => <TableCell key={cell} className={cell === 1 || cell === 2 ? "wide-only" : undefined}><Skeleton /></TableCell>)}</TableRow> : visible.length ? visible.map((connection) => <TableRow key={connection.id} aria-selected={selected?.id === connection.id}>
        <TableCell><div className="stack-xs"><strong>{appName(connection)}</strong><span className="muted">{kindOf(connection)}</span></div></TableCell>
        <TableCell className="wide-only mono">{connection.database}</TableCell>
        <TableCell className="wide-only mono">{connection.variable || "—"}</TableCell>
        <TableCell><StatusBadge tone={connection.status === "ready" ? "success" : connection.status === "failed" ? "danger" : "neutral"}>{statusLabel(connection.status)}</StatusBadge></TableCell>
        <TableCell className="col-tight"><DropdownMenu><DropdownMenuTrigger asChild><Button size="sm" variant="ghost" className="btn-icon" aria-label={`Actions for ${appName(connection)}`}><Icon name="more" /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => { setSelected(connection); setEditor("view"); }}>View connection</DropdownMenuItem>
            {isHostClient(connection) ? null : <DropdownMenuItem asChild><a href={`#app-${encodeURIComponent(connection.consumer_application_id)}`}>Open application</a></DropdownMenuItem>}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" disabled={busy} onSelect={() => { setSelected(connection); setEditor("disconnect"); }}>Disconnect</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu></TableCell>
      </TableRow>) : <TableRow><TableCell colSpan={5}>No connections match your filters.</TableCell></TableRow>}</TableBody>
    </Table></div><p className="table-footer"><span>{visible.length} of {connections.length} connections</span></p></TableFrame>}
    <Dialog open={editor !== null} onOpenChange={(open) => { if (!open && !busy && !revealing) close(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{editor === "connect" ? "New connection" : editor === "disconnect" ? selected && isHostClient(selected) ? "Disconnect Host client" : "Disconnect application" : selected ? appName(selected) : "Connection"}</DialogTitle></DialogHeader>
        {editor === "view" && selected ? <>
          <DialogBody>
            <dl className="summary-facts"><dt>Type</dt><dd>{isHostClient(selected) ? "Host client" : "Application"}</dd><dt>Database</dt><dd><code>{selected.database}</code></dd><dt>User</dt><dd><code>{selected.role}</code></dd>{isHostClient(selected) ? <><dt>Endpoint</dt><dd>{endpoint ? <code>{endpoint}</code> : <span className="muted">Not open</span>}</dd></> : <><dt>Variable</dt><dd><code>{selected.variable}</code></dd></>}</dl>
            {url ? <FormField id="database-connection-url" label="Connection URL" readOnly value={url} autoComplete="off" /> : null}
            {revealFailure ? <Failure failure={revealFailure} /> : null}
          </DialogBody>
          <DialogFooter><Button size="sm" disabled={revealing} onClick={close}>Close</Button><Button size="sm" variant="primary" disabled={revealing || selected.status !== "ready"} onClick={() => url ? setUrl(null) : void reveal()}>{revealing ? "Loading..." : url ? "Hide URL" : "Reveal URL"}</Button></DialogFooter>
        </> : <form onSubmit={(event) => void submit(event)}>
          <DialogBody>
            {editor === "connect" ? <>
              <RadioGroup label="Consumer" variant="tiles" value={consumerKind} disabled={busy} onValueChange={(next) => setConsumerKind(next as "application" | "host_client")}>
                <RadioGroupItem value="application" label="Application" description="One this Platform runs. It gets the URL in a variable." />
                <RadioGroupItem value="host_client" label="Host client" description="A service already running on this Host. You give it the URL." />
              </RadioGroup>
              {forHost ? <>
                <FormField id="database-host-client" label="Client name" className="mono" value={hostClient} required disabled={busy} error={hostClientError} placeholder="sewa-controller"
                  autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" hint="A label for the service. One connection per name on this server." onChange={(event) => setHostClient(event.target.value)} />
                {loopbackPort === null ? <Alert variant="info"><Icon name="info" size="md" /><AlertContent><AlertDescription>PostgreSQL restarts once to open a port on 127.0.0.1. Open connections to this server drop.</AlertDescription></AlertContent></Alert> : null}
              </> : <>
              <Select value={consumer} onValueChange={setConsumer} disabled={busy}>
                <FormField id="database-consumer" label="Application"><SelectTrigger><SelectValue placeholder="Choose an application" /></SelectTrigger></FormField>
                <SelectContent>{choices.map((candidate) => <SelectItem key={candidate.id} value={candidate.id}>{candidate.name}</SelectItem>)}</SelectContent>
              </Select>
              <FormField id="database-variable" label="Variable" value={variable} required pattern="[A-Za-z_][A-Za-z0-9_]*" disabled={busy} onChange={(event) => setVariable(event.target.value)} />
              </>}
              <RadioGroup label="Database" variant="tiles" value={databaseMode} disabled={busy} onValueChange={(next) => setDatabaseMode(next as "new" | "existing")}>
                <RadioGroupItem value="new" label="New database" description="Created on this server, with its own login." />
                <RadioGroupItem value="existing" label="Existing database" description="One already on this server. The new login gets access to it and the data it holds." />
              </RadioGroup>
              {databaseMode === "new"
                ? <FormField id="database-name" label="Database name" className="mono" value={newName} required disabled={busy} error={nameError} placeholder={forHost ? "Named after the client" : "Named after the application"}
                    onChange={(event) => setDatabaseName(event.target.value)} />
                : <Select value={existing} onValueChange={setExisting} disabled={busy || !databases.data?.length}>
                  <FormField id="database-existing" label="Existing database"
                    hint={databases.error ? asReport(databases.error).error : databases.isPending ? "Reading the databases on this server..." : databases.data?.length ? "Databases kept after Disconnect show up here too." : "No database on this server yet."}>
                    <SelectTrigger><SelectValue placeholder="Choose a database" /></SelectTrigger>
                  </FormField>
                  <SelectContent>{(databases.data ?? []).map((database) => <SelectItem key={database.name} value={database.name}>{`${database.name} (${databaseUsage(database, apps)})`}</SelectItem>)}</SelectContent>
                </Select>}
            </> : <p>Disconnect <strong>{selected ? appName(selected) : ""}</strong>? {selected && isHostClient(selected) ? "Its login stops working and open sessions end. " : ""}Its database data is kept.{selected && loopbackPort !== null && closesLoopback(selected, connections, apps) ? " PostgreSQL restarts to close its port on 127.0.0.1." : ""}</p>}
            {failure ? <Failure failure={failure} /> : null}
          </DialogBody>
          <DialogFooter><Button size="sm" type="button" disabled={busy} onClick={close}>Cancel</Button><Button size="sm" type="submit" variant={editor === "disconnect" ? "destructive" : "primary"} disabled={busy || (editor === "connect" && (!consumerChosen || !databaseChosen))}>{busy ? "Applying..." : editor === "connect" ? "Connect" : "Disconnect"}</Button></DialogFooter>
        </form>}
      </DialogContent>
    </Dialog>
  </div>;
}
