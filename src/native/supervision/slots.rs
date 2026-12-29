use crate::compat;
use std::path::Path;

const SLOT_NAMES: [compat::Names; 4] = [
    compat::SLOT,
    compat::REPLICA_INDEX,
    compat::REPLICAS,
    compat::SLOT_DIR,
];

pub const SLOT_ENV_VARS: [&str; 8] = [
    compat::SLOT.0,
    compat::SLOT.1,
    compat::REPLICA_INDEX.0,
    compat::REPLICA_INDEX.1,
    compat::REPLICAS.0,
    compat::REPLICAS.1,
    compat::SLOT_DIR.0,
    compat::SLOT_DIR.1,
];

pub fn is_slot_variable(key: &str) -> bool {
    SLOT_ENV_VARS.contains(&key)
}

pub fn slot_environment(slot: u32, replicas: u32, slot_dir: &Path) -> Vec<(String, String)> {
    let mut environment = Vec::new();
    inject_slot_environment(&mut environment, slot, replicas, slot_dir);
    environment
}

pub(super) fn inject_slot_environment(
    environment: &mut Vec<(String, String)>,
    slot: u32,
    replicas: u32,
    slot_dir: &Path,
) {
    if replicas > 1 {
        environment.retain(|(key, _)| !is_slot_variable(key));
    }
    let values = [
        slot.to_string(),
        slot.to_string(),
        replicas.to_string(),
        slot_dir.display().to_string(),
    ];
    for (pair, default) in SLOT_NAMES.into_iter().zip(values) {
        let value = pair
            .keys()
            .into_iter()
            .find_map(|key| {
                environment
                    .iter()
                    .find(|(k, _)| k == key)
                    .map(|(_, v)| v.clone())
            })
            .unwrap_or(default);
        for key in pair.keys() {
            if !environment.iter().any(|(k, _)| k == key) {
                environment.push((key.to_owned(), value.clone()));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slot_environment_injects_all_metadata_vars() {
        let env = slot_environment(
            2,
            4,
            Path::new("/var/lib/self-host/native-data/app/slots/2"),
        );
        assert_eq!(env.len(), 8);
        for (pair, expected) in SLOT_NAMES.into_iter().zip([
            "2",
            "2",
            "4",
            "/var/lib/self-host/native-data/app/slots/2",
        ]) {
            for key in pair.keys() {
                assert!(env.contains(&(key.into(), expected.into())));
            }
        }
        let mut legacy = vec![("SELF_HOST_SLOT".into(), "saved".into())];
        inject_slot_environment(&mut legacy, 1, 1, Path::new("home"));
        assert!(legacy.contains(&("HATAGO_SLOT".into(), "saved".into())));
        inject_slot_environment(&mut legacy, 2, 4, Path::new("home"));
        assert!(legacy.contains(&("HATAGO_SLOT".into(), "2".into())));
        assert!(legacy.contains(&("SELF_HOST_SLOT".into(), "2".into())));
    }
}
