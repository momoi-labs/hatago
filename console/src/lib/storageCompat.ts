export function readStored<T>(name: string, parse: (raw: string) => T | undefined): T | undefined {
  for (const prefix of ["hatago", "self-host"]) {
    try {
      const raw = localStorage.getItem(`${prefix}:${name}`);
      const value = raw === null ? undefined : parse(raw);
      if (value !== undefined) return value;
    } catch {}
  }
  return undefined;
}

export function writeStored(name: string, value: string): void {
  try {
    localStorage.setItem(`hatago:${name}`, value);
  } catch {}
}
