import { useCallback, useEffect, useState } from "react";

const themeKey = "kiso-theme";
const themes = ["system", "light", "dark"];
const listeners = new Set<(theme: string) => void>();

/**
 * Storage can be unavailable (private mode, disabled cookies). A failure has
 * to degrade to the light default, not leave the page half-built.
 */
export function currentTheme(): string {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(themeKey);
  } catch {
    stored = null;
  }
  return stored && themes.includes(stored) ? stored : "light";
}

/**
 * System means no data-theme attribute at all: the tokens are built on CSS
 * light-dark(), so `color-scheme` on :root already follows the OS. Only an
 * explicit choice narrows it.
 */
const themeColors = { light: "#ffffff", dark: "#1e1e1e" };

export function applyTheme(theme: string): void {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  const meta = document.querySelector?.('meta[name="theme-color"]');
  if (meta) {
    const dark = theme === "dark" || (theme === "system" && typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches);
    meta.setAttribute("content", dark ? themeColors.dark : themeColors.light);
  }
}

export function useTheme(): [string, (theme: string) => void] {
  const [theme, setTheme] = useState(currentTheme);

  useEffect(() => {
    listeners.add(setTheme);
    return () => { listeners.delete(setTheme); };
  }, []);

  const choose = useCallback((next: string) => {
    try {
      localStorage.setItem(themeKey, next);
    } catch {
      // A theme that cannot be remembered still applies to this page.
    }
    applyTheme(next);
    for (const notify of listeners) notify(next);
  }, []);

  return [theme, choose];
}
