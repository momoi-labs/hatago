import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@momoi-labs/kiso-react";

import { OperationOutcomes } from "./components/OperationOutcomes.js";
import { QuickSwitcher } from "./components/QuickSwitcher.js";
import { Shell } from "./components/Shell.js";
import { useMetrics } from "./lib/useMetrics.js";
import { useEnvironments } from "./lib/useEnvironments.js";
import { settingsQuery } from "./lib/queries.js";
import { failedCounts } from "./lib/overview.js";
import type { PlatformEvent } from "./lib/platformEvents.js";
import { useSettingsFailures } from "./lib/settingsSections.js";
import { usePlatform } from "./lib/usePlatform.js";
import { useView } from "./lib/useView.js";
import { Dns } from "./views/Dns.js";
import { Routes } from "./views/Routes.js";
import { ManagedPostgres } from "./views/ManagedPostgres.js";
import { Databases } from "./views/Databases.js";
import { NewDatabase } from "./views/NewDatabase.js";
import { Apps } from "./views/Apps.js";
import { Machines } from "./views/Machines.js";
import { AppDetail } from "./views/AppDetail.js";
import { NewApp } from "./views/NewApp.js";
import { Overview } from "./views/Overview.js";
import { CustomImages } from "./views/CustomImages.js";
import { EventsPage } from "./views/Events.js";
import { Environments } from "./views/Environments.js";
import { SettingsDialog } from "./views/Settings.js";
import { Host } from "./views/Host.js";
import type { View } from "./lib/useView.js";

export function App() {
  const { apps, dnsSuffix, domain, healthy, degraded, failing, ready, reload } = usePlatform();
  const { environments, ready: environmentsReady } = useEnvironments();
  const metrics = useMetrics();
  const [view, go] = useView();
  const [backgroundView, setBackgroundView] = useState<View>({ view: "overview", id: null });
  const [quickOpen, setQuickOpen] = useState(false);
  const settingsPushed = useRef(false);
  const settingsOpener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (view.view !== "settings") {
      setBackgroundView(view);
      settingsPushed.current = false;
    }
  }, [view]);

  const openSettings = (id: string) => {
    if (view.view !== "settings") {
      settingsOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      settingsPushed.current = true;
      go({ view: "settings", id });
    } else {
      go({ view: "settings", id }, { replace: true });
    }
  };

  const closeSettings = () => {
    if (settingsPushed.current) {
      settingsPushed.current = false;
      window.history.back();
      return;
    }
    go(backgroundView, { replace: true });
  };

  const settingsOpen = view.view === "settings";
  const settingsOpenRef = useRef(settingsOpen);
  settingsOpenRef.current = settingsOpen;
  const pageView = settingsOpen ? backgroundView : view;
  // The Host is in the menu only while the Operator allows something on it.
  const settings = useQuery(settingsQuery).data;
  const manageHost = !!(settings?.remoteScreen.effective || settings?.hostTerminal.effective);
  const failures = useSettingsFailures();
  const settingsFailing = failures.general + failures.access + failures.network + failures.backups;

  const app =
    pageView.view === "app"
      ? apps.find((candidate) => candidate.id === pageView.id)
      : undefined;

  useEffect(() => {
    if (!ready) return;
    if (pageView.view === "app" && !app) {
      if (settingsOpen) {
        settingsPushed.current = false;
        setBackgroundView({ view: "overview", id: null });
      } else {
        go({ view: "overview", id: null }, { replace: true });
      }
    }
    if (app?.runtime?.kind === "external") {
      if (settingsOpen) {
        settingsPushed.current = false;
        setBackgroundView({ view: "routes", id: null });
      } else {
        go({ view: "routes", id: null }, { replace: true });
      }
    }
  }, [ready, pageView, app, settingsOpen, go]);

  const crumb =
    pageView.view === "dns"
      ? "DNS"
      : pageView.view === "apps"
      ? "Apps"
      : pageView.view === "machines"
      ? "Machines"
      : pageView.view === "routes"
      ? "Routes"
      : pageView.view === "databases"
      ? "Databases"
      : pageView.view === "database-new"
      ? "New database"
      : pageView.view === "events"
      ? "Events"
      : pageView.view === "app"
      ? (app?.name ?? "Application")
      : pageView.view === "new"
        ? "New application"
        : pageView.view === "custom-images"
          ? "Images"
          : pageView.view === "custom-image"
            ? pageView.id
              ? "Custom image"
              : "New image"
            : pageView.view === "environments"
              ? (environments.find((one) => one.id === pageView.id)?.config.name ??
                "Virtual machine")
              : pageView.view === "environment-new"
                ? "New virtual machine"
                : pageView.view === "host"
                  ? "Host"
                  : "Overview";

  const parent =
    pageView.view === "database-new" || app?.managed_postgres
      ? { label: "Databases", href: "/console/#databases", active: false, onClick: () => go({ view: "databases", id: null }) }
      : pageView.view === "new" || (pageView.view === "app" && app)
      ? { label: "Apps", href: "/console/#apps", active: false, onClick: () => go({ view: "apps", id: null }) }
      : pageView.view === "environment-new" || pageView.view === "environments"
      ? { label: "Machines", href: "/console/#machines", active: false, onClick: () => go({ view: "machines", id: null }) }
      : pageView.view === "custom-image"
      ? { label: "Images", href: "/console/#custom-images", active: false, onClick: () => go({ view: "custom-images", id: null }) }
      : undefined;

  const openSubject = (subject: PlatformEvent["subject"]) => {
    if (subject.kind === "api-key") { openSettings("access/api-keys"); return; }
    if (subject.kind === "settings") { openSettings("general"); return; }
    if (subject.kind === "platform") { openSettings("backups/scheduled-tasks"); return; }
    go({ view: subject.kind === "virtual-machine" ? "environments" : subject.kind === "custom-image" ? "custom-image" : "app", id: subject.id });
  };

  return (
    <Shell
      crumb={crumb}
      parent={parent}
      dnsSuffix={domain}
      healthy={healthy}
      degraded={degraded}
      failing={failing}
      onOpenFailing={(id) => go({ view: "app", id })}
      onOpenQuickSwitcher={() => setQuickOpen(true)}
      version={import.meta.env.SELF_HOST_BUILD}
      overview={{
        href: "/console/",
        active: !settingsOpen && pageView.view === "overview",
        onClick: () => go({ view: "overview", id: null }),
      }}
      apps={{
        href: "/console/#apps",
        active: !settingsOpen && (pageView.view === "apps" || pageView.view === "new" || (pageView.view === "app" && !!app && !app.managed_postgres)),
        onClick: () => go({ view: "apps", id: null }),
      }}
      machines={{
        href: "/console/#machines",
        active: !settingsOpen && (pageView.view === "machines" || pageView.view === "environments" || pageView.view === "environment-new"),
        onClick: () => go({ view: "machines", id: null }),
      }}
      failed={failedCounts(apps, environments)}
      dns={{ href: "/console/#dns", active: !settingsOpen && pageView.view === "dns", onClick: () => go({ view: "dns", id: null }) }}
      routes={{ href: "/console/#routes", active: !settingsOpen && pageView.view === "routes", onClick: () => go({ view: "routes", id: null }) }}
      events={{
        href: "/console/#events",
        active: !settingsOpen && pageView.view === "events",
        onClick: () => go({ view: "events", id: null }),
      }}
      databases={{
        href: "/console/#databases",
        active: !settingsOpen && (pageView.view === "databases" || pageView.view === "database-new" || !!app?.managed_postgres),
        onClick: () => go({ view: "databases", id: null }),
      }}
      customImages={{
        href: "/console/#custom-images",
        active: !settingsOpen && (pageView.view === "custom-images" || pageView.view === "custom-image"),
        onClick: () => go({ view: "custom-images", id: null }),
      }}
      host={manageHost ? { href: "/console/#host", active: !settingsOpen && pageView.view === "host", onClick: () => go({ view: "host", id: null }) } : undefined}
      settings={{
        href: "/console/#settings",
        active: settingsOpen,
        onClick: () => openSettings("general"),
        trailing: settingsFailing ? <Badge variant="danger">{settingsFailing}<span className="offscreen"> failing</span></Badge> : undefined,
      }}
    >
      {pageView.view === "dns" ? (
        <Dns applications={apps} machines={environments}
          onOpenApplication={id => go({ view: "app", id })}
          onOpenVirtualMachine={id => go({ view: "environments", id })} />
      ) : pageView.view === "events" ? (
        <EventsPage onOpenSubject={openSubject} />
      ) : pageView.view === "routes" ? (
        <Routes apps={apps} ready={ready} dnsSuffix={dnsSuffix} reload={reload} onOpenApp={(id) => go({ view: "app", id })} />
      ) : pageView.view === "apps" ? (
        <Apps
          apps={apps}
          ready={ready}
          metrics={metrics}
          reload={reload}
          query={pageView.params?.q ?? ""}
          status={pageView.params?.status ?? "all"}
          onFiltersChange={({ query, status }) => go(
            { view: "apps", id: null, params: { ...(query ? { q: query } : {}), ...(status !== "all" ? { status } : {}) } },
            { replace: true },
          )}
          onDeploy={() => go({ view: "new", id: null })}
          onOpen={(id, tab) => go({ view: "app", id, params: tab && tab !== "summary" ? { tab } : undefined })}
        />
      ) : pageView.view === "machines" ? (
        <Machines
          machines={environments}
          ready={environmentsReady}
          metrics={metrics}
          query={pageView.params?.q ?? ""}
          status={pageView.params?.status ?? "all"}
          onFiltersChange={({ query, status }) => go(
            { view: "machines", id: null, params: { ...(query ? { q: query } : {}), ...(status !== "all" ? { status } : {}) } },
            { replace: true },
          )}
          onCreate={() => go({ view: "environment-new", id: null })}
          onOpen={(id) => go({ view: "environments", id })}
        />
      ) : pageView.view === "databases" ? (
        <Databases
          apps={apps}
          ready={ready}
          reload={reload}
          query={pageView.params?.q ?? ""}
          status={pageView.params?.status ?? "all"}
          onFiltersChange={({ query, status }) => go(
            { view: "databases", id: null, params: { ...(query ? { q: query } : {}), ...(status !== "all" ? { status } : {}) } },
            { replace: true },
          )}
          onCreate={() => go({ view: "database-new", id: null })}
          onOpen={(id) => go({ view: "app", id })}
        />
      ) : pageView.view === "database-new" ? (
        <NewDatabase reload={reload} onCancel={() => go({ view: "databases", id: null })} onCreated={(id) => go({ view: "app", id })} />
      ) : pageView.view === "host" ? (
        <Host onOpenSettings={() => openSettings("access/host")} />
      ) : pageView.view === "environment-new" || (pageView.view === "environments" && pageView.id) ? (
        <Environments
          metrics={metrics}
          mode={pageView.view === "environment-new" ? "new" : "detail"}
          selected={pageView.id}
          onOpen={(id) =>
            go(id ? { view: "environments", id } : { view: "machines", id: null })
          }
        />
      ) : pageView.view === "custom-images" || pageView.view === "custom-image" ? (
        <CustomImages
          listing={pageView.view === "custom-images"}
          selected={pageView.id}
          onOpen={(id) => go({ view: "custom-image", id })}
          onList={() => go({ view: "custom-images", id: null })}
        />
      ) : pageView.view === "new" ? (
        <NewApp
          dnsSuffix={dnsSuffix}
          reload={reload}
          onCancel={() => go({ view: "apps", id: null })}
          onCreated={(created) =>
            go(
              created
                ? { view: "app", id: created.id }
                : { view: "apps", id: null },
            )
          }
        />
      ) : app?.managed_postgres ? (
        <ManagedPostgres
          key={app.id}
          app={app}
          apps={apps}
          metrics={metrics}
          initialTab={pageView.params?.tab}
          onTabChange={(tab) => go({ view: "app", id: app.id, params: tab === "summary" ? undefined : { tab } }, { replace: true })}
          reload={reload}
          onRemoved={() => {
            if (settingsOpenRef.current) {
              settingsPushed.current = false;
              setBackgroundView({ view: "databases", id: null });
            } else {
              go({ view: "databases", id: null });
            }
          }}
          onOpenApp={(id) => go({ view: "app", id })}
        />
      ) : app && app.runtime?.kind !== "external" ? (
        <AppDetail
          key={app.id}
          app={app}
          apps={apps}
          formRevision={configSignature(app)}
          dnsSuffix={dnsSuffix}
          metrics={metrics}
          initialTab={pageView.params?.tab}
          onTabChange={(tab) => go({ view: "app", id: app.id, params: tab === "summary" ? undefined : { tab } }, { replace: true })}
          reload={reload}
          onRemoved={() => {
            if (settingsOpenRef.current) {
              settingsPushed.current = false;
              setBackgroundView({ view: "apps", id: null });
            } else {
              go({ view: "apps", id: null });
            }
          }}
          onOpenApp={(id) => go({ view: "app", id })}
        />
      ) : (
        <Overview
          ready={ready && environmentsReady}
          domain={domain}
          apps={apps}
          environments={environments}
          metrics={metrics}
          onOpenApp={(id) => go({ view: "app", id })}
          onOpenApps={(status) => go({ view: "apps", id: null, params: status ? { status } : undefined })}
          onOpenDatabases={(status) => go({ view: "databases", id: null, params: status ? { status } : undefined })}
          onOpenMachines={(status) => go({ view: "machines", id: null, params: status ? { status } : undefined })}
          onOpenRoutes={() => go({ view: "routes", id: null })}
          onOpenDns={() => go({ view: "dns", id: null })}
          onOpenEnvironment={(id) => go({ view: "environments", id })}
          onDeploy={() => go({ view: "new", id: null })}
          onNewDatabase={() => go({ view: "database-new", id: null })}
          onNewMachine={() => go({ view: "environment-new", id: null })}
          onOpenEvents={() => go({ view: "events", id: null })}
          onOpenSubject={openSubject}
        />
      )}
      <SettingsDialog
        open={settingsOpen}
        id={settingsOpen ? view.id : null}
        openerRef={settingsOpener}
        onClose={closeSettings}
      />
      <QuickSwitcher
        open={quickOpen}
        onOpenChange={setQuickOpen}
        apps={apps}
        environments={environments}
        manageHost={manageHost}
        onNavigate={(next) => {
          if (next.view === "settings") openSettings(next.id ?? "general");
          else go(next);
        }}
      />
      <OperationOutcomes environments={environments} />
    </Shell>
  );
}

function configSignature(app: import("./lib/types.js").App): string {
  return [
    app.name,
    app.image,
    JSON.stringify(app.runtime ?? null),
    JSON.stringify(app.publication ?? null),
    JSON.stringify(app.network_policy ?? null),
    JSON.stringify(app.git ?? null),
    app.hostname,
    (app.aliases ?? []).join(","),
    app.compose ?? "",
    app.web_service ?? "",
    app.web_port ?? "",
  ].join("|");
}
