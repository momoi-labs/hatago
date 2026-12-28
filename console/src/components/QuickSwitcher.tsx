import { useEffect, useState } from "react";
import {
  CommandPalette,
  CommandPaletteEmpty,
  CommandPaletteGroup,
  CommandPaletteInput,
  CommandPaletteItem,
  CommandPaletteList,
  StatusBadge,
} from "@momoi-labs/kiso-react";

import { isApplication, machineFailed } from "../lib/overview.js";
import { settingsSections } from "../lib/settingsSections.js";
import { statusLabel, statusTone } from "../lib/status.js";
import { useTheme } from "../lib/theme.js";
import type { App, Environment } from "../lib/types.js";
import type { View } from "../lib/useView.js";
import { Icon, type IconName } from "./Icon.js";

export function QuickSwitcher({
  open,
  onOpenChange,
  apps,
  environments,
  manageHost,
  onNavigate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  apps: App[];
  environments: Environment[];
  manageHost: boolean;
  onNavigate: (view: View) => void;
}) {
  const [query, setQuery] = useState("");
  const [, setTheme] = useTheme();

  useEffect(() => {
    if (open) setQuery("");
  }, [open]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !event.altKey) {
        if (event.ctrlKey && !event.metaKey && event.target instanceof Element && event.target.closest(".xterm")) {
          return;
        }
        event.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  const changeOpen = (next: boolean) => {
    if (!next) setQuery("");
    onOpenChange(next);
  };

  const choose = (run: () => void) => {
    changeOpen(false);
    run();
  };

  const term = query.trim().toLowerCase();
  const matches = (...fields: (string | null | undefined)[]) =>
    !term || fields.some((field) => field?.toLowerCase().includes(term));

  const applications = apps.filter(isApplication).filter((app) => matches(app.name, app.hostname, app.status, "logs", "application"));
  const databases = apps.filter((app) => app.managed_postgres).filter((db) => matches(db.name, db.status, "postgres", "database"));
  const machines = environments.filter((one) => matches(one.config.name, one.state, "machine", "vm"));

  const allPages: { id: string; label: string; icon: IconName; view: View; keywords?: string }[] = [
    { id: "overview", label: "Overview", icon: "chart", view: { view: "overview", id: null }, keywords: "home dashboard" },
    { id: "apps", label: "Apps", icon: "layers", view: { view: "apps", id: null }, keywords: "applications workloads" },
    { id: "databases", label: "Databases", icon: "database", view: { view: "databases", id: null }, keywords: "postgres sql" },
    { id: "machines", label: "Machines", icon: "server", view: { view: "machines", id: null }, keywords: "virtual machines vm ssh" },
    { id: "images", label: "Images", icon: "box", view: { view: "custom-images", id: null }, keywords: "custom docker images" },
    { id: "routes", label: "Routes", icon: "route", view: { view: "routes", id: null }, keywords: "proxy redirects aliases domains" },
    { id: "dns", label: "DNS", icon: "globe", view: { view: "dns", id: null }, keywords: "records hostnames suffix" },
    { id: "events", label: "Events", icon: "history", view: { view: "events", id: null }, keywords: "audit tasks log" },
    ...(manageHost ? [{ id: "host", label: "Host", icon: "screen" as const, view: { view: "host", id: null } as View, keywords: "terminal screen" }] : []),
    { id: "settings", label: "Settings", icon: "gear", view: { view: "settings", id: "general" }, keywords: "preferences configuration" },
  ];
  const pages = allPages.filter((page) => matches(page.label, page.keywords));

  const settingHits = term
    ? settingsSections.flatMap((section) =>
      section.settings
        .filter((setting) => matches(setting.title, section.title, setting.id, setting.keywords))
        .map((setting) => ({
          id: `${section.id}/${setting.id}`,
          label: `${section.title} › ${setting.title}`,
          view: { view: "settings", id: `${section.id}/${setting.id}` } as View,
        })))
    : [];

  const allActions: { id: string; label: string; icon: IconName; keywords: string; run: () => void }[] = [
    { id: "deploy", label: "Deploy application", icon: "plus", keywords: "new create app container git", run: () => onNavigate({ view: "new", id: null }) },
    { id: "new-db", label: "New database", icon: "database", keywords: "create postgres", run: () => onNavigate({ view: "database-new", id: null }) },
    { id: "new-vm", label: "New virtual machine", icon: "server", keywords: "create vm machine", run: () => onNavigate({ view: "environment-new", id: null }) },
    { id: "theme-light", label: "Theme: Light", icon: "gear", keywords: "appearance color mode", run: () => setTheme("light") },
    { id: "theme-dark", label: "Theme: Dark", icon: "gear", keywords: "appearance color mode", run: () => setTheme("dark") },
    { id: "theme-system", label: "Theme: System", icon: "gear", keywords: "appearance auto color mode", run: () => setTheme("system") },
  ];
  const actions = allActions.filter((action) => matches(action.label, action.keywords));

  const total = applications.length + databases.length + machines.length + pages.length + settingHits.length + actions.length;

  return (
    <CommandPalette label="Quick switcher" open={open} onOpenChange={changeOpen}>
      <CommandPaletteInput
        aria-label="Search apps, pages, settings or actions"
        placeholder="Jump to an app, page, setting or action…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <CommandPaletteList>
        {applications.length > 0 ? (
          <CommandPaletteGroup heading="Applications">
            {applications.slice(0, 6).map((app) => (
              <CommandPaletteItem key={`app-${app.id}`} onSelect={() => choose(() => onNavigate({ view: "app", id: app.id }))}>
                <span className="quick-item">
                  <span className="quick-item-main">
                    <Icon name="layers" />
                    <strong>{app.name}</strong>
                    {app.hostname ? <span className="muted mono t-label">{app.hostname}</span> : null}
                  </span>
                  <StatusBadge tone={statusTone(app.status)}>{statusLabel(app.status)}</StatusBadge>
                </span>
              </CommandPaletteItem>
            ))}
            {term ? applications.slice(0, 2).map((app) => (
              <CommandPaletteItem key={`app-logs-${app.id}`} onSelect={() => choose(() => onNavigate({ view: "app", id: app.id, params: { tab: "logs" } }))}>
                <span className="quick-item">
                  <span className="quick-item-main">
                    <Icon name="logs" />
                    <span>{app.name}</span>
                    <span className="muted t-label">Logs</span>
                  </span>
                </span>
              </CommandPaletteItem>
            )) : null}
          </CommandPaletteGroup>
        ) : null}

        {databases.length > 0 ? (
          <CommandPaletteGroup heading="Databases">
            {databases.slice(0, 4).map((db) => (
              <CommandPaletteItem key={`db-${db.id}`} onSelect={() => choose(() => onNavigate({ view: "app", id: db.id }))}>
                <span className="quick-item">
                  <span className="quick-item-main">
                    <Icon name="database" />
                    <strong>{db.name}</strong>
                    <span className="muted t-label">PostgreSQL {db.managed_postgres?.major}</span>
                  </span>
                  <StatusBadge tone={statusTone(db.status)}>{statusLabel(db.status)}</StatusBadge>
                </span>
              </CommandPaletteItem>
            ))}
          </CommandPaletteGroup>
        ) : null}

        {machines.length > 0 ? (
          <CommandPaletteGroup heading="Machines">
            {machines.slice(0, 4).map((machine) => {
              const state = machineFailed(machine) ? "failed" : machine.state;
              return (
                <CommandPaletteItem key={`vm-${machine.id}`} onSelect={() => choose(() => onNavigate({ view: "environments", id: machine.id }))}>
                  <span className="quick-item">
                    <span className="quick-item-main">
                      <Icon name="server" />
                      <strong>{machine.config.name}</strong>
                    </span>
                    <StatusBadge tone={statusTone(state)}>{statusLabel(state)}</StatusBadge>
                  </span>
                </CommandPaletteItem>
              );
            })}
          </CommandPaletteGroup>
        ) : null}

        {pages.length > 0 ? (
          <CommandPaletteGroup heading="Pages">
            {pages.map((page) => (
              <CommandPaletteItem key={`page-${page.id}`} onSelect={() => choose(() => onNavigate(page.view))}>
                <span className="quick-item-main"><Icon name={page.icon} /><span>{page.label}</span></span>
              </CommandPaletteItem>
            ))}
          </CommandPaletteGroup>
        ) : null}

        {settingHits.length > 0 ? (
          <CommandPaletteGroup heading="Settings">
            {settingHits.map((hit) => (
              <CommandPaletteItem key={`setting-${hit.id}`} onSelect={() => choose(() => onNavigate(hit.view))}>
                <span className="quick-item-main"><Icon name="gear" /><span>{hit.label}</span></span>
              </CommandPaletteItem>
            ))}
          </CommandPaletteGroup>
        ) : null}

        {actions.length > 0 ? (
          <CommandPaletteGroup heading="Actions">
            {actions.map((action) => (
              <CommandPaletteItem key={`act-${action.id}`} onSelect={() => choose(action.run)}>
                <span className="quick-item-main"><Icon name={action.icon} /><span>{action.label}</span></span>
              </CommandPaletteItem>
            ))}
          </CommandPaletteGroup>
        ) : null}

        {total === 0 ? <CommandPaletteEmpty>No matching workloads, pages or actions.</CommandPaletteEmpty> : null}
      </CommandPaletteList>
    </CommandPalette>
  );
}
