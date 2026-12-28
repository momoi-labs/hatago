import { useQuery } from "@tanstack/react-query";
import { Button, SettingsRow, SettingsSection } from "@momoi-labs/kiso-react";

import { bootstrapStatusQuery } from "../../lib/queries.js";
import type { BootstrapStatus } from "../../lib/types.js";
import type { PaneProps } from "./General.js";

function useBootstrapStatus(): BootstrapStatus | null | undefined {
  const { data, isError } = useQuery(bootstrapStatusQuery);
  return data ?? (isError ? null : undefined);
}

export function YourHost({ id }: PaneProps) {
  const settings = useBootstrapStatus();
  const suffix = settings?.dns_suffix;
  const hostIp = settings?.host_ip;
  const hostAddresses = settings?.host_addresses ?? [];

  return (
    <SettingsSection
      id={`setting-${id}`}
      title="Your Host"
      description="Use this Host IP as the DNS server on your LAN devices."
      reserveMeta={false}
    >
      <SettingsRow
        title="Host IP"
        control={<span className="mono">{hostIp || (settings === undefined ? "Loading…" : "Unavailable")}</span>}
      />
      {hostAddresses.length > 1 ? (
        <SettingsRow
          title="All host addresses"
          control={<span className="mono">{hostAddresses.join(", ")}</span>}
        />
      ) : null}
      <SettingsRow
        title="DNS Suffix"
        control={<span className="mono">{suffix || (settings === undefined ? "Loading…" : "Unavailable")}</span>}
      />
      {hostIp ? (
        <SettingsRow
          title="Device setup"
          description="Install the Platform CA and DNS configuration on another device."
          control={
            <Button size="sm" asChild>
              <a href={`http://${hostIp.includes(":") ? `[${hostIp}]` : hostIp}/setup`}>Connect a device</a>
            </Button>
          }
        />
      ) : null}
    </SettingsSection>
  );
}
