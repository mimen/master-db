mod keychain;
mod reach;

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::menu::{AboutMetadata, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

const SOURCE_SHA: &str = env!("COMMA_SOURCE_SHA");
static ACTIVATION_STARTED: AtomicBool = AtomicBool::new(false);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopShellIdentity {
    source_sha: String,
    semver: String,
    bundle_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShellReleaseState {
    running_sha: String,
    staged_sha: Option<String>,
}

fn app_bundle_path() -> Result<PathBuf, String> {
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    executable
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
        .map(Path::to_path_buf)
        .filter(|path| path.extension().is_some_and(|extension| extension == "app"))
        .ok_or_else(|| "Comma is not running from an app bundle".to_owned())
}

fn plist_value(app: &Path, key: &str) -> Result<String, String> {
    let plist = app.join("Contents/Info.plist");
    let output = Command::new("/usr/libexec/PlistBuddy")
        .args(["-c", &format!("Print :{key}")])
        .arg(plist)
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(format!("missing {key} in Comma Info.plist"));
    }
    String::from_utf8(output.stdout)
        .map(|value| value.trim().to_owned())
        .map_err(|error| error.to_string())
}

fn identity_from_bundle(app: &Path) -> Result<DesktopShellIdentity, String> {
    Ok(DesktopShellIdentity {
        source_sha: plist_value(app, "CommaSourceSHA")?,
        semver: plist_value(app, "CFBundleShortVersionString")?,
        bundle_id: plist_value(app, "CFBundleIdentifier")?,
    })
}

#[tauri::command]
fn desktop_shell_identity(app: AppHandle) -> DesktopShellIdentity {
    DesktopShellIdentity {
        source_sha: SOURCE_SHA.to_owned(),
        semver: app.package_info().version.to_string(),
        bundle_id: app.config().identifier.clone(),
    }
}

fn read_staged_desktop_shell() -> Result<Option<DesktopShellIdentity>, String> {
    let staged = PathBuf::from(format!("{}.staged", app_bundle_path()?.display()));
    if !staged.is_dir() {
        return Ok(None);
    }
    identity_from_bundle(&staged).map(Some)
}

#[tauri::command]
async fn staged_desktop_shell() -> Result<Option<DesktopShellIdentity>, String> {
    tauri::async_runtime::spawn_blocking(read_staged_desktop_shell)
        .await
        .map_err(|_| "staged shell task failed".to_owned())?
}

fn is_full_lowercase_sha(sha: &str) -> bool {
    sha.len() == 40
        && sha
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn valid_staged_sha(staged: Option<DesktopShellIdentity>, expected_bundle_id: &str) -> Option<String> {
    staged
        .filter(|identity| identity.bundle_id == expected_bundle_id && is_full_lowercase_sha(&identity.source_sha))
        .map(|identity| identity.source_sha)
}

#[tauri::command]
async fn get_shell_release_state(app: AppHandle) -> Result<ShellReleaseState, String> {
    let expected_bundle_id = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Degrade missing, unpacked, incomplete, or mismatched staged bundles to None instead of failing the poll.
        let staged_sha = valid_staged_sha(read_staged_desktop_shell().ok().flatten(), &expected_bundle_id);
        Ok(ShellReleaseState {
            running_sha: SOURCE_SHA.to_owned(),
            staged_sha,
        })
    })
    .await
    .map_err(|_| "shell release state task failed".to_owned())?
}

fn start_staged_desktop_activation(
    app: AppHandle,
    expected_source_sha: &str,
) -> Result<(), String> {
    let app_bundle = app_bundle_path()?;
    let staged_bundle = PathBuf::from(format!("{}.staged", app_bundle.display()));
    let staged_identity = identity_from_bundle(&staged_bundle)?;
    if staged_identity.source_sha != expected_source_sha {
        return Err("staged shell SHA does not match expectedSourceSha".to_owned());
    }
    if staged_identity.bundle_id != app.config().identifier {
        return Err("staged shell bundle ID does not match Comma".to_owned());
    }

    let helper = app
        .path()
        .resolve("bin/desktop-activate.sh", BaseDirectory::Resource)
        .map_err(|error| error.to_string())?;
    if !helper.is_file() {
        return Err("Comma activation helper is missing".to_owned());
    }

    let pid = std::process::id().to_string();
    let ready_file = std::env::temp_dir().join(format!("comma-activation-{pid}.ready"));
    let _ = fs::remove_file(&ready_file);
    let mut child = Command::new("/usr/bin/nohup")
        .arg("/bin/zsh")
        .arg("-c")
        .arg("unset PROCID PROCID_REF PROCID_OFF; exec -a comma:activator /bin/bash \"$@\"")
        .arg("comma:activator")
        .arg(helper)
        .args(["--app", &app_bundle.display().to_string()])
        .args(["--expected-sha", expected_source_sha])
        .args(["--wait-pid", &pid])
        .args(["--ready-file", &ready_file.display().to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("failed to start Comma activator: {error}"))?;

    // Match the helper's bounded lock wait, then leave a fixed verification
    // budget for codesign, plist, and architecture checks.
    let lock_wait_seconds = std::env::var("COMMA_ACTIVATION_LOCK_TIMEOUT_SECONDS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|value| *value <= 60)
        .unwrap_or(15);
    let deadline = Instant::now() + Duration::from_secs(lock_wait_seconds + 20);
    loop {
        if ready_file.is_file() {
            let _ = fs::remove_file(&ready_file);
            break;
        }
        if let Some(status) = child.try_wait().map_err(|error| {
            let _ = fs::remove_file(&ready_file);
            error.to_string()
        })? {
            let _ = fs::remove_file(&ready_file);
            return Err(format!("Comma activator exited before readiness: {status}"));
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            let _ = fs::remove_file(&ready_file);
            return Err("Comma activator did not become ready".to_owned());
        }
        std::thread::sleep(Duration::from_millis(50));
    }

    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(100));
        app.exit(0);
    });
    Ok(())
}

#[tauri::command]
async fn activate_staged_desktop_shell(
    app: AppHandle,
    expected_source_sha: String,
) -> Result<(), String> {
    if !is_full_lowercase_sha(&expected_source_sha) {
        return Err("expectedSourceSha must be a full lowercase Git SHA".to_owned());
    }
    if ACTIVATION_STARTED.swap(true, Ordering::AcqRel) {
        return Err("Comma activation is already starting".to_owned());
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        start_staged_desktop_activation(app, &expected_source_sha)
    })
    .await
    .map_err(|_| "Comma activation task failed".to_owned())
    .and_then(|inner| inner);
    if result.is_err() {
        ACTIVATION_STARTED.store(false, Ordering::Release);
    }
    result
}

#[tauri::command]
async fn restart_to_staged_shell(app: AppHandle) -> Result<(), String> {
    let staged = staged_desktop_shell()
        .await?
        .ok_or_else(|| "no staged Comma update".to_owned())?;
    activate_staged_desktop_shell(app, staged.source_sha).await
}

#[tauri::command]
async fn message_copy_key(app: AppHandle) -> Result<String, String> {
    let account = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || keychain::get_cached_key(&account))
        .await
        .map_err(|_| "keychain task failed".to_owned())?
}

const PRODUCTION_BUNDLE_ID: &str = "com.milad.imsg.desktop";
const PRODUCTION_APP_PATH: &str = "/Users/mimen/Applications/Comma.app";

fn executable_app_bundle(executable_path: &Path) -> Option<&Path> {
    let macos = executable_path.parent()?;
    if macos.file_name()? != "MacOS" {
        return None;
    }
    let contents = macos.parent()?;
    if contents.file_name()? != "Contents" {
        return None;
    }
    contents.parent()
}

fn production_identity_allowed(identifier: &str, executable_path: &Path) -> bool {
    identifier != PRODUCTION_BUNDLE_ID
        || executable_app_bundle(executable_path) == Some(Path::new(PRODUCTION_APP_PATH))
}

fn should_close_window_directly(url: Option<&tauri::Url>, target_origin: Option<&str>) -> bool {
    match url {
        None => true,
        Some(url) => {
            url.scheme() == reach::SCHEME
                || target_origin.is_some_and(|origin| !reach::matches_origin(url.as_str(), origin))
        }
    }
}

fn is_allowed_external_scheme(scheme: &str) -> bool {
    matches!(scheme, "http" | "https" | "mailto" | "tel" | "facetime" | "facetime-audio")
}

#[derive(Debug, PartialEq, Eq)]
enum NavigationDecision {
    Allow,
    OpenExternal,
    Deny,
}

fn navigation_decision(url: &tauri::Url, target_origin: Option<&str>) -> NavigationDecision {
    if matches!(url.as_str(), "about:blank" | "about:srcdoc")
        || matches!(url.scheme(), "blob" | "tauri")
        || url.scheme() == reach::SCHEME
    {
        return NavigationDecision::Allow;
    }
    if target_origin.is_some_and(|origin| reach::matches_origin(url.as_str(), origin)) {
        return NavigationDecision::Allow;
    }
    if target_origin.is_none() && matches!(url.host_str(), Some("tauri.localhost")) {
        return NavigationDecision::Allow;
    }
    if matches!(url.scheme(), "mailto" | "tel" | "facetime" | "facetime-audio") {
        return NavigationDecision::OpenExternal;
    }
    NavigationDecision::Deny
}

/// The Mini URL the window loads, when the app is a remote shell rather than bundled assets.
fn remote_app_url(config: &tauri::Config) -> Option<tauri::Url> {
    #[cfg(dev)]
    if let Some(url) = &config.build.dev_url {
        return Some(url.clone());
    }
    match &config.build.frontend_dist {
        Some(tauri::utils::config::FrontendDist::Url(url)) => Some(url.clone()),
        _ => None,
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let new_message = MenuItemBuilder::with_id("conversation.new", "New Message")
        .accelerator("CmdOrCtrl+N")
        .build(app)?;
    let close = MenuItemBuilder::with_id("navigation.close", "Close Window")
        .accelerator("CmdOrCtrl+W")
        .build(app)?;
    let find = MenuItemBuilder::with_id("conversation.find", "Find in Conversation")
        .accelerator("CmdOrCtrl+F")
        .build(app)?;
    let search = MenuItemBuilder::with_id("palette.open", "Search")
        .accelerator("CmdOrCtrl+K")
        .build(app)?;
    let settings = MenuItemBuilder::with_id("settings.open", "Settings…")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;

    let display_name = app.package_info().name.clone();
    let app_menu = SubmenuBuilder::new(app, &display_name)
        .about(Some(AboutMetadata {
            name: Some(display_name),
            ..Default::default()
        }))
        .separator()
        .item(&settings)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .separator()
        .quit()
        .build()?;
    let file = SubmenuBuilder::new(app, "File")
        .item(&new_message)
        .separator()
        .item(&close)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let find_menu = SubmenuBuilder::new(app, "Find")
        .item(&find)
        .item(&search)
        .build()?;

    let window = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .fullscreen()
        .build()?;

    MenuBuilder::new(app)
        .item(&app_menu)
        .item(&file)
        .item(&edit)
        .item(&find_menu)
        .item(&window)
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .register_asynchronous_uri_scheme_protocol(reach::SCHEME, |context, _request, responder| {
            let target = remote_app_url(context.app_handle().config());
            std::thread::spawn(move || {
                let body = target.map_or_else(String::new, |target| reach::page(&target));
                responder.respond(
                    tauri::http::Response::builder()
                        .header("Content-Type", "text/html; charset=utf-8")
                        .body(body.into_bytes())
                        .expect("static headers"),
                );
            });
        })
        .invoke_handler(tauri::generate_handler![
            desktop_shell_identity,
            staged_desktop_shell,
            get_shell_release_state,
            activate_staged_desktop_shell,
            restart_to_staged_shell,
            message_copy_key
        ])
        .setup(|app| {
            let executable_path = std::env::current_exe()?;
            if !production_identity_allowed(&app.config().identifier, &executable_path) {
                return Err(std::io::Error::other(format!(
                    "production-identical desktop launch requires /Users/mimen/Applications/Comma.app: {}",
                    executable_path.display()
                ))
                .into());
            }
            let target = remote_app_url(app.config());
            let mut window_config = app
                .config()
                .app
                .windows
                .first()
                .cloned()
                .expect("main window config");
            if let Some(ref url) = target {
                window_config.url = tauri::WebviewUrl::External(url.clone());
            }
            // Start the WKWebView and its direct load before building Cocoa menus so
            // WebContent boots in parallel with menu setup and never waits on a Mini health check.
            let nav_target_origin = target.as_ref().map(reach::origin_prefix);
            let nav_handle = app.handle().clone();
            let new_window_handle = app.handle().clone();
            let window = tauri::WebviewWindowBuilder::from_config(app.handle(), &window_config)?
                .initialization_script(
                    "Object.defineProperty(window,'__IMSG_NATIVE_SHELL__',{value:true,enumerable:true});",
                )
                .on_navigation(move |url| match navigation_decision(url, nav_target_origin.as_deref()) {
                    NavigationDecision::Allow => true,
                    NavigationDecision::OpenExternal => {
                        let _ = nav_handle.opener().open_url(url.as_str(), None::<&str>);
                        false
                    }
                    NavigationDecision::Deny => false,
                })
                .on_new_window(move |url, _features| {
                    if is_allowed_external_scheme(url.scheme()) {
                        let _ = new_window_handle.opener().open_url(url.as_str(), None::<&str>);
                    }
                    tauri::webview::NewWindowResponse::Deny
                })
                .build()?;
            if let Some(ref url) = target {
                reach::install_offline_fallback(&window, url);
            }
            keychain::spawn_prefetch(app.config().identifier.clone());
            // Build and attach Cocoa menus on the next main-thread runloop turn so .setup()
            // returns immediately and AppKit starts pumping WKWebView IPC without waiting on menus.
            let menu_handle = app.handle().clone();
            let _ = app.handle().run_on_main_thread(move || {
                if let Ok(menu) = build_menu(&menu_handle) {
                    let _ = menu_handle.set_menu(menu);
                }
            });
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if let Some(window) = app.get_webview_window("main") {
                if id == "navigation.close" {
                    let target_origin = remote_app_url(app.config()).map(|u| reach::origin_prefix(&u));
                    let current = window.url().ok();
                    if should_close_window_directly(current.as_ref(), target_origin.as_deref()) {
                        let _ = window.close();
                        return;
                    }
                }
                let _ = window.emit("imsg-shortcut", id);
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::{
        is_allowed_external_scheme, is_full_lowercase_sha, navigation_decision,
        production_identity_allowed, should_close_window_directly, valid_staged_sha,
        DesktopShellIdentity, NavigationDecision, PRODUCTION_BUNDLE_ID,
    };
    use std::path::Path;
    use tauri::Url;

    #[test]
    fn production_identity_requires_the_canonical_installed_app() {
        for path in [
            "/tmp/target/release/imsg-desktop",
            "/Applications/Comma.app/Contents/MacOS/imsg-desktop",
            "/Users/mimen/Programming/Repos/convex-db/apps/imsg/desktop/src-tauri/target/release/bundle/macos/Comma.app/Contents/MacOS/imsg-desktop",
        ] {
            assert!(!production_identity_allowed(PRODUCTION_BUNDLE_ID, Path::new(path)));
        }
        assert!(production_identity_allowed(
            PRODUCTION_BUNDLE_ID,
            Path::new("/Users/mimen/Applications/Comma.app/Contents/MacOS/imsg-desktop")
        ));
    }

    #[test]
    fn development_bundle_identity_can_run_unpacked() {
        assert!(production_identity_allowed(
            "com.milad.comma.dev.b123456789abc",
            Path::new("/tmp/target/debug/imsg-desktop")
        ));
    }

    #[test]
    fn valid_staged_sha_rejects_mismatched_bundle_and_bad_sha() {
        let good_sha = "0123456789abcdef0123456789abcdef01234567";
        assert!(is_full_lowercase_sha(good_sha));
        assert!(!is_full_lowercase_sha("0123456789ABCDEF0123456789abcdef01234567"));
        assert!(!is_full_lowercase_sha("short"));

        let valid = DesktopShellIdentity {
            source_sha: good_sha.to_owned(),
            semver: "0.1.0".to_owned(),
            bundle_id: PRODUCTION_BUNDLE_ID.to_owned(),
        };
        assert_eq!(valid_staged_sha(Some(valid), PRODUCTION_BUNDLE_ID), Some(good_sha.to_owned()));

        let wrong_bundle = DesktopShellIdentity {
            source_sha: good_sha.to_owned(),
            semver: "0.1.0".to_owned(),
            bundle_id: "com.other.app".to_owned(),
        };
        assert_eq!(valid_staged_sha(Some(wrong_bundle), PRODUCTION_BUNDLE_ID), None);

        let bad_sha = DesktopShellIdentity {
            source_sha: "not-a-sha".to_owned(),
            semver: "0.1.0".to_owned(),
            bundle_id: PRODUCTION_BUNDLE_ID.to_owned(),
        };
        assert_eq!(valid_staged_sha(Some(bad_sha), PRODUCTION_BUNDLE_ID), None);
        assert_eq!(valid_staged_sha(None, PRODUCTION_BUNDLE_ID), None);
    }

    #[test]
    fn close_window_shortcut_closes_directly_on_offline_or_external_pages() {
        let origin = Some("https://mini.example:8447");
        let offline = Url::parse("comma-offline://localhost/").unwrap();
        let app_page = Url::parse("https://mini.example:8447/chat/1").unwrap();
        let external = Url::parse("https://other.example/").unwrap();

        assert!(should_close_window_directly(None, origin));
        assert!(should_close_window_directly(Some(&offline), origin));
        assert!(should_close_window_directly(Some(&external), origin));
        assert!(!should_close_window_directly(Some(&app_page), origin));
    }

    #[test]
    fn external_new_window_allowlist_blocks_unsafe_schemes() {
        for allowed in ["http", "https", "mailto", "tel", "facetime", "facetime-audio"] {
            assert!(is_allowed_external_scheme(allowed));
        }
        for blocked in ["file", "javascript", "data", "smb", "comma-offline", "blob"] {
            assert!(!is_allowed_external_scheme(blocked));
        }
    }

    #[test]
    fn navigation_policy_confines_webview_to_origin_and_safe_subframes() {
        let origin = Some("https://mini.example:8447");
        for allowed in [
            "https://mini.example:8447/",
            "https://mini.example:8447/chat/123",
            "comma-offline://localhost/",
            "about:blank",
            "about:srcdoc",
            "blob:https://mini.example:8447/uuid",
        ] {
            let url = Url::parse(allowed).unwrap();
            assert_eq!(navigation_decision(&url, origin), NavigationDecision::Allow, "{allowed}");
        }
        for open_external in ["mailto:alex@example.com", "tel:+15550001111", "facetime://+15550001111"] {
            let url = Url::parse(open_external).unwrap();
            assert_eq!(navigation_decision(&url, origin), NavigationDecision::OpenExternal, "{open_external}");
        }
        for denied in [
            "https://evil.example/",
            "https://mini.example:8448/",
            "https://mini.example.evil.com/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,hi",
        ] {
            let url = Url::parse(denied).unwrap();
            assert_eq!(navigation_decision(&url, origin), NavigationDecision::Deny, "{denied}");
        }
    }
}
