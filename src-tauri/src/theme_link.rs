//! Native-only theme install links. Links supply identity only; bytes come from
//! the build-owned registry website and reach the renderer as an uninstalled,
//! validated preview source.
use std::{collections::HashSet, sync::Mutex, time::Duration};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{Emitter, Manager};
use url::Url;
use zdeck_plugin_host::registry_release::{valid_id, valid_version, Https, ReleaseHttp};
use zdeck_schema::theme_package::{parse_theme_package, MAX_THEME_PACKAGE_BYTES};

const MAX_REQUESTS: usize = 128;
const INVALID_LINK: &str = "This theme install link is invalid. Use a link containing only a theme ID, exact version and SHA-256 digest. Nothing was downloaded or installed.";
const REQUEST_LIMIT: &str = "Too many different theme install links in this session. Close and reopen zDeck before reviewing more links. Nothing was downloaded or installed.";
const LINK_WAITING: &str = "Another theme install link is waiting. Finish or cancel the current theme preview first, then open that link again.";
const REGISTRY_UNAVAILABLE: &str = "Theme install links are unavailable: configure a valid registry website in this desktop build. Nothing was downloaded or installed.";
const NETWORK: &str = "The theme link could not be downloaded from the configured registry website. Check connectivity, HTTPS hosting and redirects, then retry. Nothing was installed.";
const INVALID_PACKAGE: &str = "The linked theme is not a valid bounded theme package. Nothing was installed.";
const MISMATCH: &str = "The downloaded theme does not match the exact ID, version and SHA-256 in the link. Nothing was installed.";
const CHANGED: &str = "theme-link-changed";

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) struct ThemeInstallRequest {
    pub(crate) id: String,
    pub(crate) version: String,
    pub(crate) sha256: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ThemeLinkReview {
    review_id: String,
    id: String,
    version: String,
    sha256: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeLinkView {
    busy: bool,
    review: Option<ThemeLinkReview>,
    source: Option<String>,
    error: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
enum Received {
    Link(ThemeInstallRequest),
    Notice(&'static str),
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Strict link parser: exactly three raw field names, order and encoded values
/// allowed, encoded/duplicate/unknown names and injection fields refused.
fn parse_link(value: &str) -> Option<ThemeInstallRequest> {
    if value.len() > 512 || !value.is_ascii()
        || value.bytes().any(|b| b.is_ascii_whitespace() || b.is_ascii_control())
    {
        return None;
    }
    let query = value.strip_prefix("zdeck://themes/install?")?;
    if query.contains('#') || query.split('&').count() != 3 {
        return None;
    }
    if query
        .split('&')
        .any(|part| !matches!(part.split_once('=').map(|pair| pair.0), Some("id" | "version" | "sha256")))
    {
        return None;
    }
    let mut id = None;
    let mut version = None;
    let mut sha256 = None;
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        let slot = match key.as_ref() {
            "id" => &mut id,
            "version" => &mut version,
            "sha256" => &mut sha256,
            _ => return None,
        };
        if slot.replace(value.into_owned()).is_some() {
            return None;
        }
    }
    let request = ThemeInstallRequest { id: id?, version: version?, sha256: sha256? };
    if !valid_id(&request.id) || !valid_version(&request.version) || !valid_sha256(&request.sha256) {
        return None;
    }
    Some(request)
}

#[derive(Default)]
struct ThemeLinkRequests {
    seen: HashSet<ThemeInstallRequest>,
    invalid_seen: bool,
    limit_seen: bool,
}

impl ThemeLinkRequests {
    fn receive(&mut self, link: &str) -> Option<Received> {
        let request = match parse_link(link) {
            Some(request) => request,
            None => {
                return if std::mem::replace(&mut self.invalid_seen, true) {
                    None
                } else {
                    Some(Received::Notice(INVALID_LINK))
                }
            }
        };
        if self.seen.contains(&request) {
            return None;
        }
        // Never evict an active/pending identity: it could re-prompt repeatedly.
        if self.seen.len() == MAX_REQUESTS {
            return if std::mem::replace(&mut self.limit_seen, true) {
                None
            } else {
                Some(Received::Notice(REQUEST_LIMIT))
            };
        }
        self.seen.insert(request.clone());
        Some(Received::Link(request))
    }

    fn release(&mut self, request: &ThemeInstallRequest) {
        self.seen.remove(request);
    }

    fn awaiting(&self, link: &str) -> bool {
        parse_link(link).is_some_and(|request| self.seen.contains(&request))
    }
}

#[derive(Clone)]
struct Start {
    review_id: String,
    request: ThemeInstallRequest,
}

#[derive(Default)]
struct Inbox {
    view: ThemeLinkView,
    requests: ThemeLinkRequests,
    pending_notice: Option<&'static str>,
    pending_request: Option<ThemeInstallRequest>,
    task: Option<tauri::async_runtime::JoinHandle<()>>,
}

impl Inbox {
    fn notice(&mut self, notice: &'static str) {
        self.pending_notice = Some(notice);
        self.flush();
    }

    fn request_link(&mut self, link: &str) -> (bool, Option<Start>) {
        let Some(received) = self.requests.receive(link) else {
            return (self.requests.awaiting(link), None);
        };
        match received {
            Received::Notice(notice) => {
                self.notice(notice);
                (true, None)
            }
            Received::Link(request) => {
                // One active review or notice, one waiting identity. Never replace either.
                if self.view.busy || self.view.review.is_some() || self.view.error.is_some() {
                    if !self.pending_request.is_some() {
                        self.pending_request = Some(request);
                    } else {
                        self.requests.release(&request);
                        self.notice(LINK_WAITING);
                    }
                    return (true, None);
                }
                (true, self.begin(request))
            }
        }
    }

    fn begin(&mut self, request: ThemeInstallRequest) -> Option<Start> {
        let mut nonce = [0u8; 16];
        let review_id = if getrandom::fill(&mut nonce).is_ok() {
            nonce.iter().map(|b| format!("{b:02x}")).collect()
        } else {
            String::new()
        };
        if review_id.is_empty() {
            self.requests.release(&request);
            self.view = ThemeLinkView {
                error: Some("Could not create a secure theme link review. Restart zDeck.".into()),
                ..ThemeLinkView::default()
            };
            return None;
        }
        let review = ThemeLinkReview {
            review_id: review_id.clone(),
            id: request.id.clone(),
            version: request.version.clone(),
            sha256: request.sha256.clone(),
        };
        self.view = ThemeLinkView {
            busy: true,
            review: Some(review),
            source: None,
            error: None,
        };
        Some(Start { review_id, request })
    }

    fn flush(&mut self) -> Option<Start> {
        if self.view.busy || self.view.review.is_some() || self.view.error.is_some() {
            return None;
        }
        if let Some(notice) = self.pending_notice.take() {
            self.view.error = Some(notice.into());
            return None;
        }
        self.pending_request.take().and_then(|request| self.begin(request))
    }

    fn finish(&mut self, review_id: &str, result: Result<String, &'static str>) {
        if !self.view.busy
            || self.view.review.as_ref().is_none_or(|review| review.review_id != review_id)
        {
            return;
        }
        self.view.busy = false;
        match result {
            Ok(source) => {
                self.view.source = Some(source);
                self.view.error = None;
            }
            Err(error) => {
                self.view.source = None;
                self.view.error = Some(error.into());
            }
        }
    }

    fn dismiss(&mut self, review_id: Option<&String>) -> Result<Option<Start>, String> {
        if let Some(review) = self.view.review.as_ref() {
            if review_id != Some(&review.review_id) {
                return Err("This theme link is no longer current.".into());
            }
            if let Some(task) = self.task.take() {
                task.abort();
            }
            let request = ThemeInstallRequest {
                id: review.id.clone(),
                version: review.version.clone(),
                sha256: review.sha256.clone(),
            };
            self.requests.release(&request);
            self.view = ThemeLinkView::default();
        } else {
            if review_id.is_some() {
                return Err("This theme link is no longer current.".into());
            }
            self.view.error = None;
        }
        Ok(self.flush())
    }

    fn retry(&mut self, review_id: &str) -> Result<Start, String> {
        let review = self
            .view
            .review
            .as_ref()
            .ok_or("No theme link is current.")?;
        if review.review_id != review_id {
            return Err("This theme link is no longer current.".into());
        }
        if self.view.busy {
            return Err("Wait for the theme link to finish loading.".into());
        }
        if self.view.source.is_some() {
            return Err("This theme link is already ready to review.".into());
        }
        if self.view.error.is_none() {
            return Err("This theme link cannot be retried yet.".into());
        }
        let request = ThemeInstallRequest {
            id: review.id.clone(),
            version: review.version.clone(),
            sha256: review.sha256.clone(),
        };
        self.view.busy = true;
        self.view.error = None;
        Ok(Start { review_id: review_id.into(), request })
    }
}

#[derive(Default)]
pub struct ThemeLinkInbox(Mutex<Inbox>);

fn changed(app: &tauri::AppHandle) {
    let _ = app.emit_to("main", CHANGED, ());
}

fn require_local(window: &tauri::WebviewWindow) -> Result<(), String> {
    let url = window
        .url()
        .map_err(|_| "The local desktop editor is unavailable.".to_string())?;
    if crate::plugin_registry::local_editor(window.label(), &url) {
        Ok(())
    } else {
        Err("Theme installation is only available in the local desktop editor.".into())
    }
}

fn valid_token(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn package_url(website: &Url, request: &ThemeInstallRequest) -> Result<Url, &'static str> {
    if !valid_id(&request.id) || !valid_version(&request.version) || !valid_sha256(&request.sha256) {
        return Err(INVALID_LINK);
    }
    let mut url = website.clone();
    url.set_path(&format!(
        "/theme-packages/{}/{}/{}.zdeck-theme.json",
        request.id, request.version, request.sha256
    ));
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

fn source_from_bytes(bytes: &[u8], request: &ThemeInstallRequest) -> Result<String, &'static str> {
    if bytes.is_empty() || bytes.len() > MAX_THEME_PACKAGE_BYTES {
        return Err(INVALID_PACKAGE);
    }
    if format!("{:x}", Sha256::digest(bytes)) != request.sha256 {
        return Err(MISMATCH);
    }
    let package = parse_theme_package(bytes).ok_or(INVALID_PACKAGE)?;
    if package.id != request.id || package.version != request.version {
        return Err(MISMATCH);
    }
    std::str::from_utf8(bytes).map(str::to_owned).map_err(|_| INVALID_PACKAGE)
}

async fn fetch_source_with(
    http: &impl ReleaseHttp,
    url: Url,
    request: &ThemeInstallRequest,
) -> Result<String, &'static str> {
    let bytes = tokio::time::timeout(
        Duration::from_secs(30),
        http.get(url, MAX_THEME_PACKAGE_BYTES, "application/json"),
    )
    .await
    .map_err(|_| NETWORK)?
    .map_err(|_| NETWORK)?;
    source_from_bytes(&bytes, request)
}

async fn fetch_source(request: &ThemeInstallRequest) -> Result<String, &'static str> {
    let website = crate::plugin_registry::configured_website().map_err(|_| REGISTRY_UNAVAILABLE)?;
    let url = package_url(&website, request)?;
    fetch_source_with(&Https, url, request).await
}

fn spawn_fetch(app: tauri::AppHandle, start: Start) {
    let review_id = start.review_id.clone();
    let task_review_id = start.review_id;
    let handle = app.clone();
    let task = tauri::async_runtime::spawn(async move {
        let result = fetch_source(&start.request).await;
        let state = handle.state::<ThemeLinkInbox>();
        let mut inbox = state.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        inbox.finish(&task_review_id, result);
        drop(inbox);
        changed(&handle);
    });
    let state = app.state::<ThemeLinkInbox>();
    let mut inbox = state.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if inbox
        .view
        .review
        .as_ref()
        .is_some_and(|review| review.review_id == review_id)
    {
        inbox.task = Some(task);
    } else {
        task.abort();
    }
}

pub(crate) fn handles(link: &str) -> bool {
    link.strip_prefix("zdeck://themes").is_some_and(|rest| {
        rest.is_empty() || rest.starts_with('/') || rest.starts_with('?') || rest.starts_with('#')
    })
}

pub(crate) fn request_link(app: &tauri::AppHandle, link: &str) {
    let (handled, start) = {
        let state = app.state::<ThemeLinkInbox>();
        let mut inbox = state.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        inbox.request_link(link)
    };
    if let Some(start) = start {
        spawn_fetch(app.clone(), start);
    }
    if handled {
        changed(app);
        let _ = crate::tray::open(app, false);
    }
}

#[tauri::command]
pub fn theme_link_view(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, ThemeLinkInbox>,
) -> Result<ThemeLinkView, String> {
    require_local(&window)?;
    Ok(state.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).view.clone())
}

#[tauri::command]
pub fn theme_link_dismiss(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    review_id: Option<String>,
    state: tauri::State<'_, ThemeLinkInbox>,
) -> Result<(), String> {
    require_local(&window)?;
    if review_id.as_ref().is_some_and(|id| !valid_token(id)) {
        return Err("This theme link is no longer current.".into());
    }
    let start = state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .dismiss(review_id.as_ref())?;
    if let Some(start) = start {
        spawn_fetch(app.clone(), start);
    }
    changed(&app);
    Ok(())
}

#[tauri::command]
pub fn theme_link_retry(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    review_id: String,
    state: tauri::State<'_, ThemeLinkInbox>,
) -> Result<(), String> {
    require_local(&window)?;
    if !valid_token(&review_id) {
        return Err("This theme link is no longer current.".into());
    }
    let start = state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .retry(&review_id)?;
    spawn_fetch(app.clone(), start);
    changed(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::Future;

    const FIXTURE: &[u8] = include_bytes!("../../tests/fixtures/theme-packages/midnight-maze.json");

    fn request() -> ThemeInstallRequest {
        ThemeInstallRequest {
            id: "midnight-maze".into(),
            version: "0.1.0".into(),
            sha256: format!("{:x}", Sha256::digest(FIXTURE)),
        }
    }

    fn link(request: &ThemeInstallRequest) -> String {
        format!(
            "zdeck://themes/install?id={}&version={}&sha256={}",
            request.id, request.version, request.sha256
        )
    }

    #[test]
    fn exact_link_parsing_rejects_unknown_duplicate_encoded_and_injection_fields() {
        let expected = request();
        assert_eq!(parse_link(&link(&expected)), Some(expected.clone()));
        assert_eq!(
            parse_link("zdeck://themes/install?sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&version=1.2.3&id=fixture"),
            Some(ThemeInstallRequest {
                id: "fixture".into(),
                version: "1.2.3".into(),
                sha256: "a".repeat(64),
            })
        );
        assert_eq!(
            parse_link("zdeck://themes/install?version=1%2E2%2E3&id=%66ixture&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
            Some(ThemeInstallRequest {
                id: "fixture".into(),
                version: "1.2.3".into(),
                sha256: "a".repeat(64),
            })
        );
        for input in [
            "https://themes/install?id=fixture&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "zdeck://themes/install",
            "zdeck://themes/install/?id=fixture&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "zdeck://themes/../install?id=fixture&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "zdeck://user@themes/install?id=fixture&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "zdeck://themes:80/install?id=fixture&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "zdeck://themes/install?id=fixture&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa#fragment",
            "zdeck://themes/install?id=fixture&version=latest&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "zdeck://themes/install?id=fixture&version=1.2.3&sha256=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            "zdeck://themes/install?id=fixture&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "zdeck://themes/install?id=Fixture&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "zdeck://themes/install?id=../fixture&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "zdeck://themes/install?id=%2fbin%2fsh&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "zdeck://themes/install?id=fixture&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&url=https://evil.test/a.json",
            "zdeck://themes/install?id=fixture&id=other&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "zdeck://themes/install?id=fixture&version=1.2.3&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "zdeck://themes/install?%69d=fixture&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "zdeck://themes/install?id=fixture&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&",
            "zdeck://themes/install?id=fixture&version=1.2.3&sha256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n",
        ] {
            assert!(parse_link(input).is_none(), "{input}");
        }
        for input in [
            format!("zdeck://themes/install?id={}&version=1.2.3&sha256={}", "a".repeat(65), "a".repeat(64)),
            format!("zdeck://themes/install?id=fixture&version={}&sha256={}", "1".repeat(512), "a".repeat(64)),
        ] {
            assert!(parse_link(&input).is_none());
        }
    }

    #[test]
    fn request_identity_is_deduplicated_and_bounded_without_eviction() {
        let mut requests = ThemeLinkRequests::default();
        let first = request();
        assert!(matches!(requests.receive(&link(&first)), Some(Received::Link(_))));
        assert_eq!(requests.receive(&link(&first)), None);
        assert_eq!(requests.receive("invalid"), Some(Received::Notice(INVALID_LINK)));
        assert_eq!(requests.receive("another-invalid"), None);
        for index in 0..127 {
            let mut next = request();
            next.id = format!("fixture-{index}");
            assert!(matches!(requests.receive(&link(&next)), Some(Received::Link(_))));
        }
        let mut overflow = request();
        overflow.id = "overflow".into();
        assert_eq!(requests.receive(&link(&overflow)), Some(Received::Notice(REQUEST_LIMIT)));
        assert_eq!(requests.receive(&link(&first)), None);
        assert_eq!(requests.seen.len(), 128);
    }

    #[test]
    fn package_url_is_rooted_on_the_configured_website_and_uses_only_validated_identity() {
        let website = Url::parse("https://registry.example.test/base/").unwrap();
        let request = request();
        let url = package_url(&website, &request).unwrap();
        assert_eq!(
            url.as_str(),
            format!(
                "https://registry.example.test/theme-packages/midnight-maze/0.1.0/{}.zdeck-theme.json",
                request.sha256
            )
        );
        for bad in [
            ThemeInstallRequest { id: "Fixture".into(), ..request.clone() },
            ThemeInstallRequest { version: "latest".into(), ..request.clone() },
            ThemeInstallRequest { sha256: "A".repeat(64), ..request.clone() },
        ] {
            assert!(package_url(&website, &bad).is_err());
        }
    }

    #[test]
    fn bytes_must_match_exact_sha256_id_version_and_schema_before_preview() {
        let request = request();
        let source = source_from_bytes(FIXTURE, &request).unwrap();
        assert_eq!(source.as_bytes(), FIXTURE);
        assert!(source_from_bytes(FIXTURE, &ThemeInstallRequest { sha256: "a".repeat(64), ..request.clone() }).is_err());
        assert!(source_from_bytes(FIXTURE, &ThemeInstallRequest { id: "other".into(), ..request.clone() }).is_err());
        assert!(source_from_bytes(FIXTURE, &ThemeInstallRequest { version: "9.9.9".into(), ..request.clone() }).is_err());
        let invalid = b"{}";
        let invalid_request = ThemeInstallRequest {
            sha256: format!("{:x}", Sha256::digest(invalid)),
            ..request.clone()
        };
        assert!(source_from_bytes(invalid, &invalid_request).is_err());
        let oversized = vec![b' '; MAX_THEME_PACKAGE_BYTES + 1];
        let oversized_request = ThemeInstallRequest {
            sha256: format!("{:x}", Sha256::digest(&oversized)),
            ..request
        };
        assert!(source_from_bytes(&oversized, &oversized_request).is_err());
    }

    struct Fake(Vec<u8>);
    impl ReleaseHttp for Fake {
        fn get(
            &self,
            _url: Url,
            cap: usize,
            content_type: &'static str,
        ) -> impl Future<Output = Result<Vec<u8>, &'static str>> + Send {
            assert_eq!(cap, MAX_THEME_PACKAGE_BYTES);
            assert_eq!(content_type, "application/json");
            std::future::ready(Ok(self.0.clone()))
        }
    }
    struct Offline;
    impl ReleaseHttp for Offline {
        fn get(
            &self,
            _url: Url,
            _cap: usize,
            _content_type: &'static str,
        ) -> impl Future<Output = Result<Vec<u8>, &'static str>> + Send {
            std::future::ready(Err("fixture network failure"))
        }
    }

    #[tokio::test]
    async fn transport_is_bounded_by_the_package_limit_and_network_failures_stay_visible() {
        let website = Url::parse("https://registry.example.test/").unwrap();
        let request = request();
        let url = package_url(&website, &request).unwrap();
        assert_eq!(fetch_source_with(&Fake(FIXTURE.to_vec()), url.clone(), &request).await.unwrap().as_bytes(), FIXTURE);
        assert_eq!(fetch_source_with(&Offline, url, &request).await, Err(NETWORK));
    }

    #[test]
    fn one_review_is_ready_until_explicitly_dismissed_and_links_never_install() {
        let mut inbox = Inbox::default();
        let first = request();
        let (handled, start) = inbox.request_link(&link(&first));
        assert!(handled);
        let start = start.unwrap();
        assert!(inbox.view.busy && inbox.view.review.is_some() && inbox.view.source.is_none());
        inbox.finish(&start.review_id, Ok(source_fixture()));
        assert!(!inbox.view.busy);
        assert_eq!(inbox.view.source.as_deref(), Some(std::str::from_utf8(FIXTURE).unwrap()));
        let review_id = inbox.view.review.as_ref().unwrap().review_id.clone();
        assert_eq!(review_id, start.review_id);
        // A repeat raises the window but cannot replace the active preview.
        let (handled, start) = inbox.request_link(&link(&first));
        assert!(handled);
        assert!(start.is_none());
        assert_eq!(inbox.view.review.as_ref().unwrap().review_id, review_id);
        // Retry is only for a failed, not-yet-ready review.
        assert!(inbox.retry(&review_id).is_err());
        let next = inbox.dismiss(Some(&review_id)).unwrap();
        assert!(next.is_none());
        assert!(inbox.view.review.is_none() && inbox.view.source.is_none());
    }

    fn source_fixture() -> String {
        std::str::from_utf8(FIXTURE).unwrap().to_owned()
    }

    #[test]
    fn bounded_queue_waits_for_dismiss_and_stale_tokens_cannot_replace_the_current_review() {
        let mut inbox = Inbox::default();
        let first = request();
        let (_, first_start) = inbox.request_link(&link(&first));
        let first_start = first_start.unwrap();
        let mut second = request();
        second.id = "second".into();
        let (handled, start) = inbox.request_link(&link(&second));
        assert!(handled && start.is_none());
        assert_eq!(inbox.pending_request.as_ref().unwrap().id, "second");
        assert!(inbox.retry(&first_start.review_id).is_err());
        let next = inbox.dismiss(Some(&first_start.review_id)).unwrap().unwrap();
        assert_eq!(next.request.id, "second");
        assert_eq!(inbox.view.review.as_ref().unwrap().id, "second");
        assert!(inbox.dismiss(Some(&first_start.review_id)).is_err());
        inbox.finish(&first_start.review_id, Err("stale failure"));
        assert!(inbox.view.error.is_none());
        inbox.finish(&next.review_id, Err("offline"));
        assert_eq!(inbox.view.error.as_deref(), Some("offline"));
        let retry = inbox.retry(&next.review_id).unwrap();
        assert!(inbox.view.busy && inbox.view.error.is_none());
        assert_eq!(retry.request, second);
        inbox.finish(&retry.review_id, Err("still offline"));
        assert_eq!(inbox.view.error.as_deref(), Some("still offline"));
    }

    #[test]
    fn invalid_links_and_full_queue_produce_one_recoverable_notice() {
        let mut inbox = Inbox::default();
        let (handled, _) = inbox.request_link("invalid");
        assert!(handled);
        assert_eq!(inbox.view.error.as_deref(), Some(INVALID_LINK));
        let (handled, _) = inbox.request_link("another-invalid");
        assert!(!handled);
        assert_eq!(inbox.view.error.as_deref(), Some(INVALID_LINK));
        inbox.dismiss(None).unwrap();
        assert!(inbox.view.error.is_none());

        let first = request();
        let (_, first_start) = inbox.request_link(&link(&first));
        let first_start = first_start.unwrap();
        let mut second = request();
        second.id = "second".into();
        let (_, _) = inbox.request_link(&link(&second));
        let mut third = request();
        third.id = "third".into();
        let (handled, start) = inbox.request_link(&link(&third));
        assert!(handled && start.is_none());
        assert_eq!(inbox.pending_notice, Some(LINK_WAITING));
        inbox.finish(&first_start.review_id, Err("offline"));
        inbox.dismiss(Some(&first_start.review_id)).unwrap();
        assert_eq!(inbox.view.error.as_deref(), Some(LINK_WAITING));
        // Clearing the notice lets the one waiting identity start a review.
        let waiting = inbox.dismiss(None).unwrap().unwrap();
        assert_eq!(waiting.request.id, "second");
        assert_eq!(inbox.view.review.as_ref().unwrap().id, "second");
    }
    #[test]
    fn theme_authority_is_dispatched_separately_and_commands_take_only_opaque_tokens() {
        let valid = link(&request());
        assert!(handles(&valid));
        assert!(handles("zdeck://themes"));
        assert!(handles("zdeck://themes?next=1"));
        assert!(!handles("zdeck://plugins/install?id=fixture&version=1.2.3"));
        assert!(!handles("zdeck://themesevil/install"));
        let registry = include_str!("plugin_registry.rs").split("#[cfg(test)]").next().unwrap();
        assert!(registry.contains("crate::theme_link::handles"));
        assert!(registry.contains("crate::theme_link::request_link"));
        let source = include_str!("theme_link.rs").split("#[cfg(test)]").next().unwrap();
        assert!(!source.contains("reqwest"));
        for command in ["theme_link_view", "theme_link_dismiss", "theme_link_retry"] {
            let body = source.split(&format!("fn {command}(")).nth(1).unwrap();
            let declaration = body.split(')').next().unwrap();
            assert!(!declaration.contains("url") && !declaration.contains("path") && !declaration.contains("source"));
            assert!(body.contains("require_local(&window)?"));
        }
    }

}
