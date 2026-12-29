#!/usr/bin/env bash
set -euo pipefail

usage() {
	cat <<'EOF'
Usage: mise run deploy-snapshot SERVER [--stage | --rollback]

Builds this checkout for SERVER, a Rex host label. The target follows the
server: its OS, CPU and, on Linux, its glibc version. The binary goes over
with Rex and is installed the way install.sh does. The service restarts,
and when /console/ does not answer the previous binary goes back.

  --stage     build, copy and run --version on SERVER, without installing
  --rollback  put back the binary from before the last push

HATAGO_DEPLOY_API sets the base URL for the /console/ probe on SERVER.
Only Linux servers are supported, x86_64 and aarch64.
EOF
}

host=
mode=push
while [ $# -gt 0 ]; do
	case "$1" in
		--stage) mode=stage ;;
		--rollback) mode=rollback ;;
		-h|--help) usage; exit 0 ;;
		-*) usage >&2; exit 2 ;;
		*) [ -z "$host" ] || { usage >&2; exit 2; }; host="$1" ;;
	esac
	shift
done
[ -n "$host" ] || { usage >&2; exit 2; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

remote() {
	local label="$1" script="$2"
	cat > "$work/$label.sh" <<EOF
exec > /root/$label.log 2>&1
set -euo pipefail
$script
echo "__ok__"
EOF
	rex -S "$host" cp "$work/$label.sh" ":/root/$label.sh" >/dev/null
	rex -S "$host" run --wait --focus=false --label "$label" -- bash "/root/$label.sh" >/dev/null 2>&1 || true
	rex -S "$host" cp ":/root/$label.log" "$work/$label.log" >/dev/null
	grep -vx "__ok__" "$work/$label.log" || true
	grep -qx "__ok__" "$work/$label.log"
}

deploy() {
	local api
	printf -v api '%q' "${HATAGO_DEPLOY_API-}"
	remote "hatago-$mode" "(set -- $mode
HATAGO_DEPLOY_API=$api
$(cat scripts/deploy-snapshot-host.sh))"
}

if [ "$mode" = rollback ]; then
	deploy
	exit
fi

remote sh-detect '
echo "os $(uname -s)"
echo "arch $(uname -m)"
if [ "$(uname -s)" = Linux ]; then
	echo "glibc $(ldd --version | head -1 | grep -oE "[0-9]+\.[0-9]+$")"
fi' > "$work/detect"
os=$(awk '$1 == "os" {print $2}' "$work/detect")
arch=$(awk '$1 == "arch" {print $2}' "$work/detect")
glibc=$(awk '$1 == "glibc" {print $2}' "$work/detect")

case "$os-$arch" in
	Linux-x86_64) target=x86_64-unknown-linux-gnu ;;
	Linux-aarch64) target=aarch64-unknown-linux-gnu ;;
	Darwin-*)
		echo "$host is macOS ($arch). Use a snapshot release for now." >&2
		exit 1
		;;
	*)
		echo "$host has an unsupported platform: $os $arch" >&2
		exit 1
		;;
esac
[ -n "$glibc" ] || { echo "could not read the glibc version on $host" >&2; exit 1; }
echo "$host: $os $arch, glibc $glibc -> $target"

rustup target list --installed | grep -qx "$target" || rustup target add "$target"

echo "building console..."
(cd console && { [ -d node_modules ] || npm ci --silent; } && npm run build --silent) > "$work/console.log" 2>&1 || {
	cat "$work/console.log" >&2
	exit 1
}

echo "building $target.$glibc..."
cargo zigbuild --release --locked --target "$target.$glibc" --quiet
binary="${CARGO_TARGET_DIR:-target}/$target/release/hatago"
revision=$(git rev-parse --short HEAD)$(git diff --quiet HEAD || echo "-dirty")

echo "copying $revision to $host..."
rex -S "$host" cp "$binary" ":/root/hatago.next" >/dev/null

remote sh-stage "
chmod 755 /root/hatago.next
/root/hatago.next --version
echo '$revision' > /root/hatago.next.rev"

[ "$mode" = stage ] && exit

deploy
