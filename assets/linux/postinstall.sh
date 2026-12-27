#!/bin/sh
(
	set -u
	unit="/etc/systemd/system/self-host-native.service"
	old_exec="ExecStart=/usr/local/bin/self-host native-scan --root /var/lib/self-host/native"
	new_exec="ExecStart=/usr/bin/self-host native-scan --root /var/lib/self-host/native"
	if [ -f "$unit" ] && [ ! -L "$unit" ] && [ ! -e /usr/local/bin/self-host ] && grep -qxF "$old_exec" "$unit"; then
		tmp=$(mktemp "${unit}.XXXXXX") || exit 1
		trap 'rm -f "$tmp"' EXIT
		cp -p "$unit" "$tmp" || exit 1
		sed "s|^${old_exec}\$|${new_exec}|" "$unit" > "$tmp" || exit 1
		mv "$tmp" "$unit" || exit 1
		trap - EXIT
		if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
			systemctl daemon-reload >/dev/null 2>&1 || true
			state=$(systemctl show -p ActiveState --value self-host-native.service 2>/dev/null || true)
			if [ "$state" = "failed" ] || [ "$state" = "activating" ]; then
				systemctl restart self-host-native.service >/dev/null 2>&1 || true
			fi
		fi
	fi
) || :
