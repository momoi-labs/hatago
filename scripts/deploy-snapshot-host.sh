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
if [ -z "$unit" ] && [ "$mode" = rollback ]; then
	for candidate in hatago.service self-host.service; do
		[ "$(systemctl show -p LoadState --value "$candidate")" = loaded ] || continue
		[ "$(systemctl show -p Id --value "$candidate")" = "$candidate" ] || continue
		[ -z "$unit" ] || { echo "Two installed Platform services. Start the intended unit first." >&2; exit 1; }
		unit="$candidate"
	done
fi
[ -n "$unit" ] || { echo "No eligible Platform service for $mode" >&2; exit 1; }
exec_start=$(systemctl show -p ExecStart --value "$unit")
binary=${exec_start#*path=}
binary=${binary%% *}
case "$binary" in
	/*/hatago|/*/self-host) prefix=${binary%/*} ;;
	*) echo "Unsupported ExecStart for $unit" >&2; exit 1 ;;
esac

helper=/usr/libexec/self-host/native-source-build
backup=/root/hatago.previous
api="${HATAGO_DEPLOY_API:-http://127.0.0.1:3721}"
probe="${api%/}/console/"
paths=("$helper" "$prefix/hatago" "$prefix/self-host")
for dir in /usr/local/bin /usr/bin; do
	[ "$dir" != "$prefix" ] || continue
	for path in "$dir/hatago" "$dir/self-host"; do
		if [ "$mode" = rollback ]; then
			[ -f "$backup/files$path" ] || continue
		else
			[ -e "$path" ] || [ -L "$path" ] || continue
		fi
		paths+=("$path")
	done
done

healthy() {
	systemctl is-active --quiet "$unit" &&
		curl -fs --max-time 3 -o /dev/null "$probe"
}

activate() {
	systemctl restart "$unit" || return 1
	echo "Probing $probe for $unit"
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
		for path in "${paths[@]}"; do
			saved="$backup/files$path"
			if [ ! -d "$backup/files" ]; then saved="$backup/${path##*/}"; fi
			if [ -f "$saved" ]; then
				staged=$(mktemp "$path.XXXXXX")
				cp -a "$saved" "$staged"
				mv -fT "$staged" "$path"
			else
				rm -f "$path"
			fi
		done
	else
		[ -f /root/self-host.prev ] && [ "$binary" = "$prefix/self-host" ] || { echo "No compatible backup" >&2; exit 1; }
		replace /root/self-host.prev "$helper"
		replace /root/self-host.prev "$binary"
		for path in /usr/local/bin/self-host /usr/bin/self-host; do
			if [ "$path" != "$binary" ] && [ -f "$path" ]; then replace /root/self-host.prev "$path"; fi
		done
	fi
	activate
}

case "$mode" in
	rollback) restore; exit ;;
	push) ;;
	*) exit 2 ;;
esac
[ -f "$binary" ] && [ -x /root/hatago.next ] || exit 1
pending=$(mktemp -d /root/hatago.previous.XXXXXX)
printf '%s\n' "$prefix" > "$pending/prefix"
mkdir "$pending/files"
for path in "${paths[@]}"; do
	[ ! -L "$path" ] && [ ! -d "$path" ] || { echo "Unsafe destination $path" >&2; exit 1; }
	if [ -f "$path" ]; then cp -a --parents "$path" "$pending/files/"; fi
done
install -d -m 755 /usr/libexec/self-host
if [ -e "$backup" ]; then
	[ -f "$backup/prefix" ] && [ ! -L "$backup" ] || { echo "Unexpected backup directory" >&2; exit 1; }
	mv "$backup" "$pending.old"
fi
mv "$pending" "$backup"
rm -rf "$pending.old"
deploy() {
	for path in "${paths[@]}"; do
		replace /root/hatago.next "$path" || return 1
	done
	activate
}

if deploy; then exit 0; fi
echo "Deployment failed, rolling back" >&2
restore
exit 1
