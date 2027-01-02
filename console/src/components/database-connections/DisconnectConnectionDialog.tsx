import { useState, type FormEvent } from "react";
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@momoi-labs/kiso-react";

import { closesLoopback, connectionName, isHostClient } from "../../lib/databaseConnections.js";
import type { App, DatabaseConnection, Report } from "../../lib/types.js";
import { Failure } from "../Failure.js";

export function DisconnectConnectionDialog({ connection, connections, apps, loopbackPort, busy, failure, onDisconnect, onClose }: {
  connection: DatabaseConnection;
  connections: DatabaseConnection[];
  apps: App[];
  loopbackPort: number | null;
  busy: boolean;
  failure: Report | null;
  onDisconnect: () => Promise<boolean>;
  onClose: () => void;
}) {
  const [rejected, setRejected] = useState(false);
  const host = isHostClient(connection);
  const restart = loopbackPort !== null && closesLoopback(connection, connections, apps);

  async function disconnect(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setRejected(false);
    if (await onDisconnect()) onClose();
    else setRejected(true);
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent className="disconnect-dialog">
      <DialogHeader><DialogTitle>{host ? "Disconnect Host client" : "Disconnect application"}</DialogTitle></DialogHeader>
      <form onSubmit={disconnect} aria-busy={busy}>
        <DialogBody>
          <DialogDescription>Disconnect <strong>{connectionName(connection, apps)}</strong>? {host ? "Its login stops working and open sessions end. " : ""}Its database data is kept.{restart ? " PostgreSQL restarts to close its port on 127.0.0.1." : ""}</DialogDescription>
          {rejected && failure ? <Failure failure={failure} /> : null}
        </DialogBody>
        <DialogFooter>
          <Button size="sm" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button size="sm" type="submit" variant="destructive" disabled={busy}>{busy ? "Disconnecting…" : "Disconnect"}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
