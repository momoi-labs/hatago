---
"hatago": minor
---

Connect services running on the Host to managed PostgreSQL. Each Host client
gets a restricted login on an automatically chosen loopback port shared with
Native Applications. Use the console or the `--host-client` option with
`hatago db connect`, `hatago db url` and `hatago db disconnect`. The console
can copy the password or URL while masked and warns before a port change
restarts PostgreSQL. Disconnecting revokes the login and keeps the data.
