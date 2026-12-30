#!/usr/bin/env bash
set -euo pipefail
[[ -f /.dockerenv && -f /fixture/old-install.sh && -f /cache/tools.tar && "$(id -u)" = 0 ]] || exit 1

target=x86_64-unknown-linux-gnu
version=$(awk -F'"' '/^version = / {print $2; exit}' /fixture/Cargo.toml)
units=/etc/systemd/system
helper=/usr/libexec/self-host/native-source-build
root="$HOME/.config/self-host"
mkdir -p "$units" /stubs
export PATH="/stubs:$PATH"
printf '#!/bin/sh\nexec "$@"\n' > /stubs/sudo
cat > /stubs/systemctl <<'SH'
#!/bin/sh
echo "$*" >> /calls
case "$*" in
  daemon-reload|"enable --now hatago-native.service") ;;
  *) exit 1 ;;
esac
SH
chmod +x /stubs/*
touch /calls

check_files() {
	local prefix="$1" file
	for file in "$prefix/hatago" "$prefix/self-host" "$helper"; do
		[[ -f "$file" && ! -L "$file" && "$(stat -c %u:%g:%a "$file")" = 0:0:755 ]]
		cmp "$file" "/fixture/prebuilt/$target/hatago"
	done
	[[ "$("$prefix/hatago" --version)" = "hatago $version" ]]
	[[ "$("$prefix/self-host" --version)" = "self-host $version" ]]
	for file in /fixture/prebuilt/"$target"/s6/bin/*; do
		cmp "$file" "/usr/libexec/self-host/s6/${file##*/}"
	done
}

if [[ "$1" = deb ]]; then
	dpkg -i /cache/legacy/*.deb
	[[ "$(/usr/bin/self-host --version)" = "self-host 0.31.0" ]]
	cp /fixture/assets/linux/self-host-native.service "$units/"
	debs=(/fixture/dist/*.deb)
	deb=${debs[0]}
	dpkg-deb -c "$deb" > /contents
	dpkg-deb -I "$deb" > /metadata
	grep -E 'Package:|Version:|Provides:|Conflicts:|postinst' /metadata
	grep -E '/usr/bin/|native-source-build' /contents
	[[ "$(dpkg-deb -f "$deb" Package)" = self-host-bin ]]
	[[ "$(dpkg-deb -f "$deb" Provides)" = "self-host, hatago" ]]
	[[ "$(dpkg-deb -f "$deb" Conflicts)" = self-host ]]
	dpkg --compare-versions "$(dpkg-deb -f "$deb" Version)" gt 0.31.0
	dpkg -i "$deb"
	check_files /usr/bin
	cmp "$units/self-host-native.service" /fixture/assets/linux/self-host-native.service
	[[ ! -s /calls && ! -L "$units/hatago-native.service" ]]
	echo "Docker .deb upgrade: v0.31.0 -> self-host-bin snapshot passed, native unit preserved"
	exit
fi

mkdir /tools /mirror
tar xf /cache/tools.tar -C /tools
for package in /tools/*.deb; do dpkg-deb -x "$package" /; done
mkdir /mirror/v0.31.0 /mirror/snapshot
cp /cache/legacy/{*.tar.gz,checksums.txt} /mirror/v0.31.0/
cp /fixture/dist/{*.tar.gz,checksums.txt} /mirror/snapshot/
python3 -m http.server 8123 --directory /mirror --bind 127.0.0.1 > /mirror.log 2>&1 &
server=$!
trap 'kill "$server"' EXIT
/usr/bin/curl -fs --retry-connrefused --retry 4 http://localhost:8123/ -o /dev/null
cat > /stubs/curl <<'SH'
#!/usr/bin/env bash
set -eu
base=https://github.com/momoi-labs/hatago/releases/download
legacy=https://github.com/momoi-labs/self-host/releases/download
if [[ "$2" = "$legacy/"* ]]; then base=$legacy; fi
[[ "$2" = "$base/"* ]]
echo "${2#$base/}" >> /requests
exec /usr/bin/curl "$1" "http://localhost:8123/${2#$base/}" "${@:3}"
SH
chmod +x /stubs/curl

case "$1" in
	legacy)
		mkdir /device
		cd /device
		SELF_HOST_BINARY_ONLY=1 INSTALL_DIR="$PWD" bash /fixture/install.sh v0.31.0
		[[ -f self-host && ! -L self-host && ! -e hatago && "$(./self-host --version)" = "self-host 0.31.0" ]]
		[[ ! -s /calls && ! -e "$units/hatago-native.service" ]]
		echo "Docker legacy device-setup: new installer with v0.31.0-only mirror passed"
		;;
	device)
		SELF_HOST_BINARY_ONLY=1 bash /fixture/old-install.sh snapshot
		grep -qx "snapshot/self-host_snapshot_$target.tar.gz" /requests
		[[ ! -L /usr/local/bin/self-host && "$(self-host --version)" = "self-host $version" ]]
		cmp /usr/local/bin/self-host "/fixture/prebuilt/$target/hatago"
		cmp /usr/libexec/self-host/s6/s6-svscan "/fixture/prebuilt/$target/s6/bin/s6-svscan"
		echo "Docker v0.31.0 installer: snapshot legacy archive and self-host $version passed"
		;;
	deploy)
		SELF_HOST_BINARY_ONLY=1 bash /fixture/old-install.sh v0.31.0
		self-host -D /custom init --dns fixture.lan --host-ip 127.0.0.1 >/dev/null 2>&1
		cp -a /usr/local/bin/self-host /original
		cp "/fixture/prebuilt/$target/hatago" /root/hatago.next
		rm /stubs/curl
		cat > /stubs/systemctl <<'SH'
#!/bin/bash
set -eu
case "$*" in
	"is-active --quiet "*)
		[[ "$3" = "$PRIMARY" || -f /alias ]] && [[ -e /proc/$(cat /pid)/exe ]] ;;
	"show -p LoadState --value "*)
		if [[ "$5" = "$PRIMARY" || -f /alias ]]; then echo loaded; else echo not-found; fi ;;
	"show -p Id --value "*) echo "$PRIMARY" ;;
	"show -p ExecStart --value "*)
		echo "{ path=$BIN_DIR/${PRIMARY%.service} ; argv[]=... }" ;;
	"restart $PRIMARY")
		echo "$*" >> /calls
		if [[ -f /fail ]]; then rm /fail; exit 1; fi
		if [[ -f /pid && -e /proc/$(cat /pid)/exe ]]; then
			kill "$(cat /pid)"
			for ((i=0; i<100; i++)); do
				[[ ! -e /proc/$(cat /pid)/exe ]] && break
				sleep 0.05
			done
		fi
		SELF_HOST_LISTEN="127.0.0.1:$PORT" "$BIN_DIR/${PRIMARY%.service}" -D /custom serve --no-dns >/daemon.log 2>&1 &
		echo $! > /pid ;;
	*) exit 1 ;;
esac
SH
		chmod +x /stubs/systemctl
		export PRIMARY=self-host.service BIN_DIR=/usr/local/bin PORT=3722
		export HATAGO_DEPLOY_API=http://localhost:$PORT HATAGO_API=http://localhost:1 SELF_HOST_API=http://localhost:2
		systemctl restart "$PRIMARY"
		for ((i=0; i<100; i++)); do
			if curl -fs "$HATAGO_DEPLOY_API/console/" -o /dev/null; then break; fi
			sleep 0.1
		done
		: > /calls
		touch /alias
		bash /fixture/scripts/deploy-snapshot-host.sh push
		[[ "$(cat /calls)" = "restart self-host.service" ]]
		cmp /usr/local/bin/hatago /root/hatago.next
		cmp /usr/local/bin/self-host /root/hatago.next
		[[ -z "$(getcap "$helper")" ]]
		kill "$(cat /pid)"
		for ((i=0; i<100; i++)); do
			if ! systemctl is-active --quiet "$PRIMARY"; then break; fi
			sleep 0.05
		done
		if systemctl is-active --quiet "$PRIMARY"; then exit 1; fi
		cat > /stubs/rex <<'SH'
#!/bin/bash
set -eu
case "$3" in
	cp) cp "${4#:}" "${5#:}" ;;
	run) unset HATAGO_DEPLOY_API; bash "${!#}" ;;
	*) exit 1 ;;
esac
SH
		chmod +x /stubs/rex
		(cd /fixture && bash scripts/deploy-snapshot.sh fixture --rollback) | tee /probe
		grep -Fxq "Probing $HATAGO_DEPLOY_API/console/ for $PRIMARY" /probe
		systemctl is-active --quiet "$PRIMARY"
		cmp /usr/local/bin/self-host /original
		[[ ! -e /usr/local/bin/hatago ]]
		touch /fail
		if bash /fixture/scripts/deploy-snapshot-host.sh push; then exit 1; fi
		cmp /usr/local/bin/self-host /original
		[[ ! -e /usr/local/bin/hatago ]]
		mv /usr/local/bin/self-host /usr/bin/hatago
		echo local-hatago > /usr/local/bin/hatago
		echo local-self-host > /usr/local/bin/self-host
		sha256sum /usr/local/bin/{hatago,self-host} /usr/bin/hatago "$helper" > /before
		export PRIMARY=hatago.service BIN_DIR=/usr/bin PORT=3721
		unset HATAGO_DEPLOY_API
		rm /alias
		: > /calls
		bash /fixture/scripts/deploy-snapshot-host.sh push
		[[ "$(cat /calls)" = "restart hatago.service" ]]
		for path in /usr/{local/bin,bin}/{hatago,self-host} "$helper"; do
			cmp "$path" /root/hatago.next
		done
		(cd /fixture && bash scripts/deploy-snapshot.sh fixture --rollback) | tee /probe
		grep -Fxq "Probing http://127.0.0.1:3721/console/ for $PRIMARY" /probe
		sha256sum --quiet -c /before
		[[ ! -e /usr/bin/self-host && ! -f "$root/config.json" ]]
		kill "$(cat /pid)"
		echo "Docker snapshot deploy: no root key, inactive unit rollback, both prefixes, single-unit restart and automatic rollback passed"
		;;
	fresh)
		mkdir -p /run/systemd/system
		HATAGO_PUBLIC_ZONE="" HATAGO_NATIVE=1 SELF_HOST_NATIVE=0 bash /fixture/install.sh snapshot
		cmp "$units/hatago-native.service" /fixture/assets/linux/hatago-native.service
		[[ "$(readlink "$units/self-host-native.service")" = hatago-native.service ]]
		[[ "$(cat /calls)" = $'daemon-reload\nenable --now hatago-native.service' ]]
		mkdir -p /var/lib/hatago/{native/services/another-platform,native-data/ours}
		hatago uninstall --force
		[[ ! -e /var/lib/hatago/native-data && -d /var/lib/hatago/native/services/another-platform ]]
		cmp "$units/hatago-native.service" /fixture/assets/linux/hatago-native.service
		[[ -x "$helper" && -L "$units/self-host-native.service" ]]
		echo "Docker fresh Host: native unit, legacy alias and shared supervision preserved during uninstall, own data removed"
		;;
	upgrade)
		SELF_HOST_BINARY_ONLY=1 bash /fixture/old-install.sh v0.31.0
		cp -a /usr/local/bin/self-host /root/original
		self-host init --dns test.lan --host-ip 127.0.0.1 >/dev/null 2>&1
		self-host init --show-key > /key
		[[ -s /key && -s "$root/config.json" && -s "$root/certs/ca.pem" ]]
		python3 - "$root/state/platform.db" <<'PY'
import json, sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    assert db.execute("SELECT value FROM settings WHERE key='api_key'").fetchone()[0] == open("/key").read().strip()
    app = dict(id="fixture", name="fixture", hostname="fixture.test.lan", aliases=[], image="example", status="stopped", source="image")
    db.execute("INSERT INTO records VALUES ('application', ?, ?, datetime('now'))", (app["id"], json.dumps(app)))
PY
		mkdir -p /etc/self-host /var/lib/self-host/native /run/systemd/system
		echo SELF_HOST_DNS=test.lan > /etc/self-host/env
		echo slot > /var/lib/self-host/native/sentinel
		printf '[Service]\nEnvironmentFile=/etc/self-host/env\nExecStart=/usr/local/bin/self-host serve\n' > "$units/self-host.service"
		sed 's|/usr/bin/self-host|/usr/local/bin/self-host|' /fixture/assets/linux/self-host-native.service > "$units/self-host-native.service"
		sha256sum "$units"/self-host*.service /etc/self-host/env /var/lib/self-host/native/sentinel \
			"$root"/{state/platform.db,config.json,certs/*} > /before
		export SELF_HOST_BINARY_ONLY=1 HATAGO_BINARY_ONLY="" SELF_HOST_NATIVE=1 HATAGO_NATIVE=1
		export SELF_HOST_DATA_DIR=/wrong HATAGO_DATA_DIR="" SELF_HOST_PUBLIC_ZONE=wrong HATAGO_PUBLIC_ZONE=""
		for _ in 1 2; do
			bash /fixture/install.sh snapshot
			check_files /usr/local/bin
			[[ -z "$(getcap "$helper")" ]]
			[[ "$(getcap /usr/local/bin/hatago)" = *cap_net_bind_service=ep ]]
			for command in hatago self-host; do "$command" init --show-key | cmp /key -; done
			[[ ! -e /wrong && ! -e "$HOME/.config/hatago" && ! -e /var/lib/hatago ]]
			[[ "$(readlink "$units/hatago.service")" = self-host.service ]]
			[[ "$(readlink "$units/hatago-native.service")" = self-host-native.service ]]
			[[ "$(cat /calls)" = daemon-reload ]]
			sha256sum --quiet -c /before
		done
		mkdir -p /var/lib/hatago/native
		hatago init --show-key | cmp /key -
		hatago -D "$root" init --show-key | cmp /key -
		rmdir /var/lib/hatago/native /var/lib/hatago
		sha256sum /usr/local/bin/{hatago,self-host} "$helper" > /installed
		sed -i '/  hatago_/s/^[a-f0-9]\{64\}/0000000000000000000000000000000000000000000000000000000000000000/' /mirror/snapshot/checksums.txt
		if bash /fixture/install.sh snapshot >/bad 2>&1; then exit 1; fi
		grep -q 'Checksum mismatch' /bad
		sha256sum --quiet -c /installed
		if grep -q 'snapshot/self-host_' /requests; then exit 1; fi
		cp -a /root/original /usr/local/bin/self-host
		unset SELF_HOST_DATA_DIR HATAGO_DATA_DIR
		self-host init --show-key | cmp /key -
		sha256sum --quiet -c /before
		echo "Docker Linux upgrade: real SQLite, keys, app, certs, units, aliases, env precedence, rerun, checksum rejection and rollback passed"
		;;
	*) exit 2 ;;
esac
