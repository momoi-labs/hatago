import { createContext, use, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import { asReport } from "../../lib/api.js";
import { consumerErrors, consumerType, opensLoopback, type ConnectionDraft } from "../../lib/databaseConnections.js";
import { defaultDatabaseName, validDatabaseName } from "../../lib/databaseName.js";
import { isApplication } from "../../lib/overview.js";
import { consumerDatabasesQuery } from "../../lib/queries.js";
import type { App, DatabaseConnection } from "../../lib/types.js";
import { useNativeCapabilities } from "../../lib/useNativeCapabilities.js";

export type DraftSource = {
  serverId: string;
  apps: App[];
  connections: DatabaseConnection[];
  loopbackPort: number | null;
  busy: boolean;
};

const initialDraft: ConnectionDraft = {
  kind: "application", applicationId: "", variable: "DATABASE_URL", clientName: "",
  mode: "new", databaseName: null, existing: "",
};

function useDraftState({ serverId, apps, connections, loopbackPort, busy }: DraftSource) {
  const [draft, setDraft] = useState(initialDraft);
  const [step, setStep] = useState<1 | 2>(1);
  const [attempted, setAttempted] = useState(false);
  const { capabilities } = useNativeCapabilities();
  const choices = apps.filter((app) => isApplication(app) && (app.runtime?.kind !== "native" || capabilities?.managed_postgres));
  const databases = useQuery(consumerDatabasesQuery(serverId));
  const available = databases.data ?? [];
  const consumer = draft.kind === "host_client" ? draft.clientName : choices.find((app) => app.id === draft.applicationId)?.name ?? "";
  const type = consumerType({ kind: draft.kind, consumer_application_id: draft.applicationId }, choices);
  const newName = draft.databaseName ?? (consumer ? defaultDatabaseName(consumer) : "");
  const errors = consumerErrors(draft, choices, connections);
  const nameError = !validDatabaseName(newName)
    ? "Use up to 63 lowercase letters, digits and underscores. Start with a letter or underscore. Avoid pg_, postgres, template0 and template1."
    : available.some((database) => database.name === newName) ? "This database already exists. Choose Existing database or enter another name." : undefined;
  const existingError = available.some((database) => database.name === draft.existing) ? undefined : "Choose an existing database.";
  const hint = databases.error ? asReport(databases.error).error : databases.isPending ? "Reading the databases on this server…"
    : available.length ? "Databases kept after Disconnect show up here too." : "No database on this server yet.";

  function update(changes: Partial<ConnectionDraft>) {
    setDraft((current) => ({ ...current, ...changes }));
  }

  function goTo(next: 1 | 2) {
    setAttempted(false);
    setStep(next);
  }

  return {
    state: { draft, step, attempted, consumer, newName, errors, nameError, existingError },
    actions: { update, goTo, validate: () => setAttempted(true) },
    meta: { apps, choices, available, hint, busy, restart: opensLoopback(type, loopbackPort) },
  };
}

const DraftContext = createContext<ReturnType<typeof useDraftState> | null>(null);

export function ConnectionDraftProvider({ children, ...source }: DraftSource & { children: ReactNode }) {
  const value = useDraftState(source);
  return <DraftContext value={value}>{children}</DraftContext>;
}

export function useConnectionDraft() {
  const draft = use(DraftContext);
  if (!draft) throw new Error("Connection fields need a ConnectionDraftProvider.");
  return draft;
}
