import { useCallback, useEffect, useState } from "react";

const widthKey = "hatago-console-width";
const listeners = new Set<(width: ConsoleWidth) => void>();

export const consoleWidths = ["auto", "50", "75", "100"] as const;
export type ConsoleWidth = (typeof consoleWidths)[number];

export function isConsoleWidth(value: unknown): value is ConsoleWidth {
  return consoleWidths.some((width) => width === value);
}

function storedConsoleWidth(): ConsoleWidth {
  try {
    const stored = localStorage.getItem(widthKey);
    return isConsoleWidth(stored) ? stored : "auto";
  } catch {
    return "auto";
  }
}

export function currentConsoleWidth(): ConsoleWidth {
  const applied = document.documentElement.dataset.consoleWidth;
  return isConsoleWidth(applied) ? applied : storedConsoleWidth();
}

export function applyConsoleWidth(width: ConsoleWidth): void {
  document.documentElement.dataset.consoleWidth = width;
}

export function chooseConsoleWidth(width: ConsoleWidth): void {
  try {
    localStorage.setItem(widthKey, width);
  } catch {}
  applyConsoleWidth(width);
  for (const notify of listeners) notify(width);
}

export function useConsoleWidth(): [ConsoleWidth, (width: ConsoleWidth) => void] {
  const [width, setWidth] = useState(currentConsoleWidth);

  useEffect(() => {
    listeners.add(setWidth);
    return () => { listeners.delete(setWidth); };
  }, []);

  return [width, useCallback(chooseConsoleWidth, [])];
}
