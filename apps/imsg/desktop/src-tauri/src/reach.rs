//! The window opens the saved page directly without probing the Mini first. Only when no saved
//! page answers and the Mini can't be reached does the shell fall back to `comma-offline://`,
//! which explains which link is down instead of showing a blank window.

use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::Url;

#[derive(Debug, PartialEq, Eq)]
pub enum Reach {
    Up,
    /// The tailnet name doesn't resolve, so this Mac isn't on Tailscale.
    NoTailnet,
    /// Nothing accepted the connection: the Mini is off, asleep, or off the tailnet.
    HostDown,
    /// Tailscale Serve on the Mini answered but Comma's server didn't (0 when it never replied).
    ServerDown(u16),
    Unknown(i32),
}

/// `curl_exit` and `http_status` as curl reports them; `connected` when TCP connected.
pub fn classify(curl_exit: i32, http_status: u16, connected: bool) -> Reach {
    match (curl_exit, http_status) {
        (0, 200..=299) => Reach::Up,
        (0, status) => Reach::ServerDown(status),
        (6, _) => Reach::NoTailnet,
        (28, _) if connected => Reach::ServerDown(0),
        (7 | 28, _) => Reach::HostDown,
        (code, _) => Reach::Unknown(code),
    }
}

/// NSURLErrorCancelled: normal redirects or superseded navigations must never trigger the outage page.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const NS_URL_ERROR_CANCELLED: isize = -999;
/// WebKitErrorFrameLoadInterruptedByPolicyChange: delivered when decidePolicyForNavigationResponse
/// cancels a 5xx response before loading comma-offline://, so ignoring it prevents a duplicate fallback.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const WEB_KIT_ERROR_FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE: isize = 102;

/// True when `url` belongs strictly to `target_origin` (`scheme://host[:port]`) without matching
/// a sibling port (`:84470`), suffix host (`.evil.com`), or userinfo (`@evil.com`).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn matches_origin(url: &str, target_origin: &str) -> bool {
    url.strip_prefix(target_origin)
        .is_some_and(|rest| rest.is_empty() || matches!(rest.as_bytes()[0], b'/' | b'?' | b'#'))
}

/// True when a main-frame provisional navigation failure should show the outage page.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn should_fallback_nav_error(
    error_code: isize,
    failing_url: Option<&str>,
    target_origin: &str,
) -> bool {
    if error_code == NS_URL_ERROR_CANCELLED
        || error_code == WEB_KIT_ERROR_FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE
    {
        return false;
    }
    match failing_url {
        Some(url) => !url.starts_with(&format!("{SCHEME}:")) && matches_origin(url, target_origin),
        None => true,
    }
}

/// True when a main-frame HTTP response from the Mini's origin indicates the server is down
/// (e.g. Tailscale Serve 502) and no service worker served a cached shell.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn should_fallback_http_status(status: isize, response_url: Option<&str>, target_origin: &str) -> bool {
    status >= 500 && response_url.is_some_and(|url| matches_origin(url, target_origin))
}

/// Origin prefix (`scheme://host[:port]`) used to scope 5xx fallback strictly to the Mini's host.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn origin_prefix(target: &Url) -> String {
    let mut origin = format!("{}://{}", target.scheme(), target.host_str().unwrap_or_default());
    if let Some(port) = target.port() {
        origin.push_str(&format!(":{port}"));
    }
    origin
}

fn probe_url(url: &str) -> Reach {
    let output = Command::new("/usr/bin/curl")
        .args(["-sS", "-o", "/dev/null", "--connect-timeout", "4", "-m", "6"])
        .args(["-w", "%{http_code} %{time_connect}", url])
        .output();
    let Ok(output) = output else {
        return Reach::Unknown(-1);
    };
    let report = String::from_utf8_lossy(&output.stdout);
    let mut fields = report.split_whitespace();
    let status = fields.next().and_then(|field| field.parse().ok()).unwrap_or(0);
    let connected = fields
        .next()
        .and_then(|field| field.parse::<f64>().ok())
        .is_some_and(|seconds| seconds > 0.0);
    classify(output.status.code().unwrap_or(-1), status, connected)
}

fn probe(target: &Url) -> Reach {
    let health = format!("{}/api/health", target.as_str().trim_end_matches('/'));
    let health_reach = probe_url(&health);
    if health_reach != Reach::Up {
        return health_reach;
    }
    // `/api/health` is independent of static HTML serving; verify the target page itself before redirecting.
    probe_url(target.as_str())
}

fn explain(reach: &Reach) -> (&'static str, String) {
    match reach {
        Reach::Up => ("Connected", String::new()),
        Reach::NoTailnet => (
            "This Mac can't find the Mac mini",
            "Check that Tailscale is connected on this Mac.".to_owned(),
        ),
        Reach::HostDown => (
            "The Mac mini isn't reachable",
            "It's off, asleep, restarting, or has dropped off Tailscale.".to_owned(),
        ),
        Reach::ServerDown(0) => (
            "Comma's server on the Mac mini isn't answering",
            "The Mac mini is up, but the server accepted the connection and never replied.".to_owned(),
        ),
        Reach::ServerDown(status) => (
            "Comma's server on the Mac mini isn't answering",
            format!("The Mac mini is up, but the server replied with HTTP {status}."),
        ),
        Reach::Unknown(code) => (
            "Comma can't reach the Mac mini",
            format!("The connection check failed with curl exit {code}."),
        ),
    }
}

/// Fallback scheme loaded only when direct navigation fails (no saved page and Mini unreachable).
pub const SCHEME: &str = "comma-offline";
const RETRY_SECONDS: u64 = 5;
static LAST_REDIRECT_AT: Mutex<Option<Instant>> = Mutex::new(None);

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn fallback_url() -> String {
    format!("{SCHEME}://localhost/")
}

fn bounced_within_retry_window(now: Instant, last_redirect: Option<Instant>) -> bool {
    last_redirect.is_some_and(|prev| now.saturating_duration_since(prev) < Duration::from_secs(RETRY_SECONDS))
}

fn render_page(target: &Url, reach: &Reach, bounced_recently: bool) -> String {
    if *reach == Reach::Up {
        if !bounced_recently {
            return format!(r#"<meta http-equiv="refresh" content="0;url={target}">"#);
        }
        return offline_page_with_copy(
            "Comma couldn't load the page",
            "The server answered our check, but the window couldn't open it.",
            Some(target),
        );
    }
    offline_page(reach)
}

pub fn page(target: &Url) -> String {
    let reach = probe(target);
    let now = Instant::now();
    let mut guard = LAST_REDIRECT_AT.lock().unwrap_or_else(|e| e.into_inner());
    let bounced_recently = bounced_within_retry_window(now, *guard);
    if reach == Reach::Up && !bounced_recently {
        *guard = Some(now);
    }
    drop(guard);
    render_page(target, &reach, bounced_recently)
}

fn offline_page(reach: &Reach) -> String {
    let (title, detail) = explain(reach);
    offline_page_with_copy(title, &detail, None)
}

fn offline_page_with_copy(title: &str, detail: &str, retry_target: Option<&Url>) -> String {
    let refresh = match retry_target {
        Some(target) => format!("{RETRY_SECONDS};url={target}"),
        None => RETRY_SECONDS.to_string(),
    };
    format!(
        r#"<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">
<meta http-equiv="refresh" content="{refresh}"><title>Comma</title><style>
body{{margin:0;height:100vh;display:grid;place-items:center;font:14px -apple-system,system-ui,sans-serif;
color:#1d1d1f;background:#fff;-webkit-user-select:none;cursor:default}}
@media (prefers-color-scheme:dark){{body{{color:#f5f5f7;background:#1c1c1e}}}}
main{{max-width:420px;padding:24px;text-align:center}}h1{{font-size:17px;margin:0 0 8px}}
p{{margin:0 0 6px;opacity:.75}}small{{opacity:.5}}</style>
<main><h1>{title}</h1><p>{detail}</p><small>Retrying every {RETRY_SECONDS} seconds. Last check <span id="t"></span>.</small></main>
<script>document.getElementById("t").textContent=new Date().toLocaleTimeString()</script>"#
    )
}

#[cfg(target_os = "macos")]
mod macos_fallback {
    use std::cell::RefCell;

    use block2::DynBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, DeclaredClass, MainThreadOnly};
    use objc2_foundation::{
        MainThreadMarker, NSError, NSHTTPURLResponse, NSString, NSURLErrorFailingURLErrorKey,
        NSURLRequest, NSURL,
    };
    use objc2_web_kit::{
        WKNavigation, WKNavigationAction, WKNavigationActionPolicy, WKNavigationDelegate,
        WKNavigationResponse, WKNavigationResponsePolicy, WKWebView,
    };

    use super::{fallback_url, origin_prefix, should_fallback_http_status, should_fallback_nav_error};

    struct FallbackDelegateIvars {
        inner: Option<Retained<ProtocolObject<dyn WKNavigationDelegate>>>,
        fallback_url: String,
        target_origin: String,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[ivars = FallbackDelegateIvars]
        struct OfflineFallbackDelegate;

        unsafe impl NSObjectProtocol for OfflineFallbackDelegate {}

        unsafe impl WKNavigationDelegate for OfflineFallbackDelegate {
            #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
            fn decide_policy_for_navigation_action(
                &self,
                web_view: &WKWebView,
                navigation_action: &WKNavigationAction,
                decision_handler: &DynBlock<dyn Fn(WKNavigationActionPolicy)>,
            ) {
                if let Some(inner) = &self.ivars().inner {
                    unsafe {
                        inner.webView_decidePolicyForNavigationAction_decisionHandler(
                            web_view,
                            navigation_action,
                            decision_handler,
                        );
                    }
                } else {
                    decision_handler.call((WKNavigationActionPolicy::Allow,));
                }
            }

            #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
            fn decide_policy_for_navigation_response(
                &self,
                web_view: &WKWebView,
                navigation_response: &WKNavigationResponse,
                decision_handler: &DynBlock<dyn Fn(WKNavigationResponsePolicy)>,
            ) {
                let is_main = unsafe { navigation_response.isForMainFrame() };
                if is_main {
                    let response = unsafe { navigation_response.response() };
                    if let Some(http) = response.downcast_ref::<NSHTTPURLResponse>() {
                        let status = http.statusCode();
                        let url_str = http.URL()
                            .and_then(|u| u.absoluteString())
                            .map(|s| s.to_string());
                        if should_fallback_http_status(
                            status,
                            url_str.as_deref(),
                            &self.ivars().target_origin,
                        ) {
                            decision_handler.call((WKNavigationResponsePolicy::Cancel,));
                            load_fallback(web_view, &self.ivars().fallback_url);
                            return;
                        }
                    }
                }
                if let Some(inner) = &self.ivars().inner {
                    unsafe {
                        inner.webView_decidePolicyForNavigationResponse_decisionHandler(
                            web_view,
                            navigation_response,
                            decision_handler,
                        );
                    }
                } else {
                    decision_handler.call((WKNavigationResponsePolicy::Allow,));
                }
            }

            #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
            fn did_fail_provisional_navigation(
                &self,
                web_view: &WKWebView,
                _navigation: Option<&WKNavigation>,
                error: &NSError,
            ) {
                let code = error.code();
                let user_info = error.userInfo();
                let failing_url = unsafe { user_info.objectForKey(NSURLErrorFailingURLErrorKey) }
                    .and_then(|obj| obj.downcast_ref::<NSURL>().and_then(|u| u.absoluteString()))
                    .map(|s| s.to_string())
                    .or_else(|| {
                        let key = NSString::from_str("NSErrorFailingURLStringKey");
                        user_info
                            .objectForKey(&key)
                            .and_then(|obj| obj.downcast_ref::<NSString>().map(|s| s.to_string()))
                    });
                if should_fallback_nav_error(
                    code,
                    failing_url.as_deref(),
                    &self.ivars().target_origin,
                ) {
                    load_fallback(web_view, &self.ivars().fallback_url);
                }
            }

            #[unsafe(method(webView:didCommitNavigation:))]
            fn did_commit_navigation(
                &self,
                web_view: &WKWebView,
                navigation: Option<&WKNavigation>,
            ) {
                if let Some(inner) = &self.ivars().inner {
                    unsafe {
                        inner.webView_didCommitNavigation(web_view, navigation);
                    }
                }
            }

            #[unsafe(method(webView:didFinishNavigation:))]
            fn did_finish_navigation(
                &self,
                web_view: &WKWebView,
                navigation: Option<&WKNavigation>,
            ) {
                if let Some(inner) = &self.ivars().inner {
                    unsafe {
                        inner.webView_didFinishNavigation(web_view, navigation);
                    }
                }
            }

            #[unsafe(method(webViewWebContentProcessDidTerminate:))]
            fn web_content_process_did_terminate(&self, web_view: &WKWebView) {
                if let Some(inner) = &self.ivars().inner {
                    unsafe {
                        inner.webViewWebContentProcessDidTerminate(web_view);
                    }
                }
            }
        }
    );

    thread_local! {
        static DELEGATES: RefCell<Vec<Retained<OfflineFallbackDelegate>>> = const { RefCell::new(Vec::new()) };
    }

    fn load_fallback(web_view: &WKWebView, url_str: &str) {
        let ns_str = NSString::from_str(url_str);
        if let Some(url) = NSURL::URLWithString(&ns_str) {
            let request = NSURLRequest::requestWithURL(&url);
            let _ = unsafe { web_view.loadRequest(&request) };
        }
    }

    pub fn install(window: &tauri::WebviewWindow, target: &tauri::Url) {
        let target_origin = origin_prefix(target);
        let fallback = fallback_url();
        let _ = window.with_webview(move |platform_webview| {
            let Some(mtm) = MainThreadMarker::new() else {
                return;
            };
            let web_view_ptr = platform_webview.inner() as *const WKWebView;
            if web_view_ptr.is_null() {
                return;
            }
            let web_view: &WKWebView = unsafe { &*web_view_ptr };
            let inner = unsafe { web_view.navigationDelegate() };
            let allocated = mtm.alloc::<OfflineFallbackDelegate>().set_ivars(
                FallbackDelegateIvars {
                    inner,
                    fallback_url: fallback.clone(),
                    target_origin,
                },
            );
            let delegate: Retained<OfflineFallbackDelegate> =
                unsafe { msg_send![super(allocated), init] };
            let proto: &ProtocolObject<dyn WKNavigationDelegate> =
                ProtocolObject::from_ref(&*delegate);
            unsafe {
                web_view.setNavigationDelegate(Some(proto));
            }
            DELEGATES.with(|slot| slot.borrow_mut().push(delegate));

            // If the initial direct request already failed before this delegate attached,
            // WKWebView is no longer loading and has no committed URL.
            let loading = unsafe { web_view.isLoading() };
            let current_url = unsafe { web_view.URL() };
            if !loading && current_url.is_none() {
                load_fallback(web_view, &fallback);
            }
        });
    }
}

pub fn install_offline_fallback(window: &tauri::WebviewWindow, target: &Url) {
    #[cfg(target_os = "macos")]
    macos_fallback::install(window, target);
    #[cfg(not(target_os = "macos"))]
    let _ = (window, target);
}

#[cfg(test)]
mod tests {
    use super::{
        bounced_within_retry_window, classify, offline_page, origin_prefix, probe, render_page,
        should_fallback_http_status, should_fallback_nav_error, Reach,
    };
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::time::{Duration, Instant};
    use tauri::Url;

    #[test]
    fn names_the_link_that_is_down() {
        assert_eq!(classify(0, 200, true), Reach::Up);
        assert_eq!(classify(0, 502, true), Reach::ServerDown(502));
        assert_eq!(classify(6, 0, false), Reach::NoTailnet);
        assert_eq!(classify(7, 0, false), Reach::HostDown);
        assert_eq!(classify(28, 0, false), Reach::HostDown);
        assert_eq!(classify(28, 0, true), Reach::ServerDown(0));
        assert_eq!(classify(35, 0, true), Reach::Unknown(35));
    }

    #[test]
    fn offline_page_names_the_failure_and_retries() {
        let page = offline_page(&Reach::ServerDown(502));
        assert!(page.contains("HTTP 502"));
        assert!(page.contains(r#"http-equiv="refresh" content="5""#));
    }

    #[test]
    fn navigation_error_fallback_skips_cancellations_offline_and_external_origins() {
        let origin = "https://mini.example:8447";
        assert!(!should_fallback_nav_error(-999, Some("https://mini.example:8447/"), origin));
        assert!(!should_fallback_nav_error(102, Some("https://mini.example:8447/"), origin));
        assert!(!should_fallback_nav_error(102, None, origin));
        assert!(!should_fallback_nav_error(-1004, Some("comma-offline://localhost/"), origin));
        assert!(!should_fallback_nav_error(-1004, Some("https://other.example/"), origin));
        assert!(!should_fallback_nav_error(-1004, Some("https://mini.example:84470/"), origin));
        assert!(should_fallback_nav_error(-1004, Some("https://mini.example:8447/"), origin));
        assert!(should_fallback_nav_error(-1009, None, origin));
    }

    #[test]
    fn http_5xx_fallback_triggers_only_for_target_origin() {
        let target = Url::parse("https://mini.example:8447/").expect("valid url");
        let origin = origin_prefix(&target);
        assert_eq!(origin, "https://mini.example:8447");
        assert!(should_fallback_http_status(502, Some("https://mini.example:8447/"), &origin));
        assert!(should_fallback_http_status(502, Some("https://mini.example:8447"), &origin));
        assert!(!should_fallback_http_status(200, Some("https://mini.example:8447/"), &origin));
        assert!(!should_fallback_http_status(404, Some("https://mini.example:8447/"), &origin));
        assert!(!should_fallback_http_status(502, Some("https://other.example/"), &origin));
        assert!(!should_fallback_http_status(502, Some("https://mini.example:84470/"), &origin));
        assert!(!should_fallback_http_status(502, Some("https://mini.example.evil.com/"), "https://mini.example"));
        assert!(!should_fallback_http_status(502, Some("https://mini.example@evil.com/"), "https://mini.example"));
    }

    #[test]
    fn probe_checks_target_page_even_when_health_is_200_and_render_avoids_zero_delay_bounce() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let addr = listener.local_addr().expect("local addr");
        let server = std::thread::spawn(move || {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().expect("accept");
                let mut buf = [0u8; 1024];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let resp = if req.starts_with("GET /api/health ") {
                    "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"
                } else {
                    "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 4\r\nConnection: close\r\n\r\nfail"
                };
                let _ = stream.write_all(resp.as_bytes());
            }
        });
        let target = Url::parse(&format!("http://{addr}/")).expect("target url");
        assert_eq!(probe(&target), Reach::ServerDown(500));
        server.join().expect("server thread");

        let now = Instant::now();
        assert!(bounced_within_retry_window(now, Some(now - Duration::from_secs(1))));
        assert!(!bounced_within_retry_window(now, Some(now - Duration::from_secs(10))));
        let bounced = render_page(&target, &Reach::Up, true);
        assert!(bounced.contains(&format!(r#"http-equiv="refresh" content="5;url={target}""#)));
        assert!(!bounced.contains(r#"content="0;"#));
    }
}
