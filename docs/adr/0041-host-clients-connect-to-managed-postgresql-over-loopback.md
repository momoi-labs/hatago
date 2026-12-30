# Host clients connect to managed PostgreSQL over loopback

A Host client is a service the Operator already runs on the Host, such as
`sewa-controller.service`. It needs a PostgreSQL login without handing its
lifecycle to the Platform. An External Application remains a private LAN
upstream for the HTTP proxy (ADR-0039). It cannot receive a database
connection.

## Authorize the Host change at connection creation

Until now, only a Native Application could cause managed PostgreSQL to
publish a loopback port (ADR-0029). Registration and verification of its
Application Account gave the Platform a place to check the Host identity
before delivering the URL in a Variable.

A Host client has no Application Account for the Platform to verify. Its
name is an Operator label. Opening a port changes what every process on
the Host can reach, so `POST /databases/{id}/host-connections` requires
`Scope::Host`, even when a port is already open. An ordinary
`databases:write` key cannot enable loopback by naming a service. Native
Applications still pass the account checks. Host clients need only Docker
port publication on Linux or macOS.

The Operator retrieves the URL with `secrets:read` and gives it to the
service. PostgreSQL authenticates each restricted login with SCRAM-SHA-256.
The Platform grants access to one new or existing managed database using
the same ownership rules as Application connections.

## Share one binding per server

The first loopback connection reserves a free Host port in Platform State.
Docker publishes `127.0.0.1:<port>:5432`. Host clients and Native Applications
keep that port across restarts and redeploys. Binding or removing the port
recreates the database container. A failed bind triggers reconciliation so
a failed connection alone cannot reserve a port.

Disconnect requires `databases:write`. It disables the login, clears its
password and ends active sessions before removing the last binding. A
pending revocation still blocks server removal. The database stays available
for a new connection. A restore creates a separate server without connection
records or a port, so the Operator reconnects each service to the restored
database and replaces its URL.

**Status:** accepted
