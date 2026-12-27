#!/bin/sh
(
	set -eu
	unit="/etc/systemd/system/self-host-native.service"
	old_exec="ExecStart=/usr/local/bin/self-host native-scan --root /var/lib/self-host/native"
	new_exec="ExecStart=/usr/bin/self-host native-scan --root /var/lib/self-host/native"
	if [ -f "$unit" ] && [ ! -L "$unit" ] && [ ! -e /usr/local/bin/self-host ] && grep -qxF "$old_exec" "$unit"; then
		tmp=$(mktemp "${unit}.XXXXXX")
		trap 'rm -f "$tmp"' EXIT
		sed "s|^${old_exec}\$|${new_exec}|" "$unit" > "$tmp"
		chmod 0644 "$tmp"
		mv "$tmp" "$unit"
		trap - EXIT
		if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
			systemctl daemon-reload >/dev/null 2>&1 || true
			state=$(systemctl show -p ActiveState --value self-host-native.service 2>/dev/null || true)
			if [ "$state" = "failed" ] || [ "$state" = "activating" ]; then
				systemctl restart self-host-native.service >/dev/null 2>&1 || true
			fi
		fi
	fi
)
