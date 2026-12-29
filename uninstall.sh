#!/usr/bin/env bash
set -euo pipefail

BINARY="hatago"
FORCE="${HATAGO_FORCE-${SELF_HOST_FORCE-}}"
DELETE_VM="${HATAGO_DELETE_VM-${SELF_HOST_DELETE_VM-}}"
REQUESTED_DIR="${HATAGO_DATA_DIR-${SELF_HOST_DATA_DIR-}}"
WATCHDOG="self-host-colima"
INSTALL_DIR="${INSTALL_DIR:-/usr/local/bin}"

PLATFORM_LABEL="dev.momoi.self-host"
DAEMON_DIR="/Library/LaunchDaemons"

SOCKET_VMNET_PREFIX="/opt/socket_vmnet"
VMNET_SOCKET="/var/run/self-host-vmnet.sock"

DATA_DIR=""

# Homebrew's bin is not on a non-login PATH, and this runs over SSH as often
# as in Terminal. Without this, `docker` and `colima` look absent and the
# cleanup quietly leaves the containers and the VM behind.
for dir in /opt/homebrew/bin /usr/local/bin; do
	if [ -d "$dir" ]; then
		case ":$PATH:" in
			*":$dir:"*) ;;
			*) PATH="$PATH:$dir" ;;
		esac
	fi
done
export PATH

main() {
	if [ "${1-}" = --help ]; then
		cat <<'EOF'
Usage: bash uninstall.sh

Remove the macOS Host, including Applications, volumes, certificates and
launchd configuration. The Colima VM survives by default.

INSTALL_DIR           Executable directory (default /usr/local/bin)
HATAGO_DATA_DIR       Override the installed Platform data directory
HATAGO_FORCE          Set to 1 to skip confirmation
HATAGO_DELETE_VM      Set to 1 to delete the Colima VM too

Each HATAGO_* setting takes precedence over SELF_HOST_*, even when empty.
EOF
		return
	fi
	if [ "$(uname -s)" != "Darwin" ]; then
		echo "this cleanup undoes the macOS bootstrap; nothing to do here." >&2
		exit 1
	fi

	# A data directory that was given goes to the uninstall as given, even at the
	# default path: given, it holds the machines' disks too.
	if [ ! -x "$INSTALL_DIR/hatago" ]; then BINARY=self-host; fi
	PLATFORM_LABEL=$(installed_label "")
	COLIMA_LABEL=$(installed_label .colima)
	VMNET_LABEL=$(installed_label .vmnet)
	NATIVE_LABEL=$(installed_label .native)
	local given
	given="$(data_dir)"
	DATA_DIR="${given:-$HOME/.config/$BINARY}"
	if [ -n "$given" ]; then
		export HATAGO_DATA_DIR="$given" SELF_HOST_DATA_DIR="$given"
	else
		unset HATAGO_DATA_DIR SELF_HOST_DATA_DIR
		if [ "$BINARY" = hatago ]; then
			DATA_DIR=$(default_data_dir)
		fi
	fi
	confirm

	# Until the end, the LaunchDaemon's plist stays: it names the data
	# directory, so a run that stops halfway, for Full Disk Access say, can
	# be run again and find it.
	if [ -n "$given" ]; then
		trap '[ "$?" -eq 0 ] || echo "Run this again with HATAGO_DATA_DIR=\"${DATA_DIR}\" to finish." >&2' EXIT
	fi

	# The daemon stops first. launchd would otherwise restart it between the
	# steps below, and `serve` brings the Platform Infra back up.
	stop_daemon "$PLATFORM_LABEL"
	# The Platform's own uninstall needs Docker and the native helper, so
	# both are still up.
	uninstall_platform
	remove_native
	remove_daemon "$COLIMA_LABEL"
	delete_vm
	remove_vmnet
	remove_daemon "$PLATFORM_LABEL"

	remove_binary
	remove_logs

	summary
}

installed_label() {
	local label="dev.momoi.hatago$1" legacy="dev.momoi.self-host$1"
	if [ -f "$DAEMON_DIR/$label.plist" ]; then
		if [ -f "$DAEMON_DIR/$legacy.plist" ]; then
			echo "Both $label and $legacy exist. Resolve the duplicate services before uninstalling." >&2
			exit 1
		fi
		echo "$label"
	else
		echo "$legacy"
	fi
}

default_data_dir() {
	local dir entry selected=""
	for dir in "$HOME/.config/hatago" "$HOME/.config/self-host"; do
		for entry in state/platform.db state/platform.json config.json dns.json certs; do
			[ -e "$dir/$entry" ] || continue
			if [ -n "$selected" ] && [ ! "$dir" -ef "$selected" ]; then
				echo "Both $selected and $dir contain data. Select one with HATAGO_DATA_DIR." >&2
				exit 1
			fi
			selected="$dir"
			break
		done
	done
	echo "${selected:-$HOME/.config/hatago}"
}

data_dir() {
	local plist="$DAEMON_DIR/${PLATFORM_LABEL}.plist" found="$REQUESTED_DIR"
	if [ -z "$found" ] && [ -f "$plist" ]; then
		found="$(/usr/libexec/PlistBuddy -c "Print :EnvironmentVariables:HATAGO_DATA_DIR" "$plist" 2>/dev/null ||
			/usr/libexec/PlistBuddy -c "Print :EnvironmentVariables:SELF_HOST_DATA_DIR" "$plist" 2>/dev/null || true)"
	fi
	echo "$found"
}

confirm() {
	if [ "$FORCE" = "1" ]; then
		return
	fi

	echo "This removes from this Mac:"
	echo "  - everything the Platform created: Applications with their data and images,"
	echo "    Virtual machines, native Applications and their accounts, the CA in the"
	echo "    System Keychain, its /etc/resolver files and ${DATA_DIR}"
	echo "  - every LaunchDaemon the installer wrote, so nothing starts at boot"
	echo "  - the bridged network for machines: socket_vmnet in ${SOCKET_VMNET_PREFIX} and its socket"
	echo "  - the native helper, supervisor and sudoers grant"
	echo "  - hatago, self-host and ${WATCHDOG} in ${INSTALL_DIR} and the logs"
	if [ "$DELETE_VM" = "1" ]; then
		echo "  - the Colima VM and everything else inside it"
	else
		echo "The Colima VM stays. Set HATAGO_DELETE_VM=1 to remove it."
	fi

	local answer=""
	if [ -t 0 ]; then
		printf "Continue? [y/N] "
		read -r answer
	elif [ -c /dev/tty ]; then
		printf "Continue? [y/N] "
		read -r answer </dev/tty
	else
		echo "no terminal to confirm on; set HATAGO_FORCE=1 to proceed." >&2
		exit 1
	fi

	case "$answer" in
		y|Y) ;;
		*) echo "Cancelled."; exit 1 ;;
	esac
}

stop_daemon() {
	local label="$1"

	if [ ! -f "$DAEMON_DIR/${label}.plist" ]; then
		return
	fi
	echo "stopping LaunchDaemon ${label} (requires sudo)..."
	sudo launchctl bootout "system/${label}" >/dev/null 2>&1 || true
}

# What the Platform created, `self-host uninstall` removes: Applications,
# their data and images, Virtual machines, native Applications and their
# accounts, the data directory, the CA and the resolver files. It needs
# Docker, which is why the Colima daemon is still up at this point.
uninstall_platform() {
	if [ ! -x "$INSTALL_DIR/$BINARY" ]; then
		echo "no ${BINARY} in ${INSTALL_DIR}; skipping what the Platform created."
		return
	fi
	if ! docker info >/dev/null 2>&1; then
		echo "Docker does not answer, so the Platform's containers and data stay." >&2
		echo "Start the runtime, then run this script again." >&2
		exit 1
	fi
	"$INSTALL_DIR/$BINARY" uninstall --force
}

remove_daemon() {
	local label="$1"

	if [ ! -f "$DAEMON_DIR/${label}.plist" ]; then
		return
	fi
	echo "removing LaunchDaemon ${label} (requires sudo)..."
	sudo launchctl bootout "system/${label}" >/dev/null 2>&1 || true
	sudo rm -f "$DAEMON_DIR/${label}.plist"
}

remove_native() {
	local helper=/Library/PrivilegedHelperTools/dev.momoi.self-host
	# The helper and its accounts are the whole Mac's, so the binary leaves
	# them to the Platform in the default places. This script removes the
	# helper either way, so its accounts and their data go first.
	if [ -f "$helper" ]; then
		echo "removing native Application accounts (requires sudo; macOS may ask for Full Disk Access)..."
		sudo "$helper" native-uninstall
	fi
	# The helper's records and supervision tree, and the data its accounts
	# kept, all live here.
	sudo rm -rf "/Library/Application Support/self-host"
	remove_daemon "$NATIVE_LABEL"
	sudo rm -f /private/etc/sudoers.d/self-host-native "$helper"
	sudo rm -rf /Library/PrivilegedHelperTools/dev.momoi.self-host.s6 \
		/Library/PrivilegedHelperTools/dev.momoi.self-host.s6-licenses
}

delete_vm() {
	if [ "$DELETE_VM" != "1" ]; then
		return
	fi
	if ! command -v colima >/dev/null 2>&1; then
		echo "colima not found, so the VM stays. Delete it with 'colima delete'." >&2
		return
	fi
	echo "deleting the Colima VM..."
	colima delete --force || true
}

# The bridged network for machines: the daemon, the socket it opened and the
# binary the installer built. Only the binary and the directories that leaves
# empty; anything else under the prefix is not the installer's to delete.
remove_vmnet() {
	remove_daemon "$VMNET_LABEL"

	if [ -e "$VMNET_SOCKET" ]; then
		echo "removing ${VMNET_SOCKET} (requires sudo)..."
		sudo rm -f "$VMNET_SOCKET"
	fi

	if [ -d "$SOCKET_VMNET_PREFIX" ]; then
		echo "removing ${SOCKET_VMNET_PREFIX}/bin/socket_vmnet (requires sudo)..."
		sudo rm -f "$SOCKET_VMNET_PREFIX/bin/socket_vmnet"
		sudo rmdir "$SOCKET_VMNET_PREFIX/bin" "$SOCKET_VMNET_PREFIX" 2>/dev/null || true
	fi
}

# The binary and the Colima watchdog the installer wrote beside it.
remove_binary() {
	local name
	for name in hatago self-host "$WATCHDOG"; do
		[ -f "$INSTALL_DIR/$name" ] || continue
		echo "removing ${INSTALL_DIR}/${name}..."
		if [ -w "$INSTALL_DIR" ]; then
			rm -f "$INSTALL_DIR/$name"
		else
			sudo rm -f "$INSTALL_DIR/$name"
		fi
	done
}

remove_logs() {
	rm -rf "$HOME/Library/Logs/self-host"
}

summary() {
	echo
	echo "The Host is clean. What this did not touch:"
	if [ "$DELETE_VM" != "1" ]; then
		echo "  - the Colima VM and its profile (HATAGO_DELETE_VM=1 removes them)"
	fi
	echo "  - Homebrew and the colima, docker and docker-compose packages"
	echo "  - the CA on any Consumer that trusted it; remove it there too"
	echo "  - the DNS server other machines point at, if you changed the router"
}

main "$@"
