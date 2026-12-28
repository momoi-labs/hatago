#[cfg(all(test, not(debug_assertions)))]
#[path = "../crates/console-assets/embedded.rs"]
mod embedded;

use std::io::Read as _;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::SystemTime;

use axum::{
    Router,
    body::Body,
    http::{StatusCode, header},
    response::Response,
    routing::get,
};
use bytes::Bytes;
use futures_util::stream;
use self_host_console_assets as assets;
use sha2::{Digest, Sha256};
use tokio::io::AsyncReadExt as _;
use tokio::sync::{Mutex, Semaphore};

/// Serves the login page at `/console`.
async fn login_page() -> Response<Body> {
    serve_asset("login.html", "text/html")
}

/// Serves the main console SPA at `/console/`.
async fn index_page() -> Response<Body> {
    serve_asset("index.html", "text/html")
}

/// Serves static assets at `/console/<path>`.
async fn static_asset(axum::extract::Path(path): axum::extract::Path<String>) -> Response<Body> {
    // Strip leading slash if present
    let path = path.trim_start_matches('/');

    // The build names its own files, hashes and all, so an allowlist of names
    // cannot be kept by hand any more. What is embedded is the allowlist: a
    // path the build did not produce is not served, which also settles
    // traversal — `..` is not a file the build emits.
    if !assets::contains(path) {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Body::empty())
            .unwrap();
    }

    let mime = mime_guess::from_path(path).first_or_text_plain();
    serve_asset(path, mime.as_ref())
}

fn serve_asset(path: &str, content_type: &str) -> Response<Body> {
    // In debug builds, read from disk for hot-reload.
    #[cfg(debug_assertions)]
    {
        let file_path = std::path::Path::new("console/dist").join(path);
        if let Ok(content) = std::fs::read(&file_path) {
            return Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, content_type)
                // Without this the browser caches the file it was served
                // first, which defeats the whole point of reading from disk.
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::from(content))
                .unwrap();
        }
    }

    // In release builds (or debug fallback), use embedded assets.
    match assets::get(path) {
        Some(file) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, content_type)
            // Everything under assets/ carries a content hash in its name, so
            // a stale copy is impossible; the HTML pointing at it must not be
            // cached, or a deploy would keep serving the old bundle.
            .header(
                header::CACHE_CONTROL,
                if path.starts_with("assets/") {
                    "public, max-age=31536000, immutable"
                } else {
                    "no-cache"
                },
            )
            .body(Body::from(file))
            .unwrap(),
        None => Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Body::empty())
            .unwrap(),
    }
}

/// The API keys page moved into the console's Settings; a bookmark of the old
/// document lands on its tab.
async fn api_keys_redirect() -> Response<Body> {
    Response::builder()
        .status(StatusCode::TEMPORARY_REDIRECT)
        .header(header::LOCATION, "/console/#settings/access/api-keys")
        .body(Body::empty())
        .unwrap()
}

/// Builds the public console router (no API key required).
pub fn console_router() -> Router {
    Router::new()
        .route("/", get(root_redirect))
        .route("/favicon.ico", get(|| async { StatusCode::NO_CONTENT }))
        .route("/console", get(login_page))
        .route("/console/", get(index_page))
        .route("/console/api-keys.html", get(api_keys_redirect))
        .route("/console/{*path}", get(static_asset))
}

async fn root_redirect() -> Response<Body> {
    Response::builder()
        .status(StatusCode::TEMPORARY_REDIRECT)
        .header(header::LOCATION, "/console")
        .body(Body::empty())
        .unwrap()
}

/// Public instructions for a device that has not configured DNS or CA trust.
/// Only the proxy's plain HTTP listener mounts this router.
pub fn http_setup_router(
    console_hostname: String,
    https_port: u16,
    ca_path: std::path::PathBuf,
) -> Router {
    Router::new()
        .route(
            "/setup",
            get(|| async { serve_asset("setup.html", "text/html") }),
        )
        .route("/setup/info", get(http_setup_info))
        .route("/setup/binary", get(http_setup_binary))
        .route("/console/assets/{*path}", get(http_setup_asset))
        .route("/console/{icon}", get(http_setup_icon))
        .with_state((console_hostname, https_port, ca_path.clone()))
        .nest("/setup", crate::public_ca_router(ca_path))
}

#[derive(Clone)]
struct CachedExeDigest {
    path: PathBuf,
    len: u64,
    modified: Option<SystemTime>,
    sha256: String,
}

async fn current_exe_sha256() -> Option<String> {
    static CACHE: OnceLock<Mutex<Option<CachedExeDigest>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(None));
    let exe = std::env::current_exe().ok()?;
    let meta = tokio::fs::metadata(&exe).await.ok()?;
    let len = meta.len();
    let modified = meta.modified().ok();
    let mut guard = cache.lock().await;
    if let Some(entry) = guard.as_ref()
        && entry.path == exe
        && entry.len == len
        && entry.modified == modified
    {
        return Some(entry.sha256.clone());
    }
    let exe_clone = exe.clone();
    let sha256 = tokio::task::spawn_blocking(move || -> std::io::Result<String> {
        let mut file = std::fs::File::open(&exe_clone)?;
        let mut hasher = Sha256::new();
        let mut buf = [0u8; 64 * 1024];
        loop {
            let read = file.read(&mut buf)?;
            if read == 0 {
                break;
            }
            hasher.update(&buf[..read]);
        }
        Ok(hasher
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect())
    })
    .await
    .ok()?
    .ok()?;
    *guard = Some(CachedExeDigest {
        path: exe,
        len,
        modified,
        sha256: sha256.clone(),
    });
    Some(sha256)
}

async fn http_setup_binary() -> Result<Response<Body>, StatusCode> {
    static SLOTS: OnceLock<Arc<Semaphore>> = OnceLock::new();
    let permit = SLOTS
        .get_or_init(|| Arc::new(Semaphore::new(4)))
        .clone()
        .try_acquire_owned()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let exe = std::env::current_exe().map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let file = tokio::fs::File::open(exe)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let len = file
        .metadata()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
        .len();
    let body_stream = stream::try_unfold((file, permit), |(mut file, permit)| async move {
        let mut buf = vec![0u8; 64 * 1024];
        let read = file.read(&mut buf).await?;
        if read == 0 {
            return Ok::<_, std::io::Error>(None);
        }
        buf.truncate(read);
        Ok(Some((Bytes::from(buf), (file, permit))))
    });
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_LENGTH, len)
        .header(
            header::CONTENT_DISPOSITION,
            "attachment; filename=\"self-host\"",
        )
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from_stream(body_stream))
        .unwrap())
}

async fn http_setup_asset(
    axum::extract::Path(path): axum::extract::Path<String>,
) -> Response<Body> {
    static_asset(axum::extract::Path(format!("assets/{path}"))).await
}

pub const SETUP_ICONS: [&str; 4] = [
    "favicon.svg",
    "favicon-32.png",
    "icon-512.png",
    "apple-touch-icon.png",
];

async fn http_setup_icon(axum::extract::Path(icon): axum::extract::Path<String>) -> Response<Body> {
    if !SETUP_ICONS.contains(&icon.as_str()) {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Body::empty())
            .unwrap();
    }
    static_asset(axum::extract::Path(icon)).await
}

async fn http_setup_info(
    axum::extract::State((console_hostname, https_port, ca_path)): axum::extract::State<(
        String,
        u16,
        std::path::PathBuf,
    )>,
) -> Result<impl axum::response::IntoResponse, StatusCode> {
    let ca = std::fs::read(ca_path).map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let fingerprint = crate::tls::ca_sha256_fingerprint_from_pem(&ca)
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let console_url = if https_port == 443 {
        format!("https://{console_hostname}")
    } else {
        format!("https://{console_hostname}:{https_port}")
    };
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        axum::Json(serde_json::json!({
            "dns_suffix": console_hostname.strip_prefix("console.").unwrap_or(&console_hostname),
            "console_hostname": console_hostname,
            "console_url": console_url,
            "fingerprint": fingerprint,
            "version": env!("CARGO_PKG_VERSION"),
            "host_os": std::env::consts::OS,
            "host_arch": std::env::consts::ARCH,
            "binary_sha256": current_exe_sha256().await,
        })),
    ))
}

#[cfg(test)]
mod tests {
    use axum::{
        body::Body,
        http::{Request, StatusCode, header},
    };
    use tower::ServiceExt;

    use super::console_router;

    #[tokio::test]
    async fn setup_metadata_is_unavailable_without_a_valid_ca() {
        let path = std::env::temp_dir().join(format!(
            "self-host-setup-ca-{}-{}.pem",
            std::process::id(),
            rand::random::<u64>()
        ));
        let router = super::http_setup_router("console.home.lan".into(), 443, path.clone());
        for invalid_ca in [false, true] {
            if invalid_ca {
                std::fs::write(&path, "not a certificate").unwrap();
            }
            let response = router
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/setup/info")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        }
        std::fs::remove_file(path).unwrap();
    }

    #[tokio::test]
    async fn setup_binary_serves_current_executable() {
        use http_body_util::BodyExt as _;
        use sha2::{Digest, Sha256};

        let router = super::http_setup_router("console.home.lan".into(), 443, "missing.pem".into());
        let response = router
            .oneshot(
                Request::builder()
                    .uri("/setup/binary")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "application/octet-stream"
        );
        let declared_len: usize = response.headers()[header::CONTENT_LENGTH]
            .to_str()
            .unwrap()
            .parse()
            .unwrap();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes.len(), declared_len);
        let actual_hex: String = Sha256::digest(&bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let expected_hex = super::current_exe_sha256().await.unwrap();
        assert_eq!(actual_hex, expected_hex);
    }

    #[tokio::test]
    async fn setup_listener_serves_the_favicons_only() {
        let router = super::http_setup_router("console.home.lan".into(), 443, "missing.pem".into());
        for (path, status, content_type) in [
            (
                "/console/favicon.svg",
                StatusCode::OK,
                Some("image/svg+xml"),
            ),
            ("/console/favicon-32.png", StatusCode::OK, Some("image/png")),
            (
                "/console/apple-touch-icon.png",
                StatusCode::OK,
                Some("image/png"),
            ),
            ("/console/icon-512.png", StatusCode::OK, Some("image/png")),
            ("/console/index.html", StatusCode::NOT_FOUND, None),
        ] {
            let response = router
                .clone()
                .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status(), status, "{path}");
            if let Some(content_type) = content_type {
                assert_eq!(
                    response.headers()[header::CONTENT_TYPE],
                    content_type,
                    "{path}"
                );
            }
        }
    }

    #[tokio::test]
    async fn serves_the_login_and_console_pages() {
        for path in ["/console", "/console/"] {
            let response = console_router()
                .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
                .await
                .unwrap();

            assert_eq!(response.status(), StatusCode::OK, "{path}");
            assert_eq!(response.headers()[header::CONTENT_TYPE], "text/html");
        }
    }

    /// The build names the bundles, so the test asks the build what they are
    /// rather than repeating a list that would rot at the next `npm run build`.
    #[tokio::test]
    async fn serves_every_built_asset() {
        let assets: Vec<_> = super::assets::iter().collect();

        assert!(
            assets.iter().any(|asset| asset.ends_with(".js")),
            "the console bundle is missing: run `npm run build` in console/"
        );

        for asset in assets {
            let response = console_router()
                .oneshot(
                    Request::builder()
                        .uri(format!("/console/{asset}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();

            assert_eq!(response.status(), StatusCode::OK, "{asset}");
        }
    }

    #[tokio::test]
    async fn rejects_unknown_console_assets() {
        let response = console_router()
            .oneshot(
                Request::builder()
                    .uri("/console/unknown.css")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }
}
