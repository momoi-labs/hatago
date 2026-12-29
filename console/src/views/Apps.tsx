import { useState } from "react";
import {
  Badge, Button, Card, CardContent, DropdownMenu, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, EmptyState,
  EmptyStateDescription, EmptyStateTitle, PageHeader, PageHeaderTitle, RadioGroup, RadioGroupItem, Search,
  Skeleton, Sparkline, StatusBadge,
  Table, TableBody, TableCell, TableFrame, TableHead, TableHeader, TableRow,
} from "@momoi-labs/kiso-react";

import { definitionOf, describeDefinition } from "../components/DefinitionPicker.js";
import { Icon } from "../components/Icon.js";
import { StatusFilter } from "../components/StatusFilter.js";
import { useToast } from "../components/Toasts.js";
import { Usage, plainClick } from "../components/WorkloadCells.js";
import { api, failureOf } from "../lib/api.js";
import { formatBytes } from "../lib/format.js";
import { countOf, isApplication } from "../lib/overview.js";
import { isPublished } from "../lib/routes.js";
import { statusLabel, statusTone } from "../lib/status.js";
import { readStored, writeStored } from "../lib/storageCompat.js";
import { waitForTask } from "../lib/tasks.js";
import type { App, Metrics } from "../lib/types.js";
import { fetchEvents } from "../lib/useEvents.js";
import { seriesFor } from "../lib/useMetrics.js";
import { useNativeCapabilities } from "../lib/useNativeCapabilities.js";

type ViewMode = "cards" | "table";
type SortField = "name" | "status" | "cpu" | "memory";
type SortDir = "asc" | "desc";

const VIEW_STORAGE_NAME = "apps-view";

function loadViewMode(): ViewMode {
  return readStored(VIEW_STORAGE_NAME, (raw) => raw === "table" || raw === "cards" ? raw : undefined) ?? "cards";
}

function sourceOf(app: App): string {
  if (app.runtime?.kind === "native") return app.git?.repository ?? app.runtime.worker?.config ?? app.runtime.command.join(" ");
  return app.git?.repository ?? app.image;
}

function errorSummary(app: App): string | null {
  if (!app.last_error) return null;
  if (typeof app.last_error === "string") return app.last_error || null;
  return app.last_error.error || null;
}

function runtimeChip(app: App): string {
  const definition = definitionOf(app);
  if (app.git) {
    const ref = app.git.revision ? app.git.revision.slice(0, 7) : app.git.git_ref;
    const rev = app.git_build?.revision ? ` @ ${app.git_build.revision.slice(0, 7)}` : "";
    return `${ref}${rev}`;
  }
  if (app.runtime?.kind === "native") {
    if (app.runtime.worker) return "Worker";
    const replicas = app.runtime.replicas ?? 1;
    return replicas > 1 ? `Native · ${replicas} slots` : "Native";
  }
  if (definition === "compose") {
    const count = new Set((app.services ?? []).map((s) => s.service)).size;
    return count > 0 ? `Compose · ${countOf(count, "svc")}` : "Compose";
  }
  if (app.image) {
    const parts = app.image.split("/");
    return parts[parts.length - 1] || app.image;
  }
  return describeDefinition(definition).label;
}

const STATUS_ORDER: Record<string, number> = { failed: 0, running: 1, pending: 2, stopped: 3 };

export function Apps({ apps, ready, metrics, reload, query, status, onFiltersChange, onDeploy, onOpen }: {
  apps: App[];
  ready: boolean;
  metrics: Metrics | null;
  reload: () => Promise<App[]>;
  query: string;
  status: string;
  onFiltersChange: (next: { query: string; status: string }) => void;
  onDeploy: () => void;
  onOpen: (id: string, tab?: string) => void;
}) {
  const [viewMode, setViewMode] = useState<ViewMode>(loadViewMode);
  const [sort, setSort] = useState<{ field: SortField; dir: SortDir }>({ field: "name", dir: "asc" });
  const [actingIds, setActingIds] = useState<Set<string>>(() => new Set());
  const notify = useToast();
  const { capabilities } = useNativeCapabilities();

  const applications = apps.filter(isApplication);
  const counts = {
    all: applications.length,
    running: applications.filter((app) => app.status === "running").length,
    failed: applications.filter((app) => app.status === "failed").length,
    stopped: applications.filter((app) => app.status === "stopped").length,
  };

  const term = query.trim().toLowerCase();
  const filtered = applications.filter((app) =>
    (app.name.toLowerCase().includes(term) || (app.hostname ?? "").toLowerCase().includes(term)) &&
    (status === "all" || app.status === status),
  );
  const filtering = term !== "" || status !== "all";

  const latestMetric = (app: App) => {
    const samples = seriesFor(metrics, app.id);
    return samples?.[samples.length - 1] ?? null;
  };

  const visible = [...filtered].sort((a, b) => {
    const mul = sort.dir === "asc" ? 1 : -1;
    if (sort.field === "status") {
      return ((STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9)) * mul || a.name.localeCompare(b.name);
    }
    if (sort.field === "cpu") {
      return ((latestMetric(a)?.cpu_percent ?? -1) - (latestMetric(b)?.cpu_percent ?? -1)) * mul || a.name.localeCompare(b.name);
    }
    if (sort.field === "memory") {
      return ((latestMetric(a)?.memory_bytes ?? -1) - (latestMetric(b)?.memory_bytes ?? -1)) * mul || a.name.localeCompare(b.name);
    }
    return a.name.localeCompare(b.name) * mul;
  });

  const setView = (next: ViewMode) => {
    setViewMode(next);
    writeStored(VIEW_STORAGE_NAME, next);
  };

  const toggleSort = (field: SortField) => {
    setSort((prev) => prev.field === field
      ? { field, dir: prev.dir === "asc" ? "desc" : "asc" }
      : { field, dir: field === "cpu" || field === "memory" ? "desc" : "asc" });
  };

  const resetFilters = () => onFiltersChange({ query: "", status: "all" });

  async function lifecycle(app: App, verb: "start" | "stop" | "restart") {
    if (actingIds.has(app.id)) return;
    setActingIds((prev) => new Set(prev).add(app.id));
    try {
      const res = await api(`/apps/id/${encodeURIComponent(app.id)}/${verb}`, {
        method: "POST",
      });
      if (!res.ok) {
        notify("danger", `Could not ${verb} ${app.name}`, await failureOf(res));
        return;
      }
      const accepted = (await res.json()) as App;
      if (!accepted.task_id) throw new Error("The API did not name the task.");
      notify("neutral", `${app.name}: ${verb} queued`);
      const outcome = await waitForTask(accepted.task_id, { events: fetchEvents });
      const next = await reload();
      const updated = next.find((candidate) => candidate.id === app.id);
      if (outcome.status === "completed") {
        notify("success", `${app.name} is ${updated?.status ?? "updated"}`);
      } else {
        notify("danger", `Could not ${verb} ${app.name}`, outcome.error ?? undefined);
      }
    } catch (cause) {
      notify("danger", `Could not ${verb} ${app.name}`, (cause as Error).message);
    } finally {
      setActingIds((prev) => {
        const next = new Set(prev);
        next.delete(app.id);
        return next;
      });
    }
  }

  const proxyRequestsFor = (app: App): number | null => {
    if (!app.hostname || !metrics?.proxy?.length) return null;
    const hit = metrics.proxy.find((entry) => entry.hostname === app.hostname);
    return hit && hit.requests > 0 ? hit.requests : null;
  };

  const sortIcon = (field: SortField) => {
    if (sort.field !== field) return null;
    return <Icon name={sort.dir === "asc" ? "sort-asc" : "sort-desc"} size="sm" />;
  };

  const ariaSort = (field: SortField): "ascending" | "descending" | "none" =>
    sort.field === field ? (sort.dir === "asc" ? "ascending" : "descending") : "none";

  return (
    <>
      <PageHeader actions={<Button size="sm" variant="primary" onClick={onDeploy}><Icon name="plus" />Deploy application</Button>}>
        <PageHeaderTitle>Apps</PageHeaderTitle>
      </PageHeader>

      {!ready ? (
        <Card data-width="full"><CardContent><Skeleton /></CardContent></Card>
      ) : !applications.length ? (
        <Card data-width="full">
          <CardContent>
            <EmptyState>
              <EmptyStateTitle>No applications yet</EmptyStateTitle>
              <EmptyStateDescription>Deploy a container image, a Git repository or a native process.</EmptyStateDescription>
            </EmptyState>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="list-filters apps-filters">
            <Search
              aria-label="Search applications"
              placeholder="Search by name or hostname…"
              value={query}
              onChange={(event) => onFiltersChange({ query: event.target.value, status })}
            />
            <StatusFilter
              label="Filter application status"
              value={status}
              counts={counts}
              onChange={(next) => onFiltersChange({ query, status: next })}
            />
            <div className="status-filter apps-view-toggle">
              <RadioGroup
                variant="segmented"
                label={<span className="offscreen">Applications layout</span>}
                value={viewMode}
                onValueChange={(next) => setView(next as ViewMode)}
              >
                <RadioGroupItem
                  value="cards"
                  label={<span title="Cards view" className="apps-view-opt"><Icon name="grid" size="sm" /><span className="offscreen">Cards view</span></span>}
                />
                <RadioGroupItem
                  value="table"
                  label={<span title="Table view" className="apps-view-opt"><Icon name="list" size="sm" /><span className="offscreen">Table view</span></span>}
                />
              </RadioGroup>
            </div>
          </div>

          {viewMode === "cards" ? (
            <>
              {!visible.length ? (
                <Card>
                  <CardContent className="filter-empty-row">
                    <span>No applications match your filters.</span>
                    {filtering ? <Button size="sm" variant="ghost" onClick={resetFilters}>Reset filters</Button> : null}
                  </CardContent>
                </Card>
              ) : (
                <div className="apps-card-grid">
                  {visible.map((app) => {
                    const definition = describeDefinition(definitionOf(app));
                    const samples = seriesFor(metrics, app.id);
                    const latest = samples?.[samples.length - 1] ?? null;
                    const unmeasured = app.runtime?.kind === "native" && capabilities?.metrics === false;
                    const published = isPublished(app);
                    const failed = app.status === "failed";
                    const failure = failed ? errorSummary(app) : null;
                    const proxyReqs = proxyRequestsFor(app);
                    const busy = actingIds.has(app.id);
                    const canStart = app.status === "stopped" || app.status === "failed";
                    const canStop = app.status === "running" || app.status === "failed";

                    return (
                      <Card
                        key={app.id}
                        className={`app-card${failed ? " is-failed" : ""}`}
                        onClick={(event) => {
                          if ((event.target as Element).closest("a, button, [role='menu'], [role='menuitem']")) return;
                          onOpen(app.id);
                        }}
                      >
                        <CardContent className="app-card-body">
                          <div className="app-card-head">
                            <span className="app-card-icon" title={definition.label}><Icon name={definition.icon} size="md" /></span>
                            <div className="app-card-title">
                              <a
                                className="fg app-card-name"
                                href={`/console/#app-${app.id}`}
                                onClick={(event) => {
                                  if (!plainClick(event)) return;
                                  event.preventDefault();
                                  onOpen(app.id);
                                }}
                              >
                                <strong>{app.name}</strong>
                              </a>
                              {published && app.hostname ? (
                                <a
                                  className="app-card-host mono muted"
                                  href={`https://${app.hostname}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={`https://${app.hostname}`}
                                >
                                  {app.hostname}
                                </a>
                              ) : (
                                <span className="app-card-host muted">Unpublished</span>
                              )}
                            </div>
                            <StatusBadge tone={statusTone(app.status)}>{statusLabel(app.status)}</StatusBadge>
                          </div>

                          {failure ? <p className="app-card-error" title={failure}>{failure}</p> : null}

                          <div className="app-card-meta">
                            <Badge variant="neutral" title={sourceOf(app)}>{runtimeChip(app)}</Badge>
                            {app.aliases?.length ? (
                              <Badge variant="neutral" title={app.aliases.join(", ")}>+{app.aliases.length} {app.aliases.length === 1 ? "alias" : "aliases"}</Badge>
                            ) : null}
                            {app.route_rules?.length ? (
                              <Badge variant="neutral">+{countOf(app.route_rules.length, "route")}</Badge>
                            ) : null}
                            {proxyReqs !== null ? (
                              <Badge variant="neutral" className="num">{proxyReqs} req</Badge>
                            ) : null}
                          </div>

                          <div className="app-card-foot">
                            <div className="app-card-telemetry" title={unmeasured ? "This Host has no resource controls for native processes" : undefined}>
                              {latest && samples ? (
                                <>
                                  <span className="num">{latest.cpu_percent.toFixed(1)}%</span>
                                  <Sparkline values={samples.map((s) => s.cpu_percent)} height={16} label={`${app.name} CPU trend`} />
                                  <span className="muted num">{formatBytes(latest.memory_bytes)}</span>
                                </>
                              ) : (
                                <span className="muted num">{app.status === "stopped" ? "Stopped" : "—"}</span>
                              )}
                            </div>
                            <div className="app-card-actions">
                              {published && app.hostname && app.status === "running" ? (
                                <Button size="sm" variant="ghost" className="btn-icon" asChild>
                                  <a href={`https://${app.hostname}`} target="_blank" rel="noreferrer" aria-label={`Open ${app.hostname}`} title={`Open https://${app.hostname}`}>
                                    <Icon name="external" />
                                  </a>
                                </Button>
                              ) : null}
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => onOpen(app.id, "logs")}
                                aria-label={`Logs for ${app.name}`}
                              >
                                Logs
                              </Button>
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button size="sm" variant="ghost" className="btn-icon" disabled={busy} aria-label={`Actions for ${app.name}`}>
                                    <Icon name="more" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  <DropdownMenuItem onSelect={() => onOpen(app.id)}>Open detail</DropdownMenuItem>
                                  <DropdownMenuItem onSelect={() => onOpen(app.id, "logs")}>Logs</DropdownMenuItem>
                                  <DropdownMenuItem onSelect={() => onOpen(app.id, "configuration")}>Configuration</DropdownMenuItem>
                                  <DropdownMenuSeparator />
                                  {app.status === "running" ? (
                                    <DropdownMenuItem disabled={busy} onSelect={() => void lifecycle(app, "restart")}>Restart</DropdownMenuItem>
                                  ) : null}
                                  {canStart ? (
                                    <DropdownMenuItem disabled={busy} onSelect={() => void lifecycle(app, "start")}>Start</DropdownMenuItem>
                                  ) : null}
                                  {canStop ? (
                                    <DropdownMenuItem disabled={busy} onSelect={() => void lifecycle(app, "stop")}>Stop</DropdownMenuItem>
                                  ) : null}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
              <div className="apps-grid-footer muted t-label">
                <span>{visible.length} of {countOf(applications.length, "application")}</span>
                {filtering && visible.length > 0 ? <Button size="sm" variant="ghost" onClick={resetFilters}>Reset filters</Button> : null}
              </div>
            </>
          ) : (
            <TableFrame data-fill="false">
              <Table className="apps-table" aria-label="Applications">
                <TableHeader><TableRow>
                  <TableHead scope="col" aria-sort={ariaSort("name")}>
                    <button type="button" className="th-sort" onClick={() => toggleSort("name")}><span>Application</span>{sortIcon("name")}</button>
                  </TableHead>
                  <TableHead scope="col" className="col-status" aria-sort={ariaSort("status")}>
                    <button type="button" className="th-sort" onClick={() => toggleSort("status")}><span>Status</span>{sortIcon("status")}</button>
                  </TableHead>
                  <TableHead scope="col" className="wide-only col-runtime">Runtime</TableHead>
                  <TableHead scope="col" className="wide-only num col-cpu" aria-sort={ariaSort("cpu")}>
                    <button type="button" className="th-sort" onClick={() => toggleSort("cpu")}><span>CPU</span>{sortIcon("cpu")}</button>
                  </TableHead>
                  <TableHead scope="col" className="wide-only num col-mem" aria-sort={ariaSort("memory")}>
                    <button type="button" className="th-sort" onClick={() => toggleSort("memory")}><span>Memory</span>{sortIcon("memory")}</button>
                  </TableHead>
                  <TableHead scope="col" className="col-actions num">Actions</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {!visible.length ? <TableRow><TableCell colSpan={6}>
                    <div className="filter-empty-row">
                      <span>No applications match your filters.</span>
                      {filtering ? <Button size="sm" variant="ghost" onClick={resetFilters}>Reset filters</Button> : null}
                    </div>
                  </TableCell></TableRow> : visible.map((app) => {
                    const definition = describeDefinition(definitionOf(app));
                    const samples = seriesFor(metrics, app.id);
                    const unmeasured = app.runtime?.kind === "native" && capabilities?.metrics === false;
                    const published = isPublished(app);
                    const busy = actingIds.has(app.id);
                    const canStart = app.status === "stopped" || app.status === "failed";
                    const canStop = app.status === "running" || app.status === "failed";

                    return <TableRow key={app.id} className="row-link" onClick={(event) => {
                      if ((event.target as Element).closest("a, button, [role='menu'], [role='menuitem']")) return;
                      onOpen(app.id);
                    }}>
                      <TableCell>
                        <div className="workload-primary">
                          <a className="fg" href={`/console/#app-${app.id}`} onClick={(event) => {
                            if (!plainClick(event)) return;
                            event.preventDefault();
                            onOpen(app.id);
                          }}><strong>{app.name}</strong></a>
                          {published && app.hostname ? (
                            <span className="workload-host-row">
                              <a className="workload-host mono muted" href={`https://${app.hostname}`} target="_blank" rel="noreferrer" title={`https://${app.hostname}`}>
                                {app.hostname}
                              </a>
                              {app.aliases?.length ? <span className="t-metadata muted" title={app.aliases.join(", ")}>+{app.aliases.length}</span> : null}
                            </span>
                          ) : <span className="t-label muted">Unpublished</span>}
                        </div>
                      </TableCell>
                      <TableCell><StatusBadge tone={statusTone(app.status)}>{statusLabel(app.status)}</StatusBadge></TableCell>
                      <TableCell className="wide-only" title={sourceOf(app)}>
                        <span className="app-cell"><Icon name={definition.icon} size="md" />{runtimeChip(app)}</span>
                      </TableCell>
                      <Usage className="wide-only" samples={samples} unmeasured={unmeasured} label={`${app.name} CPU trend`}
                        value={(sample) => sample.cpu_percent} render={(sample) => `${sample.cpu_percent.toFixed(1)}%`} />
                      <Usage className="wide-only" samples={samples} unmeasured={unmeasured} label={`${app.name} memory trend`}
                        value={(sample) => sample.memory_bytes} render={(sample) => formatBytes(sample.memory_bytes)} />
                      <TableCell className="col-actions num">
                        <div className="row" style={{ justifyContent: "flex-end" }}>
                          <Button size="sm" variant="ghost" onClick={() => onOpen(app.id, "logs")}>Logs</Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button size="sm" variant="ghost" className="btn-icon" disabled={busy} aria-label={`Actions for ${app.name}`}>
                                <Icon name="more" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onSelect={() => onOpen(app.id)}>Open detail</DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => onOpen(app.id, "configuration")}>Configuration</DropdownMenuItem>
                              <DropdownMenuSeparator />
                              {app.status === "running" ? (
                                <DropdownMenuItem disabled={busy} onSelect={() => void lifecycle(app, "restart")}>Restart</DropdownMenuItem>
                              ) : null}
                              {canStart ? (
                                <DropdownMenuItem disabled={busy} onSelect={() => void lifecycle(app, "start")}>Start</DropdownMenuItem>
                              ) : null}
                              {canStop ? (
                                <DropdownMenuItem disabled={busy} onSelect={() => void lifecycle(app, "stop")}>Stop</DropdownMenuItem>
                              ) : null}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </TableCell>
                    </TableRow>;
                  })}
                </TableBody>
              </Table>
              <div className="table-footer">
                <span>{visible.length} of {countOf(applications.length, "application")}</span>
                {filtering && visible.length > 0 ? <Button size="sm" variant="ghost" onClick={resetFilters}>Reset filters</Button> : null}
              </div>
            </TableFrame>
          )}
        </>
      )}
    </>
  );
}
