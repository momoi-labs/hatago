#!/usr/bin/env bash
set -euo pipefail

prebuilt="${HATAGO_PREBUILT_DIR-${SELF_HOST_PREBUILT_DIR-prebuilt}}"
: "${prebuilt:?Missing prebuilt directory}"
mkdir dist
for dir in "$prebuilt"/*/; do
  target=$(basename "$dir")
  HATAGO_PREBUILT_DIR="$prebuilt" ./scripts/release-cargo.sh build --target="$target"
  release="target/$target/release"
  cp "$release/hatago" "$release/self-host"
  for name in hatago self-host; do
    tar czf "dist/${name}_snapshot_$target.tar.gz" LICENSE -C "$release" "$name" s6
  done
done
(cd dist && sha256sum -- *.tar.gz > checksums.txt)
