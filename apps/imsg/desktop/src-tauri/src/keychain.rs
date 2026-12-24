//! Stores the per-install 32-byte message-copy encryption key in the macOS login keychain
//! via `/usr/bin/security`.
//!
//! Because Apple's signed `/usr/bin/security` tool creates and reads the item, rebuilding
//! Comma's ad-hoc-signed desktop shell does not change the trusted binary on the keychain
//! ACL and never triggers a keychain password prompt.
//!
//! Security boundary: this protects copied files and backups at rest, not a Mac someone is
//! already using, because any program running as Milad can read the item with `/usr/bin/security`.
//! Error messages must never contain "not found" because the page uses that phrase to detect an
//! older shell that does not expose `message_copy_key`.

use std::collections::HashMap;
#[cfg(target_os = "macos")]
use std::ffi::{c_char, c_void, CString};
use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const SERVICE_NAME: &str = "Comma message copy";
const SECURITY_BIN: &str = "/usr/bin/security";
const KEY_LEN: usize = 32;
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(5);
const POLL_INTERVAL: Duration = Duration::from_millis(10);
const MAX_STDOUT_BYTES: usize = 4096;

const ERR_SEC_ITEM_NOT_FOUND: i32 = 44;

#[cfg(target_os = "macos")]
const ERR_SEC_SUCCESS: i32 = 0;
#[cfg(target_os = "macos")]
const ERR_SEC_NO_SUCH_KEYCHAIN: i32 = -25294;
#[cfg(target_os = "macos")]
const K_SEC_UNLOCK_STATE_STATUS: u32 = 1;

#[cfg(target_os = "macos")]
#[link(name = "Security", kind = "framework")]
extern "C" {
    fn SecKeychainCopyDefault(keychain: *mut *mut c_void) -> i32;
    fn SecKeychainOpen(path_name: *const c_char, keychain: *mut *mut c_void) -> i32;
    fn SecKeychainGetStatus(keychain: *mut c_void, keychain_status: *mut u32) -> i32;
}

#[cfg(target_os = "macos")]
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(cf: *const c_void);
}

/// Checks via Security.framework that the target keychain exists and is already unlocked
/// before invoking `/usr/bin/security`, so a locked or missing keychain fails immediately
/// without triggering a macOS SecurityAgent unlock prompt.
#[cfg(target_os = "macos")]
fn ensure_keychain_unlocked(keychain: Option<&Path>) -> Result<(), String> {
    struct CfGuard(*mut c_void);
    impl Drop for CfGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CFRelease(self.0) };
            }
        }
    }

    let mut kc_ref: *mut c_void = std::ptr::null_mut();
    let open_status = match keychain {
        Some(path) => {
            let path_str = path
                .to_str()
                .ok_or_else(|| "keychain path is not valid UTF-8".to_owned())?;
            let c_path = CString::new(path_str)
                .map_err(|_| "keychain path contains interior NUL".to_owned())?;
            unsafe { SecKeychainOpen(c_path.as_ptr(), &mut kc_ref) }
        }
        None => unsafe { SecKeychainCopyDefault(&mut kc_ref) },
    };
    let _guard = CfGuard(kc_ref);
    if open_status != ERR_SEC_SUCCESS || kc_ref.is_null() {
        return Err(match open_status {
            ERR_SEC_NO_SUCH_KEYCHAIN => "keychain does not exist".to_owned(),
            code => format!("keychain unavailable (status {code})"),
        });
    }

    let mut status_bits: u32 = 0;
    let status_rc = unsafe { SecKeychainGetStatus(kc_ref, &mut status_bits) };
    if status_rc != ERR_SEC_SUCCESS {
        return Err(match status_rc {
            ERR_SEC_NO_SUCH_KEYCHAIN => "keychain does not exist".to_owned(),
            code => format!("keychain status unavailable (status {code})"),
        });
    }
    if (status_bits & K_SEC_UNLOCK_STATE_STATUS) == 0 {
        return Err("keychain is locked".to_owned());
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn ensure_keychain_unlocked(_keychain: Option<&Path>) -> Result<(), String> {
    Err("macOS keychain is unavailable on this platform".to_owned())
}

const B64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

enum EntryState {
    Idle,
    Loading,
    Ready(String),
}

struct KeyCache {
    entries: Mutex<HashMap<String, EntryState>>,
    ready: Condvar,
}

impl KeyCache {
    fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            ready: Condvar::new(),
        }
    }

    fn get_or_load(
        &self,
        account: &str,
        loader: impl FnOnce() -> Result<String, String>,
    ) -> Result<String, String> {
        let mut guard = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        loop {
            match guard.get(account) {
                Some(EntryState::Ready(key)) => return Ok(key.clone()),
                Some(EntryState::Loading) => {
                    guard = self
                        .ready
                        .wait(guard)
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                }
                Some(EntryState::Idle) | None => {
                    guard.insert(account.to_owned(), EntryState::Loading);
                    break;
                }
            }
        }
        drop(guard);

        struct ResetOnDrop<'a> {
            cache: &'a KeyCache,
            account: String,
            completed: bool,
        }

        impl Drop for ResetOnDrop<'_> {
            fn drop(&mut self) {
                if !self.completed {
                    let mut guard = self
                        .cache
                        .entries
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    guard.insert(self.account.clone(), EntryState::Idle);
                    self.cache.ready.notify_all();
                }
            }
        }

        let mut reset = ResetOnDrop {
            cache: self,
            account: account.to_owned(),
            completed: false,
        };

        let result = loader();

        let mut guard = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match &result {
            Ok(key) => {
                guard.insert(account.to_owned(), EntryState::Ready(key.clone()));
            }
            Err(_) => {
                guard.insert(account.to_owned(), EntryState::Idle);
            }
        }
        reset.completed = true;
        self.ready.notify_all();
        result
    }
}

static CACHE: OnceLock<KeyCache> = OnceLock::new();

fn cache() -> &'static KeyCache {
    CACHE.get_or_init(KeyCache::new)
}

/// Start loading or creating the key off the UI thread during shell launch.
pub fn spawn_prefetch(account: String) {
    let _ = std::thread::Builder::new()
        .name("comma-keychain".to_owned())
        .spawn(move || {
            let _ = get_cached_key(&account);
        });
}

/// Return the cached base64 32-byte key for `account`, waiting on any in-flight prefetch
/// or running the keychain lookup/create if needed.
pub fn get_cached_key(account: &str) -> Result<String, String> {
    cache().get_or_load(account, || {
        get_or_create_key(SERVICE_NAME, account, None, DEFAULT_TIMEOUT)
    })
}

pub fn encode_base64(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;

        out.push(B64_TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(B64_TABLE[((n >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(B64_TABLE[((n >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(B64_TABLE[(n & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn decode_b64_char(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

pub fn decode_base64(input: &str) -> Option<Vec<u8>> {
    let bytes = input.as_bytes();
    if bytes.is_empty() || bytes.len() % 4 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity((bytes.len() / 4) * 3);
    let total_chunks = bytes.len() / 4;
    for (idx, chunk) in bytes.chunks_exact(4).enumerate() {
        let is_last = idx + 1 == total_chunks;
        let v0 = decode_b64_char(chunk[0])?;
        let v1 = decode_b64_char(chunk[1])?;
        match (chunk[2], chunk[3]) {
            (b'=', b'=') if is_last => {
                if (v1 & 0x0f) != 0 {
                    return None;
                }
                out.push((v0 << 2) | (v1 >> 4));
            }
            (c2, b'=') if is_last => {
                let v2 = decode_b64_char(c2)?;
                if (v2 & 0x03) != 0 {
                    return None;
                }
                out.push((v0 << 2) | (v1 >> 4));
                out.push((v1 << 4) | (v2 >> 2));
            }
            (c2, c3) => {
                let v2 = decode_b64_char(c2)?;
                let v3 = decode_b64_char(c3)?;
                out.push((v0 << 2) | (v1 >> 4));
                out.push((v1 << 4) | (v2 >> 2));
                out.push((v2 << 6) | v3);
            }
        }
    }
    Some(out)
}

pub fn is_valid_key_base64(value: &str) -> bool {
    decode_base64(value).is_some_and(|decoded| decoded.len() == KEY_LEN)
}

fn generate_random_key_base64() -> Result<String, String> {
    let mut raw = [0u8; KEY_LEN];
    let mut urandom =
        File::open("/dev/urandom").map_err(|_| "failed to open /dev/urandom".to_owned())?;
    urandom
        .read_exact(&mut raw)
        .map_err(|_| "failed to read random key bytes".to_owned())?;
    let encoded = encode_base64(&raw);
    raw.fill(0);
    Ok(encoded)
}

fn validate_security_arg(label: &str, value: &str) -> Result<(), String> {
    if value.is_empty() {
        return Err(format!("keychain {label} must not be empty"));
    }
    if value
        .bytes()
        .any(|b| matches!(b, 0 | b'\n' | b'\r' | b'"' | b'\'' | b'\\'))
    {
        return Err(format!("keychain {label} contains disallowed characters"));
    }
    Ok(())
}

enum WaitResult {
    Exited { code: Option<i32>, stdout: Vec<u8> },
    TimedOut,
}

fn wait_with_timeout(
    mut child: Child,
    timeout: Duration,
    capture_stdout: bool,
) -> Result<WaitResult, String> {
    let stdout_handle = if capture_stdout {
        child.stdout.take().map(|mut pipe| {
            std::thread::spawn(move || {
                let mut collected = Vec::new();
                let mut buf = [0u8; 512];
                while let Ok(read) = pipe.read(&mut buf) {
                    if read == 0 {
                        break;
                    }
                    if collected.len() < MAX_STDOUT_BYTES {
                        let remaining = MAX_STDOUT_BYTES - collected.len();
                        collected.extend_from_slice(&buf[..read.min(remaining)]);
                    }
                }
                collected
            })
        })
    } else {
        None
    };

    let deadline = Instant::now() + timeout;
    loop {
        match child
            .try_wait()
            .map_err(|_| "failed to poll security process".to_owned())?
        {
            Some(status) => {
                let stdout = stdout_handle
                    .and_then(|handle| handle.join().ok())
                    .unwrap_or_default();
                return Ok(WaitResult::Exited {
                    code: status.code(),
                    stdout,
                });
            }
            None => {
                let now = Instant::now();
                if now >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    if let Some(handle) = stdout_handle {
                        let _ = handle.join();
                    }
                    return Ok(WaitResult::TimedOut);
                }
                std::thread::sleep(POLL_INTERVAL.min(deadline - now));
            }
        }
    }
}

enum LookupOutcome {
    Found(String),
    NotFound,
}

fn find_key(
    service: &str,
    account: &str,
    keychain: Option<&Path>,
    timeout: Duration,
) -> Result<LookupOutcome, String> {
    let mut cmd = Command::new(SECURITY_BIN);
    cmd.args(["find-generic-password", "-s", service, "-a", account, "-w"]);
    if let Some(kc) = keychain {
        cmd.arg(kc);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let child = cmd
        .spawn()
        .map_err(|_| "failed to start security lookup".to_owned())?;
    match wait_with_timeout(child, timeout, true)? {
        WaitResult::TimedOut => Err("keychain lookup timed out".to_owned()),
        WaitResult::Exited {
            code: Some(0),
            stdout,
        } => {
            let text = std::str::from_utf8(&stdout)
                .map_err(|_| "keychain item is not valid UTF-8".to_owned())?
                .trim();
            if !is_valid_key_base64(text) {
                return Err("keychain item is not a valid 32-byte base64 key".to_owned());
            }
            Ok(LookupOutcome::Found(text.to_owned()))
        }
        WaitResult::Exited {
            code: Some(ERR_SEC_ITEM_NOT_FOUND),
            ..
        } => Ok(LookupOutcome::NotFound),
        WaitResult::Exited { code, .. } => Err(format!(
            "keychain lookup failed (exit {})",
            code.map_or_else(|| "signal".to_owned(), |c| c.to_string())
        )),
    }
}

fn add_key_via_stdin(
    service: &str,
    account: &str,
    key_b64: &str,
    keychain: Option<&Path>,
    timeout: Duration,
) -> Result<Option<i32>, String> {
    let keychain_str = match keychain {
        Some(kc) => {
            let s = kc
                .to_str()
                .ok_or_else(|| "keychain path is not valid UTF-8".to_owned())?;
            validate_security_arg("path", s)?;
            Some(s)
        }
        None => None,
    };

    let mut script = format!(
        "add-generic-password -s \"{service}\" -a \"{account}\" -w \"{key_b64}\""
    );
    if let Some(kc) = keychain_str {
        script.push_str(&format!(" \"{kc}\""));
    }
    script.push('\n');
    let mut script_bytes = script.into_bytes();

    let mut child = Command::new(SECURITY_BIN)
        .arg("-i")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| {
            script_bytes.fill(0);
            "failed to start security write".to_owned()
        })?;

    let write_result = if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(&script_bytes)
    } else {
        Ok(())
    };
    script_bytes.fill(0);

    if write_result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
        return Err("failed to pass key to security stdin".to_owned());
    }

    match wait_with_timeout(child, timeout, false)? {
        WaitResult::TimedOut => Err("keychain write timed out".to_owned()),
        WaitResult::Exited { code, .. } => Ok(code),
    }
}

/// Read the 32-byte base64 key from the keychain, creating it only when missing (exit 44).
///
/// Concurrent creators pass no `-U` flag so an existing item is never overwritten, then
/// read back from the keychain so every caller converges on the single stored key.
pub fn get_or_create_key(
    service: &str,
    account: &str,
    keychain: Option<&Path>,
    timeout: Duration,
) -> Result<String, String> {
    validate_security_arg("service", service)?;
    validate_security_arg("account", account)?;
    ensure_keychain_unlocked(keychain)?;

    match find_key(service, account, keychain, timeout)? {
        LookupOutcome::Found(key) => Ok(key),
        LookupOutcome::NotFound => {
            let candidate = generate_random_key_base64()?;
            let add_code = add_key_via_stdin(service, account, &candidate, keychain, timeout);
            candidate.into_bytes().fill(0);
            let add_exit = add_code?;

            // Always read back from the keychain so concurrent launches converge on the
            // single stored key and a failed write (e.g. missing keychain) never fabricates one.
            match find_key(service, account, keychain, timeout)? {
                LookupOutcome::Found(stored) => Ok(stored),
                LookupOutcome::NotFound => Err(format!(
                    "keychain write did not persist key (exit {})",
                    add_exit.map_or_else(|| "signal".to_owned(), |c| c.to_string())
                )),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Barrier};

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn unique_id(prefix: &str) -> String {
        let n = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        format!("{prefix}-{}-{n}-{nanos}", std::process::id())
    }

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(prefix: &str) -> Self {
            let path = std::env::temp_dir().join(unique_id(prefix));
            std::fs::create_dir_all(&path).expect("create temp test dir");
            Self(path)
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[cfg(target_os = "macos")]
    struct TempKeychainGuard {
        _dir: TempDirGuard,
        path: PathBuf,
    }

    #[cfg(target_os = "macos")]
    impl TempKeychainGuard {
        fn create(password: &str) -> Self {
            let dir = TempDirGuard::new("comma-kc-test");
            let path = dir.0.join("test.keychain-db");
            let status = Command::new(SECURITY_BIN)
                .args(["create-keychain", "-p", password])
                .arg(&path)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .expect("create temp keychain");
            assert!(status.success(), "create-keychain failed: {status}");
            let status = Command::new(SECURITY_BIN)
                .args(["unlock-keychain", "-p", password])
                .arg(&path)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .expect("unlock temp keychain");
            assert!(status.success(), "unlock-keychain failed: {status}");
            Self { _dir: dir, path }
        }

        fn lock(&self) {
            let status = Command::new(SECURITY_BIN)
                .arg("lock-keychain")
                .arg(&self.path)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .expect("lock temp keychain");
            assert!(status.success(), "lock-keychain failed: {status}");
        }
    }

    #[cfg(target_os = "macos")]
    impl Drop for TempKeychainGuard {
        fn drop(&mut self) {
            let _ = Command::new(SECURITY_BIN)
                .arg("delete-keychain")
                .arg(&self.path)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }

    #[cfg(target_os = "macos")]
    struct LoginItemGuard {
        service: String,
        account: String,
    }

    #[cfg(target_os = "macos")]
    impl Drop for LoginItemGuard {
        fn drop(&mut self) {
            let _ = Command::new(SECURITY_BIN)
                .args([
                    "delete-generic-password",
                    "-s",
                    &self.service,
                    "-a",
                    &self.account,
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }

    #[test]
    fn base64_round_trip_and_strict_32_byte_validation() {
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");

        let raw: [u8; 32] = std::array::from_fn(|i| (i as u8).wrapping_mul(7).wrapping_add(3));
        let encoded = encode_base64(&raw);
        assert_eq!(encoded.len(), 44);
        assert!(is_valid_key_base64(&encoded));
        assert_eq!(decode_base64(&encoded).as_deref(), Some(raw.as_slice()));

        assert!(!is_valid_key_base64(""));
        assert!(!is_valid_key_base64("Zm9vYmFy")); // 6 bytes, not 32
        assert!(!is_valid_key_base64(&format!("{}!", &encoded[..43])));
        // Non-zero trailing padding bits must be rejected.
        let non_canonical = format!("{}B=", &encoded[..42]);
        assert!(!is_valid_key_base64(&non_canonical));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn first_run_creates_key_and_subsequent_runs_return_same_key() {
        let kc = TempKeychainGuard::create("test-pass-1");
        let service = format!("Comma message copy test {}", unique_id("first"));
        let account = "com.milad.comma.test.first";

        let first = get_or_create_key(&service, account, Some(&kc.path), Duration::from_secs(5))
            .expect("first run creates key");
        assert!(is_valid_key_base64(&first));
        assert_eq!(decode_base64(&first).unwrap().len(), 32);

        let second = get_or_create_key(&service, account, Some(&kc.path), Duration::from_secs(5))
            .expect("second run reads key");
        assert_eq!(first, second);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn concurrent_first_launches_agree_on_single_key() {
        let kc = TempKeychainGuard::create("test-pass-2");
        let service = format!("Comma message copy test {}", unique_id("race"));
        let account = "com.milad.comma.test.race";

        let workers = 4;
        let barrier = Arc::new(Barrier::new(workers));
        let mut handles = Vec::with_capacity(workers);
        for _ in 0..workers {
            let b = Arc::clone(&barrier);
            let svc = service.clone();
            let path = kc.path.clone();
            handles.push(std::thread::spawn(move || {
                b.wait();
                get_or_create_key(&svc, account, Some(&path), Duration::from_secs(5))
            }));
        }

        let keys: Vec<String> = handles
            .into_iter()
            .map(|h| h.join().expect("worker join").expect("worker got key"))
            .collect();
        assert!(is_valid_key_base64(&keys[0]));
        for key in &keys[1..] {
            assert_eq!(key, &keys[0], "concurrent launches must converge on one key");
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn locked_keychain_returns_error_within_timeout_and_never_overwrites() {
        let kc = TempKeychainGuard::create("test-pass-3");
        let service = format!("Comma message copy test {}", unique_id("locked"));
        let account = "com.milad.comma.test.locked";

        let original =
            get_or_create_key(&service, account, Some(&kc.path), Duration::from_secs(5))
                .expect("seed key while unlocked");

        kc.lock();
        let started = Instant::now();
        let err = get_or_create_key(&service, account, Some(&kc.path), Duration::from_millis(600))
            .expect_err("locked keychain must error instead of hanging");
        let elapsed = started.elapsed();
        assert!(
            elapsed < Duration::from_secs(2),
            "locked keychain exceeded bounded timeout: {elapsed:?}"
        );
        assert!(
            err.contains("locked") || err.contains("timed out") || err.contains("failed"),
            "unexpected locked error: {err}"
        );
        assert!(
            !err.to_ascii_lowercase().contains("not found"),
            "error text must not contain 'not found': {err}"
        );

        // Unlock again and verify the original key was never overwritten.
        let status = Command::new(SECURITY_BIN)
            .args(["unlock-keychain", "-p", "test-pass-3"])
            .arg(&kc.path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("re-unlock temp keychain");
        assert!(status.success());

        let after = get_or_create_key(&service, account, Some(&kc.path), Duration::from_secs(5))
            .expect("read key after re-unlock");
        assert_eq!(original, after);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn missing_keychain_returns_error_without_hanging() {
        let dir = TempDirGuard::new("comma-kc-missing");
        let missing = dir.0.join("does-not-exist.keychain-db");
        let service = format!("Comma message copy test {}", unique_id("missing"));
        let account = "com.milad.comma.test.missing";

        let started = Instant::now();
        let err = get_or_create_key(&service, account, Some(&missing), Duration::from_secs(2))
            .expect_err("missing keychain must fail");
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "missing keychain hung"
        );
        assert!(
            err.contains("does not exist")
                || err.contains("write did not persist")
                || err.contains("failed"),
            "unexpected missing-keychain error: {err}"
        );
        assert!(
            !err.to_ascii_lowercase().contains("not found"),
            "error text must not contain 'not found': {err}"
        );
    }

    #[test]
    fn timeout_kills_stalled_subprocess() {
        let child = Command::new("/bin/sleep")
            .arg("10")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn sleep");
        let started = Instant::now();
        let outcome =
            wait_with_timeout(child, Duration::from_millis(150), true).expect("wait_with_timeout");
        assert!(
            matches!(outcome, WaitResult::TimedOut),
            "stalled subprocess must time out"
        );
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "timeout kill took too long"
        );
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn non_macos_returns_unavailable_error_without_not_found_phrase() {
        let err = get_or_create_key("Comma message copy test", "acct", None, Duration::from_secs(1))
            .expect_err("non-macOS keychain must fail");
        assert!(err.contains("unavailable"), "unexpected error: {err}");
        assert!(
            !err.to_ascii_lowercase().contains("not found"),
            "error text must not contain 'not found': {err}"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn invalid_existing_item_errors_without_overwriting() {
        let kc = TempKeychainGuard::create("test-pass-4");
        let service = format!("Comma message copy test {}", unique_id("corrupt"));
        let account = "com.milad.comma.test.corrupt";

        let status = Command::new(SECURITY_BIN)
            .args([
                "add-generic-password",
                "-s",
                &service,
                "-a",
                account,
                "-w",
                "not-a-32-byte-key",
            ])
            .arg(&kc.path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("seed invalid item");
        assert!(status.success());

        let err = get_or_create_key(&service, account, Some(&kc.path), Duration::from_secs(5))
            .expect_err("invalid item must return error");
        assert!(err.contains("not a valid 32-byte base64 key"));
        assert!(
            !err.to_ascii_lowercase().contains("not found"),
            "error text must not contain 'not found': {err}"
        );

        // Confirm the original item was not overwritten.
        let out = Command::new(SECURITY_BIN)
            .args(["find-generic-password", "-s", &service, "-a", account, "-w"])
            .arg(&kc.path)
            .output()
            .expect("read back corrupt item");
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "not-a-32-byte-key");
    }

    #[test]
    fn cache_deduplicates_in_flight_load_and_retries_after_error() {
        let cache = KeyCache::new();
        let calls = Arc::new(AtomicU64::new(0));

        // First call fails -> state must return to Idle so a subsequent call can succeed.
        let err = cache
            .get_or_load("acct", || {
                calls.fetch_add(1, Ordering::SeqCst);
                Err("transient lock".to_owned())
            })
            .expect_err("transient error");
        assert_eq!(err, "transient lock");
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // Two concurrent callers share one successful load.
        let valid_key = encode_base64(&[42u8; 32]);
        let cache = Arc::new(cache);
        let barrier = Arc::new(Barrier::new(2));
        let mut handles = Vec::new();
        for _ in 0..2 {
            let c = Arc::clone(&cache);
            let b = Arc::clone(&barrier);
            let counter = Arc::clone(&calls);
            let k = valid_key.clone();
            handles.push(std::thread::spawn(move || {
                b.wait();
                c.get_or_load("acct", || {
                    counter.fetch_add(1, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(50));
                    Ok(k)
                })
            }));
        }
        for h in handles {
            assert_eq!(h.join().unwrap().unwrap(), valid_key);
        }
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn two_ad_hoc_builds_with_different_code_hashes_share_login_keychain_item_without_prompt() {
        let dir = TempDirGuard::new("comma-kc-codesign");
        let service = format!("Comma message copy test {}", unique_id("codesign"));
        let account = "com.milad.comma.keychain-test";
        let guard = LoginItemGuard {
            service: service.clone(),
            account: account.to_owned(),
        };

        let keychain_src = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/keychain.rs");
        let rustc = std::env::var("RUSTC").unwrap_or_else(|_| "rustc".to_owned());

        let build_helper = |name: &str, tag: &str| -> (PathBuf, String, String) {
            let rs_path = dir.0.join(format!("{name}.rs"));
            let bin_path = dir.0.join(name);
            let src = format!(
                r#"#![allow(dead_code)]
#[path = {path:?}]
mod keychain;
static BUILD_TAG: &str = {tag:?};
fn main() {{
    let _ = std::hint::black_box(BUILD_TAG);
    let mut args = std::env::args().skip(1);
    let service = args.next().expect("service");
    let account = args.next().expect("account");
    match keychain::get_or_create_key(&service, &account, None, std::time::Duration::from_secs(5)) {{
        Ok(key) => println!("{{key}}"),
        Err(err) => {{
            eprintln!("{{err}}");
            std::process::exit(1);
        }}
    }}
}}
"#,
                path = keychain_src.to_str().expect("utf8 path"),
                tag = tag
            );
            std::fs::write(&rs_path, src).expect("write helper source");

            let compile = Command::new(&rustc)
                .args(["--edition=2021", "-C", "opt-level=0", "-o"])
                .arg(&bin_path)
                .arg(&rs_path)
                .output()
                .expect("run rustc");
            assert!(
                compile.status.success(),
                "rustc failed: {}",
                String::from_utf8_lossy(&compile.stderr)
            );

            let sign = Command::new("/usr/bin/codesign")
                .args(["--force", "--sign", "-", "--identifier", account])
                .arg(&bin_path)
                .output()
                .expect("run codesign");
            assert!(
                sign.status.success(),
                "codesign failed: {}",
                String::from_utf8_lossy(&sign.stderr)
            );

            let info = Command::new("/usr/bin/codesign")
                .args(["-dvvv"])
                .arg(&bin_path)
                .output()
                .expect("inspect codesign");
            assert!(info.status.success());
            let stderr = String::from_utf8_lossy(&info.stderr);
            let ident = stderr
                .lines()
                .find_map(|l| l.strip_prefix("Identifier="))
                .expect("Identifier line")
                .to_owned();
            let cdhash = stderr
                .lines()
                .find_map(|l| l.strip_prefix("CDHash="))
                .expect("CDHash line")
                .to_owned();
            (bin_path, ident, cdhash)
        };

        let (bin_a, ident_a, hash_a) = build_helper("comma_kc_a", "comma-build-a-v1");
        let (bin_b, ident_b, hash_b) = build_helper("comma_kc_b", "comma-build-b-v2");
        assert_eq!(ident_a, account);
        assert_eq!(ident_b, account);
        assert_ne!(hash_a, hash_b, "the two builds must have distinct CDHashes");

        let out_a = Command::new(&bin_a)
            .args([&service, account])
            .output()
            .expect("run build A");
        assert!(
            out_a.status.success(),
            "build A failed: {}",
            String::from_utf8_lossy(&out_a.stderr)
        );
        let key_a = String::from_utf8(out_a.stdout).expect("utf8").trim().to_owned();
        assert!(is_valid_key_base64(&key_a));

        let out_b = Command::new(&bin_b)
            .args([&service, account])
            .output()
            .expect("run build B");
        assert!(
            out_b.status.success(),
            "build B failed: {}",
            String::from_utf8_lossy(&out_b.stderr)
        );
        let key_b = String::from_utf8(out_b.stdout).expect("utf8").trim().to_owned();
        assert!(
            key_a == key_b,
            "rebuilt ad-hoc binary must read the exact same key"
        );

        drop(guard);

        // Verify cleanup removed the test item from the login keychain.
        let verify_deleted = Command::new(SECURITY_BIN)
            .args(["find-generic-password", "-s", &service, "-a", account, "-w"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("verify test item deleted");
        assert_eq!(
            verify_deleted.code(),
            Some(ERR_SEC_ITEM_NOT_FOUND),
            "test item must be removed after test"
        );
    }
}
