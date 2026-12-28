import { useQuery } from "@tanstack/react-query";
import {
  Badge, Button, Card, CardContent, Dot,
  EmptyState, EmptyStateActions, EmptyStateDescription, EmptyStateTitle, Meter,
  PageHeader, PageHeaderDescription, PageHeaderTitle, Skeleton, Sparkline,
  Stat, StatFoot, StatHeader, StatLabel, StatValue, StatusBadge, StepBar,
  Table, TableBody, TableCell, TableFrame, TableHead, TableHeader, TableRow,
} from "@momoi-labs/kiso-react";

import { CreateResource } from "../components/CreateResource.js";
import { Icon } from "../components/Icon.js";
import { plainClick } from "../components/WorkloadCells.js";
import { formatAgo, formatBytes, formatWindow } from "../lib/format.js";
import {
  countOf, errorRate, eventSummaryText, groupRecentEvents,
  isApplication, needsAttention, perMinute, tallies, topWorkloads, workloadHref,
  type Workload, type WorkloadKind,
} from "../lib/overview.js";
import { eventActionLabel, eventSubjectHref, eventUpdatedAt, type PlatformEvent } from "../lib/platformEvents.js";
import { dnsRecordsQuery } from "../lib/queries.js";
import { routesOf } from "../lib/routes.js";
import { TITLES, barSteps, phase } from "../lib/runSteps.js";
import { statusLabel, statusTone } from "../lib/status.js";
import type { App, Environment, Metrics } from "../lib/types.js";
import { useEvents } from "../lib/useEvents.js";
import { hostTotals } from "../lib/useMetrics.js";
import { useNativeCapabilities } from "../lib/useNativeCapabilities.js";

const KIND_NAME: Record<WorkloadKind, string> = { application: "Application", database: "Database", machine: "Machine" };
const KIND_SHORT: Record<WorkloadKind, string> = { application: "App", database: "DB", machine: "VM" };
const STAGE_STATE = { running: "running", completed: "done", failed: "failed" } as const;

export function Overview({
  ready, domain, apps, environments, metrics,
  onOpenApp, onOpenApps, onOpenDatabases, onOpenMachines, onOpenRoutes, onOpenDns, onOpenEnvironment, onOpenEvents, onOpenSubject,
  onDeploy, onNewDatabase, onNewMachine,
}: {
  ready: boolean;
  domain: string | null;
  apps: App[];
  environments: Environment[];
  metrics: Metrics | null;
  onOpenApp: (id: string) => void;
  onOpenApps: (status?: string) => void;
  onOpenDatabases: (status?: string) => void;
  onOpenMachines: (status?: string) => void;
  onOpenRoutes: () => void;
  onOpenDns: () => void;
  onOpenEnvironment: (id: string) => void;
  onOpenEvents: () => void;
  onOpenSubject: (subject: PlatformEvent["subject"]) => void;
  onDeploy: () => void;
  onNewDatabase: () => void;
  onNewMachine: () => void;
}) {
  const { events } = useEvents();
  const { capabilities } = useNativeCapabilities();
  const records = useQuery({ ...dnsRecordsQuery, refetchInterval: 15_000 }).data;
  const tally = tallies(apps, environments);
  const empty = tally.all.total === 0;
  const failed = needsAttention(apps, environments);
  const stoppedApps = apps.filter((app) => isApplication(app) && app.status === "stopped").length;
  const open = (workload: Workload) => workload.kind === "machine" ? onOpenEnvironment(workload.id) : onOpenApp(workload.id);

  const totals = hostTotals(metrics);
  const platform = metrics?.platform ?? [];
  const interval = metrics?.interval_seconds ?? 0;
  const latest = platform[platform.length - 1];
  const window = platform.length > 1 ? `Last ${formatWindow((platform.length - 1) * interval)}` : null;
  const routes = apps.reduce((sum, app) => sum + routesOf(app).length, 0);
  const errors = errorRate(platform);
  const cores = metrics?.host_cpus ?? 0;
  const top = topWorkloads(apps, environments, metrics);
  const maxCpu = Math.max(1, ...top.map((row) => row.cpu ?? 0));
  const span = Math.max(0, ...top.map((row) => (row.samples?.length ?? 1) - 1)) * interval;
  const trend = span > 0 ? `Last ${formatWindow(span)}` : "Trend";

  return (
    <>
      <PageHeader actions={ready ? <CreateResource onDeploy={onDeploy} onCreateMachine={onNewMachine} onCreateDatabase={onNewDatabase} /> : undefined}>
        <PageHeaderTitle>Overview</PageHeaderTitle>
        {ready ? <PageHeaderDescription>
          {empty ? "Nothing runs on this Host yet." : `${domain ? `${domain} · ` : ""}${countOf(tally.application.total, "app")}, ${countOf(tally.database.total, "database")}, ${countOf(tally.machine.total, "machine")}`}
        </PageHeaderDescription> : null}
      </PageHeader>

      {!ready ? (
        <Card><CardContent><Skeleton /></CardContent></Card>
      ) : <>
        {failed.length ? (
          <Card className="needs-attention">
            <CardContent className="attention-compact">
              <div className="attention-head">
                <span className="row attention-title"><Icon name="alert" /><strong>Needs attention</strong></span>
                <Badge variant="danger">{failed.length} failed</Badge>
              </div>
              <ul className="attention-list">
                {failed.map((one) => (
                  <li key={`${one.kind}-${one.id}`}>
                    <StatusBadge tone="danger">Failed</StatusBadge>
                    <div className="attention-what">
                      <span className="attention-name">
                        <strong>{one.name}</strong> <span className="muted">{KIND_NAME[one.kind]}</span>
                      </span>
                      {one.summary ? <p title={one.summary}>{one.summary}</p> : null}
                    </div>
                    <Button size="sm" variant="ghost" aria-label={`Open ${KIND_NAME[one.kind].toLowerCase()} ${one.name}`} onClick={() => open(one)}>
                      Open
                    </Button>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ) : null}

        {empty ? (
          <Card>
            <CardContent>
              <EmptyState variant="first-run">
                <EmptyStateTitle>Deploy the first workload</EmptyStateTitle>
                <EmptyStateDescription>An application, a database or a machine. The Overview fills in when something runs.</EmptyStateDescription>
                <EmptyStateActions>
                  <Button variant="primary" onClick={onDeploy}>Deploy application</Button>
                  <Button onClick={onNewDatabase}>Create database</Button>
                </EmptyStateActions>
              </EmptyState>
            </CardContent>
          </Card>
        ) : null}

        <Card className="layout-stats">
          <Stat>
            <StatHeader>
              <StatLabel>Workloads</StatLabel>
              {failed.length ? <Dot variant="danger" /> : null}
            </StatHeader>
            <StatValue className="num">{empty ? "0" : `${tally.all.running}/${tally.all.total}`}</StatValue>
            <StatFoot>
              {empty ? "No apps, databases or machines" : (
                <span className="stat-foot-links">
                  <span>{tally.application.running}/{tally.application.total} apps · {tally.database.running}/{tally.database.total} DBs · {tally.machine.running}/{tally.machine.total} VMs</span>
                  {failed.length > 0 ? (() => {
                    const failedApp = failed.some((item) => item.kind === "application");
                    const failedDb = !failedApp && failed.some((item) => item.kind === "database");
                    const href = failedApp
                      ? "/console/#apps?status=failed"
                      : failedDb
                        ? "/console/#databases?status=failed"
                        : "/console/#machines?status=failed";
                    const openFailed = () => {
                      if (failedApp) onOpenApps("failed");
                      else if (failedDb) onOpenDatabases("failed");
                      else onOpenMachines("failed");
                    };
                    return (
                      <a className="stat-link stat-link-danger" href={href} onClick={(event) => {
                        if (!plainClick(event)) return;
                        event.preventDefault();
                        openFailed();
                      }}>{failed.length} failed <Icon name="external" size="sm" /></a>
                    );
                  })() : stoppedApps > 0 ? (
                    <a className="stat-link" href="/console/#apps?status=stopped" onClick={(event) => {
                      if (!plainClick(event)) return;
                      event.preventDefault();
                      onOpenApps("stopped");
                    }}>{stoppedApps} stopped <Icon name="external" size="sm" /></a>
                  ) : (
                    <a className="stat-link" href="/console/#apps" onClick={(event) => {
                      if (!plainClick(event)) return;
                      event.preventDefault();
                      onOpenApps();
                    }}>All apps <Icon name="external" size="sm" /></a>
                  )}
                </span>
              )}
            </StatFoot>
          </Stat>
          <Stat>
            <StatHeader><StatLabel>Host load</StatLabel></StatHeader>
            <div className="stack-sm">
              <Meter label="CPU" value={totals && cores ? Math.min(100, totals.cpu / cores) : null}
                valueText={totals && cores ? `${(totals.cpu / cores).toFixed(0)}% of ${countOf(cores, "core")}` : "—"} />
              <Meter label="Memory" value={totals?.memoryLimit ? Math.min(100, (totals.memory / totals.memoryLimit) * 100) : null}
                valueText={!totals ? "—" : totals.memoryLimit ? `${formatBytes(totals.memory)} of ${formatBytes(totals.memoryLimit)}` : formatBytes(totals.memory)} />
            </div>
          </Stat>
          <Stat>
            <StatHeader><StatLabel>Proxy traffic</StatLabel></StatHeader>
            <StatValue className="num">{latest ? perMinute(latest.proxy_requests, interval) : "—"} <small className="muted">req/min</small></StatValue>
            {window ? <Sparkline values={platform.map((sample) => sample.proxy_requests)} height={28} label={`Proxy requests. ${window}`} /> : null}
            <StatFoot>
              <a className="stat-link" href="/console/#routes" onClick={(event) => {
                if (!plainClick(event)) return;
                event.preventDefault();
                onOpenRoutes();
              }}>{routes ? countOf(routes, "route") : "Manage routes"} <Icon name="external" size="sm" /></a>
              {errors === null ? null : ` · ${errors.toFixed(1)}% errors`}
            </StatFoot>
          </Stat>
          <Stat>
            <StatHeader><StatLabel>DNS queries</StatLabel></StatHeader>
            <StatValue className="num">{latest ? perMinute(latest.dns_queries, interval) : "—"} <small className="muted">q/min</small></StatValue>
            {window ? <Sparkline values={platform.map((sample) => sample.dns_queries)} height={28} label={`DNS queries. ${window}`} /> : null}
            <StatFoot>
              <a className="stat-link" href="/console/#dns" onClick={(event) => {
                if (!plainClick(event)) return;
                event.preventDefault();
                onOpenDns();
              }}>{records ? (records.length ? countOf(records.length, "record") : "Configure DNS") : window ?? "Configure DNS"} <Icon name="external" size="sm" /></a>
            </StatFoot>
          </Stat>
        </Card>

        {empty ? null : (
          <section className="overview-panes" aria-label="Host overview">
            <article className="overview-pane">
              <div className="grid-pane-head">
                <h3 className="grid-pane-title t-h3">Workloads</h3>
                <div className="grid-pane-actions">
                  <Button size="sm" variant="ghost" asChild>
                    <a href="/console/#apps" onClick={(event) => {
                      if (!plainClick(event)) return;
                      event.preventDefault();
                      onOpenApps();
                    }}>All apps</a>
                  </Button>
                </div>
              </div>
              <TableFrame className="overview-table-frame" data-fill="false">
                <Table density="compact" className="overview-workloads-table" aria-label="Top workloads by resource use">
                  <TableHeader><TableRow>
                    <TableHead scope="col" className="col-workload">Workload</TableHead>
                    <TableHead scope="col" className="col-status">Status</TableHead>
                    <TableHead scope="col" className="num col-cpu">CPU</TableHead>
                    <TableHead scope="col" className="num wide-only col-mem">Memory</TableHead>
                    <TableHead scope="col" className="num spark-col">{trend}</TableHead>
                  </TableRow></TableHeader>
                  <TableBody>
                    {top.map((row) => {
                      const unmeasured = row.native && capabilities?.metrics === false;
                      const cpuRatio = row.cpu !== null ? Math.min(100, Math.max(4, (row.cpu / maxCpu) * 100)) : 0;
                      return (
                        <TableRow key={`${row.kind}-${row.id}`} className="row-link" onClick={(event) => {
                          if ((event.target as Element).closest("a, button")) return;
                          open(row);
                        }}>
                          <TableCell className="col-workload">
                            <span className="workload-title-row">
                              <a className="fg workload-name" href={workloadHref(row)} onClick={(event) => {
                                if (!plainClick(event)) return;
                                event.preventDefault();
                                open(row);
                              }}><strong>{row.name}</strong></a>
                              <Badge variant="neutral">{KIND_SHORT[row.kind]}</Badge>
                              {row.hostname ? (
                                <a className="workload-ext muted" href={`https://${row.hostname}`} target="_blank" rel="noreferrer" aria-label={`Open ${row.hostname}`} title={`Open https://${row.hostname}`}>
                                  <Icon name="external" size="sm" />
                                </a>
                              ) : null}
                            </span>
                          </TableCell>
                          <TableCell className="col-status"><StatusBadge tone={statusTone(row.status)}>{statusLabel(row.status)}</StatusBadge></TableCell>
                          <TableCell className="num col-cpu" title={unmeasured ? "This Host has no resource controls for native processes" : undefined}>
                            {row.cpu === null ? <span className="muted">—</span> : (
                              <span className="cpu-meter-cell">
                                <span>{row.cpu.toFixed(1)}%</span>
                                <span className="cpu-bar" aria-hidden="true"><span style={{ width: `${cpuRatio}%` }} /></span>
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="num wide-only col-mem" title={unmeasured ? "This Host has no resource controls for native processes" : undefined}>
                            {row.memory === null ? <span className="muted">—</span> : formatBytes(row.memory)}
                          </TableCell>
                          <TableCell className="num spark-col">
                            {row.samples && row.samples.length > 1
                              ? <Sparkline values={row.samples.map((sample) => sample.cpu_percent)} height={20} label={`${row.name} CPU. ${trend}`} />
                              : <span className="muted">—</span>}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                <div className="table-footer">
                  <span>{top.length} of {countOf(tally.all.total, "workload")}</span>
                </div>
              </TableFrame>
            </article>
            <article className="overview-pane">
              <div className="grid-pane-head">
                <h3 className="grid-pane-title t-h3">Recent activity</h3>
                <div className="grid-pane-actions">
                  <Button size="sm" variant="ghost" asChild>
                    <a href="/console/#events" onClick={(event) => {
                      if (!plainClick(event)) return;
                      event.preventDefault();
                      onOpenEvents();
                    }}>All events</a>
                  </Button>
                </div>
              </div>
              <Card className="overview-activity-card"><CardContent>
                <RecentActivity events={events} machines={environments} onOpenMachine={onOpenEnvironment} onOpenSubject={onOpenSubject} />
              </CardContent></Card>
            </article>
          </section>
        )}
      </>}
    </>
  );
}

function RecentActivity({ events, machines, onOpenMachine, onOpenSubject }: {
  events: PlatformEvent[];
  machines: Environment[];
  onOpenMachine: (id: string) => void;
  onOpenSubject: (subject: PlatformEvent["subject"]) => void;
}) {
  const running = machines.filter((one) => one.operation?.status === "running");
  const sorted = events
    .filter((event) => !(event.status === "running" && event.subject.kind === "virtual-machine" && running.some((one) => one.id === event.subject.id)))
    .sort((a, b) => Date.parse(eventUpdatedAt(b)) - Date.parse(eventUpdatedAt(a)));
  const recent = groupRecentEvents(sorted, Math.max(0, 6 - running.length));

  if (!running.length && !recent.length) return <p className="muted">No activity yet.</p>;

  return (
    <ul className="activity-list">
      {running.map((one) => {
        const operation = one.operation!;
        const title = TITLES[operation.action] ?? operation.action;
        return (
          <li key={`machine-${one.id}`}>
            <Dot variant="success" pulse />
            <div>
              <div className="between">
                <span><a className="fg" href={`/console/#virtual-machine-${one.id}`} onClick={(event) => {
                  if (!plainClick(event)) return;
                  event.preventDefault();
                  onOpenMachine(one.id);
                }}><strong>{one.config.name}</strong></a> {title}</span>
                <span className="muted">now</span>
              </div>
              <StepBar label={title} steps={barSteps(operation.action, operation.step)} />
              <span className="muted">{phase(operation.action, operation.step)}</span>
            </div>
          </li>
        );
      })}
      {recent.map(({ event, count }) => {
        const href = eventSubjectHref(event.subject);
        const at = eventUpdatedAt(event);
        const active = event.status === "running" || event.status === "pending";
        const stages = event.progress?.stages ?? [];
        const detail = eventSummaryText(event);
        return (
          <li key={event.id}>
            <Dot variant={event.status === "failed" ? "danger" : active ? "success" : "neutral"} pulse={active} />
            <div>
              <div className="between">
                <span>
                  {eventActionLabel(event)}{" "}
                  {href ? <a className="fg" href={href} onClick={(click) => {
                    if (!plainClick(click)) return;
                    click.preventDefault();
                    onOpenSubject(event.subject);
                  }}><strong>{event.subject.name}</strong></a> : <strong>{event.subject.name}</strong>}
                  {event.status === "failed" ? " failed" : ""}
                  {count > 1 ? <span className="activity-repeat mono muted"> ×{count}</span> : null}
                </span>
                <span className="muted activity-when" title={new Date(at).toLocaleString()}>{active ? "now" : formatAgo(at)}</span>
              </div>
              {active && stages.length ? <StepBar label={eventActionLabel(event)}
                steps={stages.map((stage) => ({ key: stage.id, label: stage.label, state: STAGE_STATE[stage.status] }))} /> : null}
              {detail ? <span className="muted activity-detail" title={detail}>{detail}</span> : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
