import { useEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import {
  Badge, Button, Card, CardContent,
  Drawer, DrawerBody, DrawerClose, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle,
  EmptyState, EmptyStateDescription, EmptyStateTitle,
  PageHeader, PageHeaderTitle,
  Pagination, PaginationEllipsis, PaginationNext, PaginationPage, PaginationPrevious,
  RadioGroup, RadioGroupItem, Search,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
  Skeleton, Spinner, StatusBadge,
} from "@momoi-labs/kiso-react";

import { Changes } from "../components/Changes.js";
import { Icon } from "../components/Icon.js";
import { copyText } from "../lib/clipboard.js";
import { eventSummaryText } from "../lib/overview.js";
import {
  eventActionLabel, eventSource, eventStatusLabel, eventSubjectHref,
  eventSubjectKindLabel, eventUpdatedAt, filterEvents, matchesEventDateRange, pageItems, runStages,
} from "../lib/platformEvents.js";
import type { EventDateRange, PlatformEvent } from "../lib/platformEvents.js";
import { useEvents } from "../lib/useEvents.js";
import "./events.css";

const PAGE_SIZE = 25;
const dayFormat = new Intl.DateTimeFormat(undefined, { day: "2-digit", month: "short", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

const rangeOptions: { value: EventDateRange; label: string }[] = [
  { value: "all", label: "All time" },
  { value: "today", label: "Today" },
  { value: "3d", label: "Last 3 days" },
  { value: "7d", label: "Last 7 days" },
  { value: "older", label: "Older" },
];

const statusTone: Record<PlatformEvent["status"], "success" | "danger" | "neutral"> = {
  completed: "success",
  failed: "danger",
  running: "success",
  pending: "neutral",
};

function dayKey(value: string): string {
  const date = new Date(value);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function dayHeading(value: string): string {
  const date = new Date(value);
  const now = new Date();
  const formatted = dayFormat.format(date);
  if (dayKey(value) === dayKey(now.toISOString())) return `Today · ${formatted}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(value) === dayKey(yesterday.toISOString())) return `Yesterday · ${formatted}`;
  return formatted;
}

function groupByDay(rows: readonly PlatformEvent[]): { key: string; label: string; items: PlatformEvent[] }[] {
  const groups: { key: string; label: string; items: PlatformEvent[] }[] = [];
  for (const event of rows) {
    const at = eventUpdatedAt(event);
    const key = dayKey(at);
    const prev = groups[groups.length - 1];
    if (prev && prev.key === key) prev.items.push(event);
    else groups.push({ key, label: dayHeading(at), items: [event] });
  }
  return groups;
}

function formatDuration(startedAt?: string | null, finishedAt?: string | null): string | null {
  if (!startedAt || !finishedAt) return null;
  const ms = Date.parse(finishedAt) - Date.parse(startedAt);
  if (Number.isNaN(ms) || ms < 0) return null;
  if (ms < 1000) return "< 1s";
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const mins = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return rem ? `${mins}m ${rem}s` : `${mins}m`;
}

type TimelineStep = {
  key: string;
  label: string;
  time: string;
  state: "done" | "err" | "active" | "pending";
};

const timelineStateLabel: Record<TimelineStep["state"], string> = {
  done: "Completed",
  err: "Failed",
  active: "Running",
  pending: "Waiting",
};

function timelineSteps(event: PlatformEvent): TimelineStep[] {
  if (event.progress?.stages?.length) {
    return runStages(event, eventActionLabel(event)).map((stage) => ({
      key: stage.id,
      label: stage.label,
      time: timeFormat.format(new Date(stage.finishedAt ?? stage.startedAt)),
      state: stage.status === "completed"
        ? "done"
        : stage.status === "failed"
          ? "err"
          : stage.status === "running"
            ? "active"
            : "pending",
    }));
  }

  const actor = event.apiName?.trim() || "system";
  const steps: TimelineStep[] = [
    {
      key: "queued",
      label: `Requested by ${actor}`,
      time: timeFormat.format(new Date(event.occurredAt)),
      state: "done",
    },
  ];
  if (event.startedAt && event.startedAt !== event.occurredAt) {
    steps.push({
      key: "started",
      label: "Started execution",
      time: timeFormat.format(new Date(event.startedAt)),
      state: "done",
    });
  }
  const endAt = event.finishedAt ?? eventUpdatedAt(event);
  if (event.status === "failed") {
    steps.push({
      key: "failed",
      label: event.description && event.description !== "Action failed." ? event.description : "Failed",
      time: timeFormat.format(new Date(endAt)),
      state: "err",
    });
  } else if (event.status === "completed") {
    steps.push({
      key: "completed",
      label: "Completed",
      time: timeFormat.format(new Date(endAt)),
      state: "done",
    });
  } else if (event.status === "running") {
    steps.push({
      key: "running",
      label: "In progress…",
      time: timeFormat.format(new Date(endAt)),
      state: "active",
    });
  } else {
    steps.push({
      key: "pending",
      label: "Waiting to start",
      time: timeFormat.format(new Date(endAt)),
      state: "pending",
    });
  }
  return steps;
}

function Timestamp({ value }: { value: string }) {
  const at = new Date(value);
  return <time dateTime={value}>{dayFormat.format(at)} {timeFormat.format(at)}</time>;
}

function StatusGlyph({ status }: { status: PlatformEvent["status"] }) {
  const label = eventStatusLabel(status);
  if (status === "running") return <Spinner size="sm" label={label} className="events-glyph" />;
  return <span className={`events-glyph events-glyph-${status}`} role="img" aria-label={label} title={label}>
    <Icon name={status === "completed" ? "check" : status === "failed" ? "x-circle" : "clock"} />
  </span>;
}

export function EventsPage({ onOpenSubject }: { onOpenSubject: (subject: PlatformEvent["subject"]) => void }) {
  const { events, loading, error, reload } = useEvents();
  return <Events events={events} onOpenSubject={onOpenSubject} loading={loading} error={error} onRetry={reload} />;
}

export function Events({ events, onOpenSubject, loading = false, error = null, onRetry }: {
  events: readonly PlatformEvent[];
  onOpenSubject: (subject: PlatformEvent["subject"]) => void;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [range, setRange] = useState<EventDateRange>("all");
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<{ key: "error" | "id"; status: "copied" | "failed" } | null>(null);
  const copyTimer = useRef<number | undefined>(undefined);
  const openerRef = useRef<HTMLElement | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const inRange = events.filter((event) => matchesEventDateRange(eventUpdatedAt(event), range));
  const counts = {
    all: inRange.length,
    completed: inRange.filter((event) => event.status === "completed").length,
    running: inRange.filter((event) => event.status === "running" || event.status === "pending").length,
    failed: inRange.filter((event) => event.status === "failed").length,
  };

  const matching = status === "running"
    ? filterEvents(events, query, "all", range).filter((event) => event.status === "running" || event.status === "pending")
    : filterEvents(events, query, status, range);
  const pages = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const from = (current - 1) * PAGE_SIZE;
  const rows = matching.slice(from, from + PAGE_SIZE);
  const groups = groupByDay(rows);
  const selected = selectedId ? events.find((event) => event.id === selectedId) ?? null : null;
  const filtered = query.trim() !== "" || status !== "all" || range !== "all";

  useEffect(() => {
    if ((scroller.current?.getBoundingClientRect().top ?? 0) < 0) scroller.current?.scrollIntoView({ block: "start" });
  }, [current]);

  const turnTo = (next: number) => { setPage(next); setSelectedId(null); };
  const resetFilters = () => { setQuery(""); setStatus("all"); setRange("all"); turnTo(1); };

  function openEvent(id: string, opener: HTMLElement | null) {
    openerRef.current = opener;
    setCopyFeedback(null);
    setSelectedId(id);
  }

  function copyWithFeedback(key: "error" | "id", text: string) {
    void copyText(text).then((ok) => {
      setCopyFeedback({ key, status: ok ? "copied" : "failed" });
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopyFeedback(null), ok ? 1500 : 3000);
    });
  }

  const resourceLink = (event: MouseEvent<HTMLAnchorElement>, subject: PlatformEvent["subject"]) => {
    event.stopPropagation();
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setSelectedId(null);
    onOpenSubject(subject);
  };
  const subjectLink = (subject: PlatformEvent["subject"]) => {
    const href = eventSubjectHref(subject);
    return href ? <a className="events-subject" href={href} onClick={event => resourceLink(event, subject)}>
      {subject.service ?? subject.name}
    </a> : <span className="events-subject-plain" title="This resource is no longer available">{subject.service ?? subject.name}</span>;
  };

  const statusOptions = [
    ["all", "All", counts.all],
    ["completed", "Done", counts.completed],
    ["running", "Active", counts.running],
    ["failed", "Failed", counts.failed],
  ] as const;

  const selectedHref = selected ? eventSubjectHref(selected.subject) : null;
  const selectedTargetName = selected ? (selected.subject.service ?? selected.subject.name) : "";
  const selectedDuration = selected ? formatDuration(selected.startedAt, selected.finishedAt) : null;
  const selectedSteps = selected ? timelineSteps(selected) : [];
  const selectedErrorText = selected?.error
    ? [selected.error.error, ...(selected.error.caused_by ?? [])].join("\nCaused by: ")
    : "";

  return <>
    <PageHeader>
      <PageHeaderTitle>Events</PageHeaderTitle>
    </PageHeader>
    {error && <div className="events-error" role="alert"><span>{error}</span>{onRetry && <Button size="sm" onClick={onRetry}>Retry</Button>}</div>}
    {!events.length && !loading && !error ? (
      <Card data-width="full"><CardContent><EmptyState variant="informational">
        <EmptyStateTitle>No events yet</EmptyStateTitle>
        <EmptyStateDescription>Service and virtual machine activity will appear here.</EmptyStateDescription>
      </EmptyState></CardContent></Card>
    ) : (
      <div className="events-list" ref={scroller}>
        <div className="list-filters events-filters">
          <Search aria-label="Filter by service" placeholder="Search services or virtual machines…"
            value={query} onChange={event => { setQuery(event.target.value); turnTo(1); }} />
          <Select value={range} onValueChange={(next) => { setRange(next as EventDateRange); turnTo(1); }}>
            <SelectTrigger aria-label="Filter by date range" className="events-range-select">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {rangeOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="status-filter">
            <RadioGroup variant="segmented" label={<span className="offscreen">Filter event status</span>} value={status} onValueChange={value => { setStatus(value); turnTo(1); }}>
              {statusOptions.map(([option, text, count]) => (
                <RadioGroupItem
                  key={option}
                  value={option}
                  label={
                    <span className="status-filter-option">
                      <span>{text}</span>
                      <span className={`status-filter-count num${option === "failed" && count > 0 ? " is-danger" : ""}`}>{count}</span>
                    </span>
                  }
                />
              ))}
            </RadioGroup>
          </div>
        </div>

        {loading && !rows.length ? (
          <Card className="settings-group events-day-card">
            <div className="events-feed-loading">
              {[0, 1, 2, 3].map((row) => <Skeleton key={row} />)}
            </div>
          </Card>
        ) : !rows.length ? (
          <Card className="settings-group events-day-card">
            <div className="events-feed-empty filter-empty-row">
              <span>{error ? "Could not load events." : "No events match your filters."}</span>
              {!error && filtered ? <Button size="sm" variant="ghost" onClick={resetFilters}>Reset filters</Button> : null}
            </div>
          </Card>
        ) : (
          <div className="events-day-sections">
            {groups.map((group) => (
              <section key={group.key} className="events-day-section" aria-labelledby={`events-day-${group.key}`}>
                <h2 id={`events-day-${group.key}`} className="settings-section-title">{group.label}</h2>
                <Card className="settings-group events-day-card" role="list" aria-labelledby={`events-day-${group.key}`}>
                  {group.items.map((event) => {
                    const at = eventUpdatedAt(event);
                    const isSelected = selected?.id === event.id;
                    const summary = event.status === "failed"
                      ? (event.error?.error ?? (event.description || null))
                      : eventSummaryText(event);
                    return (
                      <div
                        key={event.id}
                        role="listitem"
                        data-state={isSelected ? "selected" : undefined}
                        className={`events-feed-row events-feed-row-${event.status}`}
                        onClick={(click) => {
                          if (click.target instanceof Element && click.target.closest("a")) return;
                          const btn = click.currentTarget.querySelector<HTMLElement>(".events-action");
                          openEvent(event.id, btn);
                        }}
                      >
                        <StatusGlyph status={event.status} />
                        <div className="events-feed-main">
                          <div className="events-feed-headline">
                            <button
                              type="button"
                              className="events-action"
                              aria-haspopup="dialog"
                              aria-expanded={isSelected}
                              onClick={(click) => {
                                click.stopPropagation();
                                openEvent(event.id, click.currentTarget);
                              }}
                            >
                              {eventActionLabel(event)}
                            </button>
                            {subjectLink(event.subject)}
                            <span className="events-kind muted">{eventSubjectKindLabel(event.subject)}</span>
                          </div>
                          {summary ? (
                            <span
                              className={event.status === "failed" ? "events-feed-err" : "events-feed-desc"}
                              title={summary}
                            >
                              {summary}
                            </span>
                          ) : null}
                        </div>
                        <div className="events-feed-meta">
                          <Actor event={event} pill />
                          <time className="mono num muted events-feed-time" dateTime={at} title={`${dayFormat.format(new Date(at))} ${timeFormat.format(new Date(at))}`}>
                            {timeFormat.format(new Date(at))}
                          </time>
                        </div>
                      </div>
                    );
                  })}
                </Card>
              </section>
            ))}
          </div>
        )}

        <div className="events-footer">
          <span role="status" className="muted t-label num">
            {matching.length ? `${from + 1}–${from + rows.length} of ${matching.length}` : "0"} {matching.length === 1 ? "event" : "events"}{filtered ? ` · ${events.length} in total` : ""}
          </span>
          <div className="row">
            {filtered && rows.length > 0 ? <Button size="sm" variant="ghost" onClick={resetFilters}>Reset filters</Button> : null}
            {pages > 1 && <Pagination aria-label="Event pages">
              <PaginationPrevious disabled={current === 1} onClick={() => turnTo(current - 1)} />
              {pageItems(current, pages).map((item, index) => item === "gap"
                ? <PaginationEllipsis key={`gap-${index}`} />
                : <PaginationPage key={item} active={item === current} aria-current={item === current ? "page" : undefined} onClick={() => turnTo(item)}>{item}</PaginationPage>)}
              <PaginationNext disabled={current === pages} onClick={() => turnTo(current + 1)} />
            </Pagination>}
          </div>
        </div>
      </div>
    )}

    <Drawer open={selected !== null} onOpenChange={(open) => { if (!open) { setSelectedId(null); setCopyFeedback(null); } }}>
      {selected ? (
        <DrawerContent
          placement="side"
          className="events-drawer"
          onCloseAutoFocus={(event) => {
            const opener = openerRef.current;
            if (opener && opener.isConnected) {
              event.preventDefault();
              opener.focus();
            }
          }}
        >
          <DrawerHeader>
            <div className="events-drawer-head">
              <DrawerTitle>{eventActionLabel(selected)}</DrawerTitle>
              <DrawerClose asChild>
                <Button size="sm" variant="ghost" aria-label="Close event details">
                  <Icon name="x" />
                </Button>
              </DrawerClose>
            </div>
            <DrawerDescription className="events-drawer-sub">
              <StatusBadge tone={statusTone[selected.status]} pulse={selected.status === "running"}>{eventStatusLabel(selected.status)}</StatusBadge>
              <span aria-hidden="true">·</span>
              {subjectLink(selected.subject)}
              <span aria-hidden="true">·</span>
              <span className="mono num"><Timestamp value={eventUpdatedAt(selected)} /></span>
            </DrawerDescription>
          </DrawerHeader>

          <DrawerBody className="events-drawer-body">
            <section className="events-drawer-section" aria-label="Execution">
              <h3 className="events-drawer-label">Execution</h3>
              <ol className="events-timeline">
                {selectedSteps.map((step) => (
                  <li key={step.key} className={`events-timeline-step events-timeline-${step.state}`}>
                    <span className="events-timeline-text">
                      <span className="offscreen">{timelineStateLabel[step.state]}: </span>
                      {step.label}
                    </span>
                    <span className="mono num muted events-timeline-time">{step.time}</span>
                  </li>
                ))}
              </ol>
            </section>

            {selected.error ? (
              <section className="events-drawer-section" aria-label="Error details">
                <div className="events-error-card">
                  <div className="events-error-head">
                    <span className="events-error-title">
                      <Icon name="alert" size="sm" />
                      <span>Failure</span>
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="events-copy-btn"
                      onClick={() => copyWithFeedback("error", selectedErrorText)}
                    >
                      {copyFeedback?.key === "error"
                        ? copyFeedback.status === "copied" ? "Copied" : "Copy failed"
                        : "Copy error"}
                    </Button>
                  </div>
                  <div className="events-error-body">
                    <p className="events-error-msg">{selected.error.error}</p>
                    {selected.error.caused_by?.length ? (
                      <div className="events-error-causes">
                        {selected.error.caused_by.map((cause, idx) => (
                          <div key={idx} className="mono events-error-cause">Cause: {cause}</div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
              </section>
            ) : null}

            {selected.changes?.length ? (
              <section className="events-drawer-section" aria-label="Changes">
                <h3 className="events-drawer-label">Changes</h3>
                <Changes changes={selected.changes} />
              </section>
            ) : !selected.error && selected.description && selected.description !== "Action completed." ? (
              <section className="events-drawer-section" aria-label="Summary">
                <div className="events-summary-card">
                  <Icon name="check" size="sm" className="events-glyph-completed" />
                  <span>{selected.description}</span>
                </div>
              </section>
            ) : null}

            <section className="events-drawer-section" aria-label="Metadata">
              <h3 className="events-drawer-label">Metadata</h3>
              <Card className="settings-group events-meta-card">
                <div className="events-meta-row">
                  <span className="events-meta-key">Target</span>
                  <span className="events-meta-val">
                    {subjectLink(selected.subject)}
                    <span className="muted"> ({eventSubjectKindLabel(selected.subject)})</span>
                  </span>
                </div>
                <div className="events-meta-row">
                  <span className="events-meta-key">Actor</span>
                  <span className="events-meta-val"><Actor event={selected} pill /></span>
                </div>
                {selected.tool ? (
                  <div className="events-meta-row">
                    <span className="events-meta-key">MCP tool</span>
                    <span className="events-meta-val mono">{selected.tool}</span>
                  </div>
                ) : null}
                {selectedDuration ? (
                  <div className="events-meta-row">
                    <span className="events-meta-key">Duration</span>
                    <span className="events-meta-val mono num">{selectedDuration}</span>
                  </div>
                ) : null}
                <div className="events-meta-row">
                  <span className="events-meta-key">Updated</span>
                  <span className="events-meta-val mono num"><Timestamp value={eventUpdatedAt(selected)} /></span>
                </div>
                <div className="events-meta-row">
                  <span className="events-meta-key">Event ID</span>
                  <span className="events-meta-val events-id-val">
                    <span className="mono muted" title={selected.id}>
                      {selected.id.length > 18 ? `${selected.id.slice(0, 18)}…` : selected.id}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="events-copy-btn"
                      onClick={() => copyWithFeedback("id", selected.id)}
                    >
                      {copyFeedback?.key === "id"
                        ? copyFeedback.status === "copied" ? "Copied" : "Copy failed"
                        : "Copy"}
                    </Button>
                  </span>
                </div>
              </Card>
            </section>
            <span className="offscreen" role="status">
              {copyFeedback ? (copyFeedback.status === "copied" ? "Copied to clipboard." : "Could not copy to clipboard.") : ""}
            </span>
          </DrawerBody>

          <DrawerFooter>
            <div className="events-drawer-footer">
              <DrawerClose asChild>
                <Button size="sm">Close</Button>
              </DrawerClose>
              {selectedHref ? (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    const target = selected.subject;
                    setSelectedId(null);
                    onOpenSubject(target);
                  }}
                >
                  Open {selectedTargetName}
                  <Icon name="external" size="sm" />
                </Button>
              ) : null}
            </div>
          </DrawerFooter>
        </DrawerContent>
      ) : null}
    </Drawer>
  </>;
}

function Actor({ event, pill = false }: { event: PlatformEvent; pill?: boolean }) {
  const source = eventSource(event);
  return <span className="row-wrap">
    <span className={pill ? "events-actor-pill mono" : `mono${event.apiName ? "" : " muted"}`}>{event.apiName?.trim() || "system"}</span>
    {source ? <Badge variant="neutral">{source}</Badge> : null}
  </span>;
}
