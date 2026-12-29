import { useEffect, useRef, useState, type ComponentType, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  EmptyStateActions,
  EmptyStateDescription,
  EmptyStateTitle,
  Search,
  SettingsDialogContent,
  SettingsFilterBar,
  SettingsRowActions,
  SettingsSplit,
} from "@momoi-labs/kiso-react";

import { GitConnectionsSettings } from "../components/GitConnections.js";
import { Icon } from "../components/Icon.js";
import { readJson } from "../lib/api.js";
import { useGitConnections } from "../lib/gitConnections.js";
import {
  apiKeysQuery,
  backupStorageQuery,
  maintenanceWindowQuery,
  settingsQuery,
} from "../lib/queries.js";
import {
  settingMatches,
  settingsPath,
  settingsSections,
  type SettingId,
} from "../lib/settingsSections.js";
import { useConsoleWidth } from "../lib/viewportWidth.js";
import type { AcmeSettings } from "../lib/types.js";
import { ApiKeys } from "./settings/ApiKeys.js";
import { Passkeys } from "./settings/Passkeys.js";
import { BackupStorage, MaintenanceWindow } from "./settings/Backups.js";
import { YourHost } from "./settings/DnsSetup.js";
import { ApplicationDefaults, AuditHistory, Display, HostAccess, NativeBuildLimits, SourceBuildTimeouts } from "./settings/General.js";
import { PublicCertificates } from "./settings/PublicCertificates.js";
import { ScheduledTasks } from "./settings/ScheduledTasks.js";

const cards: Record<SettingId, ComponentType<{ id: string }>> = {
  display: Display,
  applications: ApplicationDefaults,
  "native-build-limits": NativeBuildLimits,
  "build-timeouts": SourceBuildTimeouts,
  "audit-history": AuditHistory,
  "api-keys": ApiKeys,
  passkeys: Passkeys,
  host: HostAccess,
  "git-connections": GitConnectionsSettings,
  "your-host": YourHost,
  "public-certificates": PublicCertificates,
  "backup-storage": BackupStorage,
  "maintenance-window": MaintenanceWindow,
  "scheduled-tasks": ScheduledTasks,
};

type StateFilter = "all" | "changed";

const DEFAULT_NATIVE_LIMITS = {
  max_source_bytes: 16 * 1048576,
  max_files: 10000,
  max_input_bytes: 32 * 1048576,
};

const totalSettings = settingsSections.reduce((sum, section) => sum + section.settings.length, 0);

function revealTarget(id: string) {
  document.getElementById(id)?.scrollIntoView({ block: "start", behavior: "smooth" });
}

type ChangedSettingsState = {
  changed: Set<SettingId>;
  pending: boolean;
  incomplete: boolean;
};

export function useChangedSettings(enabled: boolean): ChangedSettingsState {
  const [consoleWidth] = useConsoleWidth();
  const settings = useQuery({ ...settingsQuery, enabled });
  const apiKeys = useQuery({ ...apiKeysQuery, enabled });
  const backupStorage = useQuery({ ...backupStorageQuery, enabled });
  const maintenanceWindow = useQuery({ ...maintenanceWindowQuery, enabled });
  const account = useQuery({
    queryKey: ["account"],
    queryFn: ({ signal }) => readJson<{ passkeys: unknown[] }>("/account", signal),
    enabled,
  });
  const acme = useQuery({
    queryKey: ["certificates", "acme"],
    queryFn: ({ signal }) => readJson<AcmeSettings | null>("/certificates/acme", signal),
    enabled,
  });
  const schedules = useQuery({
    queryKey: ["schedules"],
    queryFn: ({ signal }) => readJson<{ enabled: boolean; every: "day" | "week"; hour: number }[]>("/schedules", signal),
    enabled,
  });
  const { connections, loading: gitLoading, error: gitError } = useGitConnections();

  const queries = [settings, apiKeys, backupStorage, maintenanceWindow, account, acme, schedules];
  const pending = enabled && (queries.some((q) => q.isPending) || gitLoading);
  const incomplete = enabled && (queries.some((q) => q.isError) || Boolean(gitError));

  const changed = new Set<SettingId>();
  if (consoleWidth !== "auto") changed.add("display");
  if (settings.data) {
    if (settings.data.pullNewerImages.source !== "default" || settings.data.rewriteHost.source !== "default") {
      changed.add("applications");
    }
    const limits = settings.data.nativeBuildLimits;
    if (
      limits
      && (limits.max_source_bytes !== DEFAULT_NATIVE_LIMITS.max_source_bytes
        || limits.max_files !== DEFAULT_NATIVE_LIMITS.max_files
        || limits.max_input_bytes !== DEFAULT_NATIVE_LIMITS.max_input_bytes)
    ) {
      changed.add("native-build-limits");
    }
    if (settings.data.buildTimeout.source !== "default" || settings.data.imageTimeout.source !== "default") {
      changed.add("build-timeouts");
    }
    if (settings.data.auditEventsMaxAge.source !== "default") {
      changed.add("audit-history");
    }
    if (settings.data.remoteScreen.source !== "default" || settings.data.hostTerminal.source !== "default") {
      changed.add("host");
    }
  }
  if (apiKeys.data?.some((key) => !key.primary)) changed.add("api-keys");
  if ((account.data?.passkeys?.length ?? 0) > 1) changed.add("passkeys");
  if (connections.length > 0) changed.add("git-connections");
  if (acme.data) changed.add("public-certificates");
  if (backupStorage.data?.configured) changed.add("backup-storage");
  if (maintenanceWindow.data && (maintenanceWindow.data.start_hour !== 2 || maintenanceWindow.data.hours !== 4)) {
    changed.add("maintenance-window");
  }
  if (schedules.data?.some((schedule) => schedule.enabled || schedule.every !== "week" || schedule.hour !== 3)) {
    changed.add("scheduled-tasks");
  }
  return { changed, pending, incomplete };
}

export function SettingsDialog({
  open,
  id,
  openerRef,
  onClose,
}: {
  open: boolean;
  id: string | null;
  openerRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const path = id ? settingsPath(id) : null;
  const { changed, pending: changedPending, incomplete: changedIncomplete } = useChangedSettings(open);
  const [query, setQuery] = useState("");
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const searching = query.trim() !== "";

  useEffect(() => {
    if (!open) {
      setQuery("");
      setStateFilter("all");
      return;
    }
    const targetId = path?.setting
      ? `setting-${path.setting}`
      : path?.section && path.section !== "general"
        ? `settings-${path.section}`
        : null;
    if (targetId) {
      setQuery("");
      setStateFilter("all");
      const frame = window.requestAnimationFrame(() => revealTarget(targetId));
      const timer = window.setTimeout(() => revealTarget(targetId), 180);
      return () => {
        window.cancelAnimationFrame(frame);
        window.clearTimeout(timer);
      };
    }
  }, [open, path?.section, path?.setting]);

  function narrow(nextQuery: string, nextFilter: StateFilter) {
    setQuery(nextQuery);
    setStateFilter(nextFilter);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }

  const settingVisible = (sectionTitle: string, setting: (typeof settingsSections)[number]["settings"][number]) => {
    if (stateFilter === "changed" && !changed.has(setting.id)) return false;
    if (searching && !settingMatches(sectionTitle, setting, query)) return false;
    return true;
  };

  const visibleCount = settingsSections.reduce(
    (sum, section) => sum + section.settings.filter((setting) => settingVisible(section.title, setting)).length,
    0,
  );

  const emptyTitle = searching
    ? `No settings match “${query.trim()}”`
    : changedPending
      ? "Checking settings…"
      : "No changed settings";
  const emptyHint = searching
    ? stateFilter === "changed"
      ? "Search is limited to settings changed from default."
      : "Try another keyword or clear the search filter."
    : changedIncomplete
      ? "Some settings could not be loaded; switch to All to inspect them."
      : changedPending
        ? "Loading settings from the Host."
        : "All settings currently use their defaults.";

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <SettingsDialogContent
        className="console-settings-dialog"
        onEscapeKeyDown={(event) => {
          if (query) {
            event.preventDefault();
            narrow("", stateFilter);
          }
        }}
        onCloseAutoFocus={(event) => {
          const opener = openerRef?.current;
          if (opener && opener.isConnected) {
            event.preventDefault();
            opener.focus();
          }
        }}
      >
        <DialogHeader>
          <div className="settings-dialog-head">
            <DialogTitle>Settings</DialogTitle>
            <DialogClose asChild>
              <Button type="button" size="sm" variant="ghost" aria-label="Close settings">
                <Icon name="x" />
              </Button>
            </DialogClose>
          </div>
          <DialogDescription>
            Display, Host defaults, access credentials, networking and scheduled backups.
          </DialogDescription>
          <SettingsFilterBar>
            <Search
              ref={searchRef}
              aria-label="Search settings"
              placeholder="Search settings (e.g. passkeys, backups, certificates, timeouts)…"
              value={query}
              onChange={(event) => narrow(event.target.value, stateFilter)}
            />
            <div className="btn-group" role="group" aria-label="Show">
              <Button
                type="button"
                size="sm"
                aria-pressed={stateFilter === "all"}
                onClick={() => narrow(query, "all")}
              >
                <span>All</span>
                <span className="muted settings-filter-count">{totalSettings}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                aria-pressed={stateFilter === "changed"}
                onClick={() => narrow(query, "changed")}
              >
                <span>Changed</span>
                <span className="muted settings-filter-count">{changed.size}</span>
              </Button>
            </div>
          </SettingsFilterBar>
        </DialogHeader>

        <DialogBody ref={bodyRef}>
          {visibleCount === 0 ? (
            <EmptyState variant="no-results" role="status">
              <EmptyStateTitle>{emptyTitle}</EmptyStateTitle>
              <EmptyStateDescription>{emptyHint}</EmptyStateDescription>
              <EmptyStateActions>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    narrow("", "all");
                    searchRef.current?.focus();
                  }}
                >
                  {searching ? "Clear filters" : "Show all settings"}
                </Button>
              </EmptyStateActions>
            </EmptyState>
          ) : null}

          <SettingsSplit className="console-settings-split">
            {settingsSections.map((section) => {
              const sectionHasMatch = section.settings.some((setting) => settingVisible(section.title, setting));
              return (
                <div
                  key={section.id}
                  id={`settings-${section.id}`}
                  className="settings-panel"
                  hidden={!sectionHasMatch}
                >
                  {section.settings.map((setting) => {
                    const CardComponent = cards[setting.id];
                    return (
                      <div key={setting.id} className="settings-card-slot" hidden={!settingVisible(section.title, setting)}>
                        <CardComponent id={setting.id} />
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </SettingsSplit>
        </DialogBody>

        <DialogFooter>
          <SettingsRowActions status={`${visibleCount} of ${totalSettings} settings`}>
            <DialogClose asChild>
              <Button type="button" size="sm">Close</Button>
            </DialogClose>
          </SettingsRowActions>
        </DialogFooter>
      </SettingsDialogContent>
    </Dialog>
  );
}
