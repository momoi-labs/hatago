#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
target=x86_64-unknown-linux-gnu
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target}"
release="$CARGO_TARGET_DIR/$target/release"
cache="$CARGO_TARGET_DIR/upgrade-fixtures"
mkdir -p "$cache/legacy"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work"/{scripts,assets/linux,crates/console-assets,prebuilt/"$target"}
git show 82414175:install.sh > "$work/old-install.sh"
cp install.sh LICENSE Cargo.toml "$work/"
cp scripts/{release-s6,release-cargo,test-upgrade-container,test-release-s6,deploy-snapshot,deploy-snapshot-host}.sh "$work/scripts/"
cp assets/linux/* "$work/assets/linux/"
cp crates/console-assets/Cargo.toml "$work/crates/console-assets/"

(
	cd "$cache/legacy"
	for asset in checksums.txt "self-host_v0.31.0_$target.tar.gz" self-host-bin_0.31.0_amd64.deb; do
		if [[ ! -s "$asset" ]]; then
			curl -fsSL --retry 3 "https://github.com/momoi-labs/self-host/releases/download/v0.31.0/$asset" -o "$asset.part"
			mv "$asset.part" "$asset"
		fi
	done
	sha256sum --check --ignore-missing checksums.txt
)
if [[ ! -s "$cache/tools.tar" ]]; then
	docker run --rm ubuntu:24.04 bash -ec '
		apt-get update -qq >&2
		apt-get install -y -qq --no-install-recommends --download-only curl python3 libcap2-bin >&2
		cd /var/cache/apt/archives && tar cf - *.deb
	' > "$cache/tools.part"
	mv "$cache/tools.part" "$cache/tools.tar"
fi

cargo zigbuild --locked --release --bin hatago --target "$target.2.39"
HATAGO_PREBUILT_DIR="" scripts/release-s6.sh "$target" > "$work/s6.log" 2>&1 || { tail -30 "$work/s6.log"; exit 1; }
cp -R "$release"/{hatago,s6} "$work/prebuilt/$target/"
python3 - "$target" "$(git rev-parse --short HEAD)" > "$work/.goreleaser.yml" <<'PY'
import json, sys, yaml
target, head = sys.argv[1:]
with open(".goreleaser.yml") as file:
    config = yaml.safe_load(file)
config["builds"] = [build for build in config["builds"] if target in build["targets"]]
config["builds"][0]["targets"] = [target]
config["archives"] = [archive for archive in config["archives"] if archive["id"] in ("linux", "legacy-" + target)]
del config["homebrew_casks"]
config["snapshot"] = {"version_template": "0.32.0-SNAPSHOT-" + head}
json.dump(config, sys.stdout)
PY
(
	cd "$work"
	export HATAGO_PREBUILT_DIR="$work/prebuilt" CARGO_TARGET_DIR="$work/target"
	goreleaser release --snapshot --clean --skip=publish
	cd dist
	sha256sum --check checksums.txt
)
for scenario in legacy device upgrade fresh deploy deb; do
	docker run --rm --network none -v "$work:/fixture:ro" -v "$cache:/cache:ro" \
		ubuntu:24.04 bash /fixture/scripts/test-upgrade-container.sh "$scenario"
done
docker run --rm --network none -e HATAGO_RELEASE_TEST=1 -v "$work:/fixture:ro" \
	ubuntu:24.04 bash /fixture/scripts/test-release-s6.sh "/fixture/prebuilt/$target/s6" /fixture/install.sh
