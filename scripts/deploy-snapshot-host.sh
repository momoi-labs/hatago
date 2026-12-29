#!/usr/bin/env bash
set -euo pipefail

mode="${1:?push or rollback}"
unit=""
for candidate in hatago.service self-host.service; do
	if systemctl is-active --quiet "$candidate"; then
		id=$(systemctl show -p Id --value "$candidate")
		if [ -n "$unit" ] && [ "$id" != "$unit" ]; then
			echo "Two distinct Platform services are active. Resolve the conflict first." >&2
			exit 1
		fi
		unit="$id"
	fi
done
[ -n "$unit" ] || { echo "No active Platform service" >&2; exit 1; }
exec_start=$(systemctl show -p ExecStart --value "$unit")
binary=${exec_start#*path=}
binary=${binary%% *}
case "$binary" in
	/*/hatago|/*/self-host) prefix=${binary%/*} ;;
	*) echo "Unsupported ExecStart for $unit" >&2; exit 1 ;;
esac

helper=/usr/libexec/self-host/native-source-build
backup=/root/hatago.previous
api="${HATAGO_API-${SELF_HOST_API-}}"
key="${HATAGO_KEY-${SELF_HOST_KEY-}}"
if [ -z "$key" ]; then
	for name in hatago self-host; do
		config="$HOME/.config/$name/config.json"
		if [ -f "$config" ]; then
			key=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["api_key"])' < "$config")
			break
		fi
	done
fi

healthy() {
	systemctl is-active --quiet "$unit" &&
		printf 'Authorization: Bearer %s\n' "$key" |
		curl -fs --max-time 3 -H @- "${api:-http://127.0.0.1:3721}/health" |
		grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"'
}

activate() {
	systemctl restart "$unit" || return 1
	for ((attempt=0; attempt<30; attempt++)); do
		if healthy; then
			echo "$unit healthy"
			return 0
		fi
		sleep 1
	done
	return 1
}

replace() {
	local source="$1" destination="$2" staged
	staged=$(mktemp "$destination.XXXXXX") || return 1
	install -m 755 -o root -g root "$source" "$staged" || { rm -f "$staged"; return 1; }
	if [ "$destination" != "$helper" ]; then
		setcap cap_net_bind_service=+ep "$staged" || { rm -f "$staged"; return 1; }
	fi
	mv -fT "$staged" "$destination"
}

restore() {
	if [ -f "$backup/prefix" ]; then
		[ "$(cat "$backup/prefix")" = "$prefix" ] || { echo "Backup prefix differs" >&2; exit 1; }
		for path in "$helper" "$prefix/hatago" "$prefix/self-host"; do
			if [ -f "$backup/${path##*/}" ]; then
				staged=$(mktemp "$path.XXXXXX")
				cp -a "$backup/${path##*/}" "$staged"
				mv -fT "$staged" "$path"
			else
				rm -f "$path"
			fi
		done
	else
		[ -f /root/self-host.prev ] && [ "$binary" = "$prefix/self-host" ] || { echo "No compatible backup" >&2; exit 1; }
		replace /root/self-host.prev "$helper"
		replace /root/self-host.prev "$binary"
	fi
	activate
}

case "$mode" in
	rollback) restore; exit ;;
	push) ;;
	*) exit 2 ;;
esac
healthy || { echo "Check /health and the remote HATAGO_API and HATAGO_KEY before deployment" >&2; exit 1; }
[ -f "$binary" ] && [ -x /root/hatago.next ] || exit 1
pending=$(mktemp -d /root/hatago.previous.XXXXXX)
printf '%s\n' "$prefix" > "$pending/prefix"
for path in "$helper" "$prefix/hatago" "$prefix/self-host"; do
	[ ! -L "$path" ] && [ ! -d "$path" ] || { echo "Unsafe destination $path" >&2; exit 1; }
	if [ -f "$path" ]; then cp -a "$path" "$pending/"; fi
done
install -d -m 755 /usr/libexec/self-host
if [ -e "$backup" ]; then
	[ -f "$backup/prefix" ] && [ ! -L "$backup" ] || { echo "Unexpected backup directory" >&2; exit 1; }
	mv "$backup" "$pending.old"
fi
mv "$pending" "$backup"
rm -rf "$pending.old"
if replace /root/hatago.next "$helper" && replace /root/hatago.next "$prefix/hatago" &&
	replace /root/hatago.next "$prefix/self-host" && activate; then
	exit 0
fi
echo "Deployment failed, rolling back" >&2
restore
exit 1
