import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  ListPage, Search, StatusBadge,
  TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@momoi-labs/kiso-react";

import { Icon } from "../components/Icon.js";
import { RestoreDialog } from "../components/RestoreDialog.js";
import { StatusFilter } from "../components/StatusFilter.js";
import { useToast } from "../components/Toasts.js";
import { formatAgo } from "../lib/format.js";
import { backupSummaryQuery } from "../lib/queries.js";
import { statusLabel, statusTone } from "../lib/status.js";
import type { App } from "../lib/types.js";

export function Databases({ apps, ready, reload, query, status, onFiltersChange, onCreate, onOpen }: {
  apps: App[];
  ready: boolean;
  reload: () => Promise<App[]>;
  query: string;
  status: string;
  onFiltersChange: (next: { query: string; status: string }) => void;
  onCreate: () => void;
  onOpen: (id: string) => void;
}) {
  const [restoring, setRestoring] = useState<App | null>(null);
  const notify = useToast();
  const { data: backups = [] } = useQuery({ ...backupSummaryQuery, refetchInterval: 15_000 });
  const databases = apps.filter((app) => app.managed_postgres);
  const counts = {
    all: databases.length,
    running: databases.filter((db) => db.status === "running").length,
    failed: databases.filter((db) => db.status === "failed").length,
    stopped: databases.filter((db) => db.status === "stopped").length,
  };
  const visible = databases.filter((database) =>
    database.name.toLowerCase().includes(query.trim().toLowerCase()) &&
    (status === "all" || database.status === status),
  );
  const filtering = query.trim() !== "" || status !== "all";
  const clear = () => onFiltersChange({ query: "", status: "all" });
  const sources = databases.filter((database) => backups.some((item) => item.database_application_id === database.id && item.last));

  return <>
    <ListPage title="Databases" action={{ label: "New database", icon: <Icon name="plus" />, onClick: onCreate }}
      state={!ready ? "loading" : databases.length ? "ready" : "empty"}
      empty={{ title: "No databases yet", text: "Create a PostgreSQL server for your Applications to connect to." }}
      count={`${visible.length} of ${databases.length} databases`}
      filters={<div className="list-filters">
        <Search aria-label="Search databases" placeholder="Search databases…" value={query} onChange={(event) => onFiltersChange({ query: event.target.value, status })} />
        <StatusFilter label="Filter database status" value={status} counts={counts} onChange={(next) => onFiltersChange({ query, status: next })} />
      </div>}>
      <TableHeader><TableRow>
        <TableHead scope="col">Database</TableHead>
        <TableHead scope="col">Status</TableHead>
        <TableHead scope="col">Last backup</TableHead>
        <TableHead scope="col" className="col-tight">Actions</TableHead>
      </TableRow></TableHeader>
      <TableBody>
        {!visible.length ? <TableRow><TableCell colSpan={4}>
          <div className="filter-empty-row">
            <span>No databases match your filters.</span>
            {filtering ? <Button size="sm" variant="ghost" onClick={clear}>Reset filters</Button> : null}
          </div>
        </TableCell></TableRow> : visible.map((database) => <TableRow key={database.id}>
          <TableCell><div className="stack-xs">
            <a className="fg" href={`/console/#app-${database.id}`} onClick={(event) => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onOpen(database.id);
            }}><strong>{database.name}</strong></a>
            <span className="muted">PostgreSQL {database.managed_postgres?.major}</span>
          </div></TableCell>
          <TableCell><StatusBadge tone={statusTone(database.status)}>{statusLabel(database.status)}</StatusBadge></TableCell>
          <TableCell>{(() => {
            const row = backups.find((item) => item.database_application_id === database.id);
            if (!row?.enabled && !row?.last) return <span className="muted">Off</span>;
            return <span className="row" title={row.problem ?? (row.last ? new Date(row.last.finished_at).toLocaleString() : undefined)}>
              {row.problem ? <StatusBadge tone="danger">Problem</StatusBadge> : null}
              <span className="muted">{row.last ? formatAgo(row.last.finished_at) : "None yet"}</span>
            </span>;
          })()}</TableCell>
          <TableCell className="col-tight"><DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="sm" variant="ghost" className="btn-icon" aria-label={`Actions for ${database.name}`}><Icon name="more" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => onOpen(database.id)}>Open database</DropdownMenuItem>
              {sources.includes(database) ? <DropdownMenuItem onSelect={() => setRestoring(database)}>Restore from backup</DropdownMenuItem> : null}
            </DropdownMenuContent>
          </DropdownMenu></TableCell>
        </TableRow>)}
      </TableBody>
    </ListPage>
    <RestoreDialog open={restoring !== null} sources={restoring ? [restoring] : []} onClose={() => setRestoring(null)}
      onRestoring={(id, name, source) => { notify("success", `Creating ${name} from the backups of ${source}`); void reload().then(() => onOpen(id)); }} />
  </>;
}
