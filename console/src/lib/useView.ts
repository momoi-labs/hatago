import { useCallback, useEffect, useState } from "react";

import { settingsHash, settingsPath } from "./settingsSections.js";

export type ViewParams = Record<string, string>;

type BaseView =
  | { view: "overview"; id: null }
  | { view: "events"; id: null }
  | { view: "dns"; id: null }
  | { view: "routes"; id: null }
  | { view: "apps"; id: null }
  | { view: "machines"; id: null }
  | { view: "databases"; id: null }
  | { view: "database-new"; id: null }
  | { view: "app"; id: string }
  | { view: "new"; id: null }
  | { view: "custom-image"; id: string | null }
  | { view: "custom-images"; id: null }
  | { view: "environments"; id: string }
  | { view: "environment-new"; id: null }
  | { view: "settings"; id: string }
  | { view: "host"; id: null };

export type View = BaseView & { params?: ViewParams };

const overview: View = { view: "overview", id: null };

export function cleanParams(params?: Record<string, string | null | undefined>): ViewParams | undefined {
  if (!params) return undefined;
  const entries = Object.entries(params)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "")
    .sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function attachParams<T extends BaseView>(view: T, params?: ViewParams): T & { params?: ViewParams } {
  const cleaned = cleanParams(params);
  return cleaned ? { ...view, params: cleaned } : view;
}

function parseQuery(raw: string): ViewParams | undefined {
  if (!raw) return undefined;
  const search = new URLSearchParams(raw);
  const record: Record<string, string> = {};
  for (const [key, value] of search.entries()) {
    if (key && value) record[key] = value;
  }
  return cleanParams(record);
}

function formatQuery(params?: ViewParams): string {
  const cleaned = cleanParams(params);
  if (!cleaned) return "";
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(cleaned)) search.set(key, value);
  return `?${search.toString()}`;
}

function settingsView(rest: string): View | null {
  const path = settingsPath(rest);
  return path ? { view: "settings", id: settingsHash(path).slice(10) } : null;
}

function settle(view: View) {
  const hash = hashFor(view);
  if (view.view === "settings" && hash && location.hash !== hash) history.replaceState(view, "", hash);
}

/**
 * A view named in the URL fragment, so a link into the console opens on it.
 * Settings carries its section and setting in the fragment too:
 * `#settings/access/api-keys`. Views may also carry query parameters after `?`,
 * such as `#apps?status=stopped` or `#app-<id>?tab=logs`.
 */
export function viewFromHash(hash: string): View | null {
  const split = hash.indexOf("?");
  const base = split === -1 ? hash : hash.slice(0, split);
  const params = split === -1 ? undefined : parseQuery(hash.slice(split + 1));

  let parsed: BaseView | null = null;
  if (base === "#apps") parsed = { view: "apps", id: null };
  else if (base === "#machines") parsed = { view: "machines", id: null };
  else if (base === "#dns") parsed = { view: "dns", id: null };
  else if (base === "#routes") parsed = { view: "routes", id: null };
  else if (base === "#databases") parsed = { view: "databases", id: null };
  else if (base === "#new-database") parsed = { view: "database-new", id: null };
  else if (base === "#settings") parsed = { view: "settings", id: "general" };
  else if (base.startsWith("#settings/")) parsed = settingsView(base.slice(10));
  else if (base === "#events") parsed = { view: "events", id: null };
  else if (base === "#host") parsed = { view: "host", id: null };
  else if (base === "#new") parsed = { view: "new", id: null };
  else if (base === "#custom-images") parsed = { view: "custom-images", id: null };
  else if (base === "#new-custom-image") parsed = { view: "custom-image", id: null };
  else if (base.startsWith("#custom-image-")) parsed = { view: "custom-image", id: base.slice(14) };
  else if (base === "#new-virtual-machine") parsed = { view: "environment-new", id: null };
  else if (base.startsWith("#virtual-machine-")) parsed = { view: "environments", id: base.slice(17) };
  else if (base.startsWith("#app-")) parsed = { view: "app", id: base.slice(5) };

  return parsed ? attachParams(parsed, params) : null;
}

function fromHistory(): View {
  const state = history.state as View | null;
  const params = cleanParams(state?.params);
  if (state?.view === "apps") return attachParams({ view: "apps", id: null }, params);
  if (state?.view === "machines") return attachParams({ view: "machines", id: null }, params);
  if (state?.view === "dns") return attachParams({ view: "dns", id: null }, params);
  if (state?.view === "routes") return attachParams({ view: "routes", id: null }, params);
  if (state?.view === "databases") return attachParams({ view: "databases", id: null }, params);
  if (state?.view === "database-new") return attachParams({ view: "database-new", id: null }, params);
  if (state?.view === "events") return attachParams({ view: "events", id: null }, params);
  if (state?.view === "host") return attachParams({ view: "host", id: null }, params);
  if (state?.view === "app") return attachParams({ view: "app", id: state.id }, params);
  if (state?.view === "new") return attachParams({ view: "new", id: null }, params);
  if (state?.view === "custom-images") return attachParams({ view: "custom-images", id: null }, params);
  if (state?.view === "custom-image") return attachParams({ view: "custom-image", id: state.id }, params);
  if (state?.view === "environments") return attachParams({ view: "environments", id: state.id }, params);
  if (state?.view === "environment-new") return attachParams({ view: "environment-new", id: null }, params);
  if (state?.view === "settings") {
    const resolved = settingsView(state.id) ?? { view: "settings", id: "general" };
    return attachParams(resolved, params);
  }
  return (
    viewFromHash(location.hash) ??
    (new URLSearchParams(location.search).get("demo") === "environments"
      ? { view: "environment-new", id: null }
      : overview)
  );
}

/** The fragment a view is addressed by, for the views that keep one. */
export function hashFor(view: View): string | undefined {
  let base: string | undefined;
  if (view.view === "apps") base = "#apps";
  else if (view.view === "machines") base = "#machines";
  else if (view.view === "dns") base = "#dns";
  else if (view.view === "routes") base = "#routes";
  else if (view.view === "databases") base = "#databases";
  else if (view.view === "database-new") base = "#new-database";
  else if (view.view === "settings") base = `#settings/${view.id}`;
  else if (view.view === "app") base = `#app-${view.id}`;
  else if (view.view === "environments") base = `#virtual-machine-${view.id}`;
  else if (view.view === "environment-new") base = "#new-virtual-machine";
  else if (view.view === "events") base = "#events";
  else if (view.view === "host") base = "#host";
  else if (view.view === "new") base = "#new";
  else if (view.view === "custom-images") base = "#custom-images";
  else if (view.view === "custom-image")
    base = view.id === null ? "#new-custom-image" : `#custom-image-${view.id}`;
  return base ? `${base}${formatQuery(view.params)}` : undefined;
}

function sameView(left: View, right: View): boolean {
  return left.view === right.view && left.id === right.id && formatQuery(left.params) === formatQuery(right.params);
}

/**
 * The views live in history state, so Back returns to the list instead of
 * leaving the console. A view the record no longer supports — an Application
 * that was removed in another tab — falls back to the Overview.
 */
export function useView(): [View, (next: View, options?: { replace?: boolean }) => void] {
  const [current, setCurrent] = useState<View>(fromHistory);

  useEffect(() => {
    // A first load carries no state. Seed it with the view that is actually on
    // screen — a link into `#app-<id>` opens on that Application, and Back has
    // to return to it rather than to the Overview it never showed.
    if (!history.state) history.replaceState(current, "");
    settle(current);
    const onPop = () => {
      const next = fromHistory();
      settle(next);
      setCurrent(next);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
    // Seeding is a first-load concern; `current` afterwards is `go`'s business.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // `replace` swaps the current entry instead of adding one, for a view that
  // must not be returned to, such as an Application that no longer exists.
  const go = useCallback((next: View, options?: { replace?: boolean }) => {
    const normalized = attachParams(next, next.params);
    const state = history.state as View | null;
    // A view without a fragment drops whatever fragment the URL still carries.
    const url = hashFor(normalized) ?? (location.hash ? location.pathname + location.search : undefined);
    if (!state || options?.replace) history.replaceState(normalized, "", url);
    else if (!sameView(state, normalized)) history.pushState(normalized, "", url);
    setCurrent(normalized);
  }, []);

  return [current, go];
}
