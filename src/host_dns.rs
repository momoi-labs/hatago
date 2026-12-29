//! Persistent DNS routing on the Host: systemd-resolved on Linux, a
//! `/etc/resolver` file on macOS.

use std::collections::BTreeSet;
use std::net::{IpAddr, SocketAddr};

/// The address this Host's resolver sends DNS Suffix queries to: loopback on
/// macOS, where the daemon answers on every interface (ADR-0017), and the
/// Host IP on Linux, where systemd-resolved routes through the dummy link.
pub fn host_nameserver(_host_ip: &str) -> anyhow::Result<SocketAddr> {
    #[cfg(target_os = "macos")]
    let ip: IpAddr = "127.0.0.1".parse()?;
    #[cfg(not(target_os = "macos"))]
    let ip: IpAddr = _host_ip.parse()?;
    Ok(SocketAddr::new(ip, 53))
}

/// The file macOS's mDNSResponder reads to route one domain: the file is
/// named after the DNS Suffix and its `nameserver` line carries the queries.
/// The daemon answers on every interface on a Mac (ADR-0017), so loopback is
/// the one address that survives every LAN change.
pub fn resolver_file(suffix: &str) -> anyhow::Result<String> {
    crate::bootstrap::validate_dns_suffix(suffix).map_err(anyhow::Error::msg)?;
    anyhow::ensure!(
        suffix
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'.' || byte == b'-'),
        "DNS Suffix must contain only letters, digits, dots and hyphens"
    );
    Ok(
        "# Managed by hatago; re-run 'hatago setup-dns' to change it.\n\
         nameserver 127.0.0.1\n"
            .to_string(),
    )
}

pub(crate) fn local_nameservers() -> BTreeSet<String> {
    let mut local: BTreeSet<String> = crate::host_addresses::interfaces()
        .unwrap_or_default()
        .into_iter()
        .map(|interface| interface.address.to_string())
        .collect();
    local.insert("127.0.0.1".into());
    local
}

pub(crate) fn managed_resolver(text: &str, suffix: &str, local: &BTreeSet<String>) -> bool {
    let marked = text.lines().any(|line| {
        ["hatago", "self-host"].iter().any(|name| {
            line.trim() == format!("# Managed by {name}; re-run '{name} setup-dns' to change it.")
                || line.trim() == format!("# {name}: routes {suffix} to this Host")
        })
    });
    let mut words = text.split_whitespace();
    marked
        || (words.next() == Some("nameserver")
            && words.next().is_some_and(|server| local.contains(server))
            && words.next().is_none())
}

#[cfg(any(target_os = "macos", test))]
fn check_resolver_target(dir: &std::path::Path, suffix: &str) -> anyhow::Result<()> {
    let path = dir.join(suffix);
    match std::fs::symlink_metadata(&path) {
        Ok(meta) => anyhow::ensure!(
            meta.is_file()
                && managed_resolver(
                    &std::fs::read_to_string(&path)?,
                    suffix,
                    &local_nameservers()
                ),
            "refusing to replace unmanaged resolver {}",
            path.display()
        ),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(error) => return Err(error.into()),
    }
    Ok(())
}

pub fn service_unit(suffix: &str, host_ip: &str) -> anyhow::Result<String> {
    unit_for("hatago", suffix, host_ip)
}

fn unit_for(name: &str, suffix: &str, host_ip: &str) -> anyhow::Result<String> {
    crate::bootstrap::validate_dns_suffix(suffix).map_err(anyhow::Error::msg)?;
    anyhow::ensure!(
        suffix
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'.' || byte == b'-'),
        "DNS Suffix must contain only letters, digits, dots and hyphens"
    );
    let host_ip: IpAddr = host_ip.parse()?;
    // resolved needs an IPv4 address on the dummy link to enable its DNS scope.
    Ok(format!(
        "[Unit]\n\
Description=DNS routing for the {name} Host\n\
Requires=systemd-resolved.service\n\
After=systemd-resolved.service\n\
PartOf=systemd-resolved.service\n\
\n\
[Service]\n\
Type=oneshot\n\
RemainAfterExit=yes\n\
ExecStart=-ip link add {name}-dns type dummy\n\
ExecStart=ip address replace 169.254.53.53/32 dev {name}-dns\n\
ExecStart=ip link set {name}-dns up\n\
ExecStart=resolvectl dns {name}-dns {host_ip}\n\
ExecStart=resolvectl domain {name}-dns ~{suffix}\n\
ExecStart=resolvectl default-route {name}-dns no\n\
ExecStop=-ip link delete {name}-dns\n\
\n\
[Install]\n\
WantedBy=multi-user.target\n"
    ))
}

#[cfg(target_os = "linux")]
fn unit_names(units: &std::path::Path) -> anyhow::Result<(&'static str, &'static str)> {
    let Some(name) = crate::host_layout::service(units, "dns")? else {
        return Ok(("hatago", "self-host"));
    };
    let unit = std::fs::read_to_string(units.join(format!("{name}-dns.service")))?;
    anyhow::ensure!(
        managed_suffix(&unit, name).is_some(),
        "refusing to replace unmanaged {name}-dns.service"
    );
    Ok(if name == "self-host" {
        ("self-host", "hatago")
    } else {
        ("hatago", "self-host")
    })
}

#[cfg(target_os = "linux")]
pub(crate) fn managed_suffix<'a>(unit: &'a str, name: &str) -> Option<&'a str> {
    let prefix = format!("ExecStart=resolvectl domain {name}-dns ~");
    let suffix = unit.lines().find_map(|line| line.strip_prefix(&prefix))?;
    let prefix = format!("ExecStart=resolvectl dns {name}-dns ");
    let ip = unit.lines().find_map(|line| line.strip_prefix(&prefix))?;
    (unit_for(name, suffix, ip).ok()? == unit).then_some(suffix)
}

#[cfg(target_os = "linux")]
pub fn install(suffix: &str, host_ip: &str) -> anyhow::Result<()> {
    use anyhow::Context;
    use std::io::{IsTerminal, Write};
    use std::process::Command;

    let units = std::path::Path::new("/etc/systemd/system");
    let (primary, alias) = unit_names(units)?;
    let unit = unit_for(primary, suffix, host_ip)?;
    let service = format!("{primary}-dns.service");
    let alias = format!("{alias}-dns.service");
    anyhow::ensure!(
        Command::new("systemctl")
            .args(["is-active", "--quiet", "systemd-resolved"])
            .status()?
            .success(),
        "setup-dns requires an active systemd-resolved service"
    );
    for program in ["ip", "resolvectl"] {
        Command::new(program)
            .arg("--help")
            .output()
            .with_context(|| format!("setup-dns requires {program}"))?;
    }

    let path = std::env::temp_dir().join(format!("hatago-dns-{}.service", rand::random::<u64>()));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)?;
    let result = (|| -> anyhow::Result<()> {
        file.write_all(unit.as_bytes())?;
        drop(file);

        // Read Platform state before elevation: sudo may change HOME. Only
        // the system service installation needs administrator privileges.
        let elevation = if std::io::stdin().is_terminal() {
            "sudo"
        } else {
            "pkexec"
        };
        println!("Requesting administrator privileges to install {service}...");
        let status = Command::new(elevation)
            .args(["sh", "-c", INSTALL_SCRIPT, "hatago-setup-dns"])
            .arg(&path)
            .arg(&service)
            .arg(&alias)
            .status()
            .context("could not request administrator privileges for DNS setup")?;
        anyhow::ensure!(
            status.success(),
            "DNS service installation failed ({status})"
        );
        println!("Installed and started {service}.");
        Ok(())
    })();
    let _ = std::fs::remove_file(path);
    result
}

#[cfg(target_os = "linux")]
const INSTALL_SCRIPT: &str = r#"set -eu
cd /etc/systemd/system
test ! -L "$2"
if ! cmp -s -- "$1" "$2"; then
    install -m 644 -- "$1" "$2"
fi
if [ ! -e "$3" ] && [ ! -L "$3" ]; then
    ln -s -- "$2" "$3"
fi
systemctl daemon-reload
systemctl enable "$2"
systemctl restart "$2""#;

#[cfg(target_os = "macos")]
pub fn install(suffix: &str, _host_ip: &str) -> anyhow::Result<()> {
    use anyhow::Context;
    use std::io::{IsTerminal, Write};
    use std::process::Command;

    let contents = resolver_file(suffix)?;
    check_resolver_target(std::path::Path::new("/etc/resolver"), suffix)?;
    // Everything is prepared before elevation: sudo may change HOME, and only
    // the resolver file under /etc needs administrator privileges.
    let path = std::env::temp_dir().join(format!("hatago-resolver-{}", rand::random::<u64>()));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)?;
    let result = (|| -> anyhow::Result<()> {
        file.write_all(contents.as_bytes())?;
        drop(file);

        // mDNSResponder watches /etc/resolver; the flush and the HUP make it
        // drop what it cached under the previous configuration.
        let command = format!(
            "mkdir -p /etc/resolver \
             && install -m 644 -- '{source}' '/etc/resolver/{suffix}' \
             && dscacheutil -flushcache \
             && killall -HUP mDNSResponder",
            source = path.display()
        );
        // sudo prompts in a terminal; without one, osascript asks through a
        // graphical administrator dialog instead. Both run the same command.
        println!("Requesting administrator privileges to write /etc/resolver/{suffix}...");
        let status = if std::io::stdin().is_terminal() {
            Command::new("sudo").args(["sh", "-c", &command]).status()
        } else {
            let dialog = format!(
                "do shell script \"{}\" with administrator privileges",
                command.replace('\\', "\\\\").replace('"', "\\\"")
            );
            Command::new("osascript").args(["-e", &dialog]).status()
        }
        .context("could not request administrator privileges for DNS setup")?;
        anyhow::ensure!(
            status.success(),
            "DNS resolver installation failed ({status})"
        );
        println!("Wrote /etc/resolver/{suffix} (nameserver 127.0.0.1) and flushed the DNS cache.");
        Ok(())
    })();
    let _ = std::fs::remove_file(path);
    result
}

pub async fn check(suffix: &str, host_ip: &str) -> anyhow::Result<()> {
    let expected: IpAddr = host_ip.parse()?;
    let name = format!("console.{suffix}");
    let addresses = tokio::time::timeout(
        std::time::Duration::from_secs(3),
        tokio::net::lookup_host((name.as_str(), 443)),
    )
    .await??;
    anyhow::ensure!(
        addresses
            .into_iter()
            .any(|address| address.ip() == expected),
        "{name} does not resolve to {expected}"
    );
    Ok(())
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn dns_adopts_a_managed_primary_without_claiming_unrelated_units() {
    use std::fs;
    use std::os::unix::fs::symlink;

    let units = std::env::temp_dir().join(format!("hatago-units-{:032x}", rand::random::<u128>()));
    fs::create_dir(&units).unwrap();
    assert_eq!(unit_names(&units).unwrap(), ("hatago", "self-host"));
    for (name, other) in [("hatago", "self-host"), ("self-host", "hatago")] {
        let primary = units.join(format!("{name}-dns.service"));
        let alias = units.join(format!("{other}-dns.service"));
        let unit = unit_for(name, "home.lan", "192.168.1.5").unwrap();
        fs::write(&primary, &unit).unwrap();
        assert_eq!(managed_suffix(&unit, name), Some("home.lan"));
        assert_eq!(unit_names(&units).unwrap(), (name, other));
        symlink(primary.file_name().unwrap(), &alias).unwrap();
        assert_eq!(unit_names(&units).unwrap(), (name, other));
        assert_eq!(fs::read_to_string(&primary).unwrap(), unit);
        fs::remove_file(&alias).unwrap();
        fs::write(&alias, "unrelated").unwrap();
        assert!(unit_names(&units).is_err());
        fs::remove_file(&primary).unwrap();
        assert!(unit_names(&units).is_err());
        fs::remove_file(&alias).unwrap();
        symlink("unrelated.service", &alias).unwrap();
        assert!(unit_names(&units).is_err());
        fs::remove_file(alias).unwrap();
    }
    fs::remove_dir(units).unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn setup_restarts_the_dns_oneshot_even_when_the_unit_is_unchanged() {
        let dir = std::env::temp_dir().join(format!("hatago-dns-{:032x}", rand::random::<u128>()));
        std::fs::create_dir(&dir).unwrap();
        let unit = "hatago-dns.service";
        std::fs::write(dir.join(unit), "unchanged").unwrap();
        let body = INSTALL_SCRIPT
            .strip_prefix("set -eu\ncd /etc/systemd/system\n")
            .unwrap();
        let script = format!("set -eu\nsystemctl() {{ echo \"$*\"; }}\n{body}");
        let output = std::process::Command::new("sh")
            .current_dir(&dir)
            .args([
                "-c",
                &script,
                "setup-dns",
                unit,
                unit,
                "self-host-dns.service",
            ])
            .output()
            .unwrap();
        std::fs::remove_dir_all(dir).unwrap();
        assert!(output.status.success());
        assert_eq!(
            output.stdout,
            b"daemon-reload\nenable hatago-dns.service\nrestart hatago-dns.service\n"
        );
    }

    #[test]
    fn rejects_values_that_could_inject_systemd_directives() {
        assert!(service_unit("home.lan\nExecStart=bad", "192.168.1.74").is_err());
        assert!(service_unit("home.lan", "192.168.1.74\nExecStart=bad").is_err());
        assert!(service_unit("home.lan", "console.home.lan").is_err());
    }

    #[test]
    fn rejects_values_that_could_escape_the_resolver_directory() {
        assert!(resolver_file("../etc/evil").is_err());
        assert!(resolver_file("home/lan").is_err());
        assert!(resolver_file("home.lan\nnameserver 9.9.9.9").is_err());
    }

    #[test]
    fn resolver_setup_preserves_foreign_files_and_rejects_links() {
        use std::fs;
        let dir =
            std::env::temp_dir().join(format!("hatago-resolvers-{:032x}", rand::random::<u128>()));
        fs::create_dir(&dir).unwrap();
        let target = dir.join("test.lan");
        let check = || check_resolver_target(&dir, "test.lan");
        check().unwrap();
        fs::write(&target, "nameserver 100.100.100.100\n").unwrap();
        assert!(check().is_err());
        let contents = resolver_file("test.lan").unwrap();
        for name in ["hatago", "self-host"] {
            fs::write(&target, contents.replace("hatago", name)).unwrap();
            check().unwrap();
        }
        fs::rename(&target, dir.join("other")).unwrap();
        std::os::unix::fs::symlink("other", &target).unwrap();
        assert!(check().is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn routes_the_suffix_through_loopback_without_baking_in_a_lan_address() {
        let file = resolver_file("test.lan").unwrap();
        assert_eq!(
            file,
            "# Managed by hatago; re-run 'hatago setup-dns' to change it.\n\
             nameserver 127.0.0.1\n"
        );
    }

    #[test]
    fn the_nameserver_is_loopback_on_macos_and_the_host_ip_elsewhere() {
        if !cfg!(target_os = "macos") {
            assert!(host_nameserver("console.home.lan").is_err());
        }
        let nameserver = host_nameserver("192.0.2.10").unwrap();
        assert_eq!(nameserver.port(), 53);
        if cfg!(target_os = "macos") {
            assert_eq!(nameserver.ip(), "127.0.0.1".parse::<IpAddr>().unwrap());
        } else {
            assert_eq!(nameserver.ip(), "192.0.2.10".parse::<IpAddr>().unwrap());
        }
    }

    #[test]
    fn routes_only_the_configured_suffix_and_survives_resolver_restarts() {
        let unit = service_unit("test.lan", "192.168.1.74").unwrap();
        assert!(unit.contains("ip address replace 169.254.53.53/32 dev hatago-dns\n"));
        assert!(unit.contains("resolvectl dns hatago-dns 192.168.1.74\n"));
        assert!(unit.contains("resolvectl domain hatago-dns ~test.lan\n"));
        assert!(unit.contains("resolvectl default-route hatago-dns no\n"));
        assert!(unit.contains("PartOf=systemd-resolved.service\n"));
        assert!(unit.contains("WantedBy=multi-user.target\n"));
        assert!(!unit.contains("home.lan"));
        assert!(!unit.contains("hatago serve"));
    }

    #[tokio::test]
    async fn check_rejects_a_name_resolving_to_a_different_address() {
        assert!(check("localhost", "192.0.2.1").await.is_err());
    }
}
