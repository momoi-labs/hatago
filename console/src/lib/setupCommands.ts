export type SetupPlatform = "macos" | "linux";

function quote(value: string): string {
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}

function reuseLegacyFile(current: string, legacy: string): string {
  return `f=${quote(current)}; [ ! -e ${quote(legacy)} ] || f=${quote(legacy)}`;
}

export function dnsCommand(platform: SetupPlatform, ip: string, suffix: string): string {
  if (platform === "macos") {
    return `sudo mkdir -p /etc/resolver && printf 'nameserver %s\\n' ${quote(ip)} | sudo tee ${quote(`/etc/resolver/${suffix}`)} && sudo dscacheutil -flushcache`;
  }
  const delegate = (name: string) => `/etc/systemd/dns-delegate.d/${name}-${suffix}.dns-delegate`;
  return `([ "$(systemctl --version 2>/dev/null | awk 'NR==1 {print int($2)}')" -ge 258 ] 2>/dev/null || { printf 'Requires systemd 258+; point %s to %s in your router or DNS resolver.\\n' ${quote(`~${suffix}`)} ${quote(ip)} >&2; exit 1; }; ${reuseLegacyFile(delegate("hatago"), delegate("self-host"))}; sudo mkdir -p /etc/systemd/dns-delegate.d && printf '[Delegate]\\nDNS=%s\\nDomains=~%s\\nDefaultRoute=no\\n' ${quote(ip)} ${quote(suffix)} | sudo tee "$f" >/dev/null && sudo systemctl reload-or-restart systemd-resolved)`;
}

export function installReleaseCommand(versionTag: string): string {
  return `curl -fsSL https://raw.githubusercontent.com/momoi-labs/self-host/main/install.sh | HATAGO_BINARY_ONLY=1 SELF_HOST_BINARY_ONLY=1 bash -s -- ${quote(versionTag)}`;
}

export function installLocalCommand(platform: SetupPlatform, binaryUrl: string, sha256: string, arch: string): string {
  const checksumTool = platform === "linux" ? "sha256sum -c -" : "shasum -a 256 -c -";
  return `([ "$(uname -m | sed 's/aarch64/arm64/; s/amd64/x86_64/')" = ${quote(arch)} ] || { echo 'Architecture mismatch' >&2; exit 1; }; d=$(mktemp -d) || exit 1; trap 'rm -rf "$d"' EXIT; curl -fsSL ${quote(binaryUrl)} -o "$d/hatago" && printf '%s  %s\\n' ${quote(sha256)} "$d/hatago" | ${checksumTool} && sudo install -d -m 755 /usr/local/bin && sudo install -m 755 "$d/hatago" /usr/local/bin/hatago && sudo install -m 755 "$d/hatago" /usr/local/bin/self-host)`;
}

export function trustCliCommand(from: string, fingerprint: string): string {
  return `hatago trust-ca --from ${quote(from)} --fingerprint ${quote(fingerprint)}`;
}

export function trustNativeCommand(platform: SetupPlatform, caUrl: string, fingerprint: string): string {
  const verified = `d=$(mktemp -d) || exit 1; trap 'rm -rf "$d"' EXIT; curl -fsSL ${quote(caUrl)} -o "$d/raw.pem" && openssl x509 -in "$d/raw.pem" -out "$d/ca.pem" && [ "$(openssl x509 -in "$d/ca.pem" -noout -fingerprint -sha256 | sed 's/.*=//')" = ${quote(fingerprint)} ]`;
  if (platform === "macos") {
    return `(${verified} && sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "$d/ca.pem")`;
  }
  const copyTo = (dir: string, refresh: string) =>
    `${reuseLegacyFile(`${dir}/hatago-ca.crt`, `${dir}/self-host.crt`)}; sudo cp "$d/ca.pem" "$f" && sudo ${refresh}`;
  return `(${verified} && if [ -f /etc/arch-release ]; then sudo trust anchor --store "$d/ca.pem"; elif command -v update-ca-trust >/dev/null 2>&1; then ${copyTo("/etc/pki/ca-trust/source/anchors", "update-ca-trust")}; else ${copyTo("/usr/local/share/ca-certificates", "update-ca-certificates")}; fi)`;
}
