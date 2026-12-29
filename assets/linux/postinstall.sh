#!/bin/sh
(
	set -u
	dir=/etc/systemd/system
	changed=
	for name in self-host hatago; do
		unit="$dir/$name-native.service"
		old_exec="ExecStart=/usr/local/bin/$name native-scan --root /var/lib/$name/native"
		new_exec="ExecStart=/usr/bin/$name native-scan --root /var/lib/$name/native"
		if [ -f "$unit" ] && [ ! -L "$unit" ] && [ ! -e "/usr/local/bin/$name" ] && grep -qxF "$old_exec" "$unit"; then
			tmp=$(mktemp "${unit}.XXXXXX") || exit 1
			trap 'rm -f "$tmp"' EXIT
			cp -p "$unit" "$tmp" || exit 1
			sed "s|^${old_exec}\$|${new_exec}|" "$unit" > "$tmp" || exit 1
			mv "$tmp" "$unit" || exit 1
			trap - EXIT
			changed=1
		fi
	done
	[ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1 || exit 0
	for suffix in .service -native.service; do
		old=self-host$suffix
		new=hatago$suffix
		[ -f "$dir/$old" ] && [ ! -L "$dir/$old" ] || continue
		for path in "$dir" /run/systemd/system /usr/local/lib/systemd/system /usr/lib/systemd/system /lib/systemd/system; do
			if [ -e "$path/$new" ] || [ -L "$path/$new" ]; then continue 2; fi
		done
		ln -s "$old" "$dir/$new" || exit 1
		changed=1
	done
	if [ -n "$changed" ]; then systemctl daemon-reload; fi
) || :
