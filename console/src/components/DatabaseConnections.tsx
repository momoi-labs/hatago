import { useRef, useState, type SyntheticEvent } from "react";
import {
  Button, Card, CardContent, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
  EmptyState, EmptyStateDescription, EmptyStateTitle, PageHeader, PageHeaderTitle, Search, Skeleton,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, StatusBadge,
  Table, TableFrame, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@momoi-labs/kiso-react";

import { connectionName, consumerType, isHostClient } from "../lib/databaseConnections.js";
import { statusLabel } from "../lib/status.js";
import type { App, DatabaseConnection, Report } from "../lib/types.js";
import { DisconnectConnectionDialog } from "./database-connections/DisconnectConnectionDialog.js";
import { NewConnectionWizard } from "./database-connections/NewConnectionWizard.js";
import { ViewConnectionDialog } from "./database-connections/ViewConnectionDialog.js";
import { Icon } from "./Icon.js";

type OpenDialog =
  | { kind: "new" }
  | { kind: "view"; connectionId: string }
  | { kind: "disconnect"; connectionId: string };

export function DatabaseConnections({ app, apps, connections, loopbackPort, loading, busy, failure, onOperation }: {
  app: App; apps: App[]; connections: DatabaseConnection[]; loopbackPort: number | null; loading: boolean; busy: boolean; failure: Report | null;
  onOperation: (path: string, method: string, body?: object) => Promise<boolean>;
}) {
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const selected = dialog && dialog.kind !== "new" ? connections.find((connection) => connection.id === dialog.connectionId) : null;
  if (dialog && dialog.kind !== "new" && !selected) setDialog(null);
  const appName = (connection: DatabaseConnection) => connectionName(connection, apps);
  const kindOf = (connection: DatabaseConnection) => consumerType(connection, apps);
  const visible = connections.filter((connection) => `${appName(connection)} ${kindOf(connection)} ${connection.database} ${connection.variable}`.toLowerCase().includes(query.trim().toLowerCase()) && (status === "all" || connection.status === status));

  function rememberTrigger(event: SyntheticEvent<HTMLButtonElement>) {
    trigger.current = event.currentTarget;
  }

  function close() {
    setDialog(null);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  return <div className="panel-stack">
    <PageHeader actions={!busy && !loading && app.status === "running" ?
      <Button size="sm" variant="primary" onClick={(event) => { rememberTrigger(event); setDialog({ kind: "new" }); }}>
        <Icon name="plus" />New connection
      </Button> : undefined}>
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
    {!loading && !connections.length ? <Card><CardContent><EmptyState variant="first-run"><EmptyStateTitle>No connections</EmptyStateTitle><EmptyStateDescription>An Application gets this server's URL in a variable. A Host client, a service on this Host, connects through 127.0.0.1.</EmptyStateDescription></EmptyState></CardContent></Card> : <TableFrame frame="none"><div className="table-scroll"><Table className="connections-table" aria-label="Database connections" aria-busy={loading}>
      <TableHeader><TableRow><TableHead>Consumer</TableHead><TableHead className="wide-only">Database</TableHead><TableHead className="wide-only">Variable</TableHead><TableHead>Status</TableHead><TableHead className="col-tight">Actions</TableHead></TableRow></TableHeader>
      <TableBody>{loading ? <TableRow>{[0, 1, 2, 3, 4].map((cell) => <TableCell key={cell} className={cell === 1 || cell === 2 ? "wide-only" : undefined}><Skeleton /></TableCell>)}</TableRow> : visible.length ? visible.map((connection) => <TableRow key={connection.id} aria-selected={selected?.id === connection.id}>
        <TableCell><div className="stack-xs"><strong>{appName(connection)}</strong><span className="muted">{kindOf(connection)}</span></div></TableCell>
        <TableCell className="wide-only mono">{connection.database}</TableCell>
        <TableCell className="wide-only mono">{connection.variable || "—"}</TableCell>
        <TableCell><StatusBadge tone={connection.status === "ready" ? "success" : connection.status === "failed" ? "danger" : "neutral"}>{statusLabel(connection.status)}</StatusBadge></TableCell>
        <TableCell className="col-tight"><DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost" className="btn-icon" onPointerDown={rememberTrigger} onFocus={rememberTrigger}
              aria-label={`Actions for ${appName(connection)}`}><Icon name="more" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setDialog({ kind: "view", connectionId: connection.id })}>View connection</DropdownMenuItem>
            {isHostClient(connection) ? null : <DropdownMenuItem asChild><a href={`#app-${encodeURIComponent(connection.consumer_application_id)}`}>Open application</a></DropdownMenuItem>}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" disabled={busy} onSelect={() => setDialog({ kind: "disconnect", connectionId: connection.id })}>Disconnect</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu></TableCell>
      </TableRow>) : <TableRow><TableCell colSpan={5}>No connections match your filters.</TableCell></TableRow>}</TableBody>
    </Table></div><p className="table-footer"><span>{visible.length} of {connections.length} connections</span></p></TableFrame>}
    {dialog?.kind === "new" ? <NewConnectionWizard serverId={app.id} apps={apps} connections={connections} loopbackPort={loopbackPort}
      busy={busy} failure={failure} onOperation={onOperation} onClose={close} /> : null}
    {dialog?.kind === "view" && selected ? <ViewConnectionDialog serverId={app.id} connection={selected} apps={apps}
      loopbackPort={loopbackPort} onClose={close} /> : null}
    {dialog?.kind === "disconnect" && selected ? <DisconnectConnectionDialog connection={selected} connections={connections}
      apps={apps} loopbackPort={loopbackPort} busy={busy} failure={failure} onClose={close}
      onDisconnect={() => onOperation(`/databases/${app.id}/connections/${selected.id}`, "DELETE")} /> : null}
  </div>;
}
