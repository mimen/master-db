//! The window's page lives on the Mac mini. Before navigating there, the shell checks that the
//! Mini answers and, while it doesn't, shows which link is down instead of a blank window.

use std::process::Command;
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

fn probe(target: &Url) -> Reach {
    let health = format!("{}/api/health", target.as_str().trim_end_matches('/'));
    let output = Command::new("/usr/bin/curl")
        .args(["-sS", "-o", "/dev/null", "--connect-timeout", "4", "-m", "6"])
        .args(["-w", "%{http_code} %{time_connect}", &health])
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

/// The scheme the window opens on. Every request re-checks the Mini, so the page either
/// redirects into the app or shows the broken link and asks again in `RETRY_SECONDS`.
pub const SCHEME: &str = "comma-offline";
const RETRY_SECONDS: u64 = 5;

pub fn page(target: &Url) -> String {
    let reach = probe(target);
    if reach == Reach::Up {
        return format!(r#"<meta http-equiv="refresh" content="0;url={target}">"#);
    }
    offline_page(&reach)
}

fn offline_page(reach: &Reach) -> String {
    let (title, detail) = explain(reach);
    format!(
        r#"<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">
<meta http-equiv="refresh" content="{RETRY_SECONDS}"><title>Comma</title><style>
body{{margin:0;height:100vh;display:grid;place-items:center;font:14px -apple-system,system-ui,sans-serif;
color:#1d1d1f;background:#fff;-webkit-user-select:none;cursor:default}}
@media (prefers-color-scheme:dark){{body{{color:#f5f5f7;background:#1c1c1e}}}}
main{{max-width:420px;padding:24px;text-align:center}}h1{{font-size:17px;margin:0 0 8px}}
p{{margin:0 0 6px;opacity:.75}}small{{opacity:.5}}</style>
<main><h1>{title}</h1><p>{detail}</p><small>Retrying every {RETRY_SECONDS} seconds. Last check <span id="t"></span>.</small></main>
<script>document.getElementById("t").textContent=new Date().toLocaleTimeString()</script>"#
    )
}

#[cfg(test)]
mod tests {
    use super::{classify, offline_page, Reach};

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
}
