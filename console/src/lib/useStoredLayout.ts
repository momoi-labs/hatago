import { useCallback, useState } from "react";
import type { PaneGridLayout } from "@momoi-labs/kiso-react";

import { readStored, writeStored } from "./storageCompat.js";

function parseLayout(raw: string): PaneGridLayout | undefined {
  const value = JSON.parse(raw) as Partial<PaneGridLayout> | null;
  return Array.isArray(value?.rows) && value.sizes && typeof value.sizes === "object"
    ? (value as PaneGridLayout)
    : undefined;
}

/**
 * A PaneGrid layout the Operator arranged, kept in this browser under one key
 * per screen. A layout that cannot be read starts from the panes' defaults;
 * one that cannot be written lasts for this visit.
 */
export function useStoredLayout(key: string): [PaneGridLayout | undefined, (layout: PaneGridLayout) => void] {
  const name = `layout:${key}`;
  const [layout] = useState<PaneGridLayout | undefined>(() => readStored(name, parseLayout));
  const save = useCallback((next: PaneGridLayout) => writeStored(name, JSON.stringify(next)), [name]);
  return [layout, save];
}
