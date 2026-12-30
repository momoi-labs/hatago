use std::env;
use std::ffi::OsString;

pub fn selected(new: &'static str, old: &'static str) -> &'static str {
    if env::var_os(new).is_some() || env::var_os(old).is_none() {
        new
    } else {
        old
    }
}

pub fn value_os(new: &str, old: &str) -> Option<OsString> {
    env::var_os(new).or_else(|| env::var_os(old))
}

pub fn value_str(new: &str, old: &str) -> anyhow::Result<Option<String>> {
    value_os(new, old)
        .map(|value| {
            value
                .into_string()
                .map_err(|_| anyhow::anyhow!("{new} or {old} must be valid Unicode"))
        })
        .transpose()
}

#[derive(Clone, Copy)]
pub struct Names(pub &'static str, pub &'static str);

impl Names {
    pub fn selected(self) -> &'static str {
        selected(self.0, self.1)
    }

    pub fn value_os(self) -> Option<OsString> {
        value_os(self.0, self.1)
    }

    pub fn value_str(self) -> anyhow::Result<Option<String>> {
        value_str(self.0, self.1)
    }

    pub fn keys(self) -> [&'static str; 2] {
        [self.0, self.1]
    }
}

macro_rules! names {
    ($($suffix:ident),* $(,)?) => {
        $(pub const $suffix: Names = Names(
            concat!("HATAGO_", stringify!($suffix)),
            concat!("SELF_HOST_", stringify!($suffix)),
        );)*
    };
}

names!(
    DATA_DIR,
    LOG_FORMAT,
    TRUST_CLOUDFLARE,
    TRUSTED_PROXY_CIDRS,
    LISTEN,
    API_KEY,
    PROXY_BIND_IP,
    PROXY_HTTP_PORT,
    PROXY_HTTPS_PORT,
    CONSOLE_ORIGIN,
    LIMA_BIN,
    LIMA_NETWORK,
    ENVIRONMENTS_STATE_DIR,
    S3_SECRET_ACCESS_KEY,
    PROXY_IP,
    GIT_COMMIT,
    GIT_BRANCH,
    GIT_TAG,
    SLOT,
    REPLICA_INDEX,
    REPLICAS,
    SLOT_DIR,
    TEST_API,
    TEST_API_KEY,
    DISPOSABLE_DOCKER,
    GIT_API_FIXTURE,
    GIT_BUILD_FIXTURE,
    KEEP_NATIVE_FIXTURE,
    NATIVE_TEST,
    FD_LIMIT_TEST_CHILD,
    TEST_CHILD,
);

pub const GIT_METADATA: [Names; 3] = [GIT_COMMIT, GIT_BRANCH, GIT_TAG];

pub fn generated(key: &str) -> bool {
    GIT_METADATA
        .into_iter()
        .chain([PROXY_IP, SLOT, REPLICA_INDEX, REPLICAS, SLOT_DIR])
        .any(|names| names.keys().contains(&key))
}

pub fn platform_binary(path: &std::path::Path) -> bool {
    matches!(
        path.file_name().and_then(|name| name.to_str()),
        Some("hatago" | "self-host")
    )
}
