use crate::settings::Settings;
use serde::Serialize;
use std::{
    collections::HashSet,
    env,
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, SocketAddrV4, TcpStream},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::webview::Cookie;

pub const NODE_DOWNLOAD_URL: &str = "https://nodejs.org/en/download";
pub const MIN_NODE_VERSION: (u32, u32, u32) = (22, 13, 0);

pub const OFFLINE: &str =
    "Your local room could not be reached. Click Start room again or check Room settings.";
pub const UNEXPECTED: &str =
    "The service on this port could not be verified as your Agent Hub room.";
pub const LOGIN_REJECTED: &str =
    "The Hub did not accept the connection. Check your room settings and try again.";
pub const NODE_REQUIRED: &str =
    "Node.js 22.13+ is needed to start your local room automatically.";
pub const RUNTIME_MISSING: &str =
    "The bundled Agent Hub runtime could not be found. Reinstall Agent Hub or choose a room folder in Room settings.";
pub const DIR_SERVER_MISSING: &str =
    "The configured room folder does not contain src/server.mjs. Choose another folder or use the built-in local room.";
pub const START_FAILED: &str =
    "Your local room did not finish starting. Try again or check Room settings.";

pub const MAX_CONNECT_BUDGET: Duration = Duration::from_secs(14);
const PROBE_CONNECT_TIMEOUT: Duration = Duration::from_millis(750);
const PROBE_IO_TIMEOUT: Duration = Duration::from_millis(2000);
const STARTUP_POLL_CONNECT_TIMEOUT: Duration = Duration::from_millis(250);
const STARTUP_POLL_INTERVAL: Duration = Duration::from_millis(150);
const STARTUP_WAIT_BUDGET: Duration = Duration::from_secs(10);
const STOP_WAIT_BUDGET: Duration = Duration::from_secs(3);
const LOGIN_TIMEOUT: Duration = Duration::from_secs(4);
const BACKOFF_MS: [u64; 4] = [200, 400, 800, 1500];

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const DETACHED_PROCESS: u32 = 0x0000_0008;
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

static LAUNCH_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

/// Strips a Windows extended-length verbatim path prefix (`\\?\` or `\\?\UNC\`)
/// so paths passed to Node.js (`argv[1]`, `cwd`, env vars) match standard Win32 paths.
pub fn strip_windows_verbatim_prefix(path: &Path) -> PathBuf {
    let Some(raw) = path.to_str() else {
        return path.to_path_buf();
    };
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        if rest
            .get(..4)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(r"UNC\"))
        {
            let unc_tail = &rest[4..];
            if !unc_tail.is_empty() {
                return PathBuf::from(format!(r"\\{unc_tail}"));
            }
            return path.to_path_buf();
        }
        if !rest.is_empty() {
            return PathBuf::from(rest);
        }
    }
    path.to_path_buf()
}

#[derive(Clone, Debug, Default)]
pub struct RuntimePaths {
    pub resource_dir: Option<PathBuf>,
    pub local_data_dir: Option<PathBuf>,
}

impl RuntimePaths {
    pub fn builtin_data_dir(&self) -> Option<PathBuf> {
        self.local_data_dir
            .as_ref()
            .map(|dir| strip_windows_verbatim_prefix(dir).join("room").join("data"))
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct ConnectStatus {
    pub phase: &'static str,
    pub message: String,
    pub attempt: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl ConnectStatus {
    pub fn checking(attempt: u32) -> Self {
        Self {
            phase: "checking",
            message: "Opening your room…".to_owned(),
            attempt,
            action: None,
            detail: None,
        }
    }

    pub fn starting(attempt: u32) -> Self {
        Self {
            phase: "starting",
            message: "Starting your local room…".to_owned(),
            attempt,
            action: None,
            detail: None,
        }
    }

    pub fn restarting(attempt: u32) -> Self {
        Self {
            phase: "starting",
            message: "Restarting your local room…".to_owned(),
            attempt,
            action: None,
            detail: None,
        }
    }

    pub fn verifying(attempt: u32) -> Self {
        Self {
            phase: "verifying",
            message: "Verifying your room…".to_owned(),
            attempt,
            action: None,
            detail: None,
        }
    }

    pub fn signing_in(attempt: u32) -> Self {
        Self {
            phase: "signing_in",
            message: "Signing in…".to_owned(),
            attempt,
            action: None,
            detail: None,
        }
    }

    pub fn connected(attempt: u32) -> Self {
        Self {
            phase: "connected",
            message: "Opening your room…".to_owned(),
            attempt,
            action: None,
            detail: None,
        }
    }

    pub fn error(message: impl Into<String>, attempt: u32) -> Self {
        Self {
            phase: "error",
            message: message.into(),
            attempt,
            action: None,
            detail: None,
        }
    }

    pub fn from_failure(failure: &ConnectFailure, attempt: u32) -> Self {
        Self {
            phase: "error",
            message: failure.message.clone(),
            attempt,
            action: failure.action,
            detail: failure.detail.clone(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConnectFailure {
    pub message: String,
    pub action: Option<&'static str>,
    pub detail: Option<String>,
}

impl ConnectFailure {
    pub fn simple(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            action: None,
            detail: None,
        }
    }
}

pub struct ConnectedRoom {
    pub settings: Settings,
    pub cookie: Option<Cookie<'static>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ConnectError {
    message: String,
    action: Option<&'static str>,
    detail: Option<String>,
    retryable: bool,
}

impl ConnectError {
    fn retryable(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            action: None,
            detail: None,
            retryable: true,
        }
    }

    fn fatal(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            action: None,
            detail: None,
            retryable: false,
        }
    }

    fn fatal_with_action(
        message: impl Into<String>,
        action: Option<&'static str>,
        detail: Option<String>,
    ) -> Self {
        Self {
            message: message.into(),
            action,
            detail,
            retryable: false,
        }
    }

    fn install_node(detail: Option<String>) -> Self {
        Self::fatal_with_action(NODE_REQUIRED, Some("install_node"), detail)
    }

    fn into_failure(self) -> ConnectFailure {
        ConnectFailure {
            message: self.message,
            action: self.action,
            detail: self.detail,
        }
    }
}

struct HealthResponse {
    proof: Option<String>,
    pid: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ProbeError {
    NotRunning,
    Retryable(&'static str),
    Fatal(&'static str),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NodeBinary {
    pub path: PathBuf,
    pub version: (u32, u32, u32),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NodeLookupError {
    Missing,
    TooOld { found: String },
}

struct LaunchSpec<'a> {
    runtime_root: &'a Path,
    server_script: &'a Path,
    data_dir: &'a Path,
    port: u16,
}

pub fn retry_delay(attempt: u32) -> Duration {
    let idx = attempt.saturating_sub(1) as usize;
    let ms = BACKOFF_MS
        .get(idx)
        .copied()
        .unwrap_or(*BACKOFF_MS.last().unwrap_or(&1500));
    Duration::from_millis(ms)
}

pub fn desktop_room_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/?desktop=1")
}

/// Parses `node -v` output (e.g. `v22.13.0`, `v24.11.1`, `v22.14.0-nightly`) into `(major, minor, patch)`.
pub fn parse_node_version(raw: &str) -> Option<(u32, u32, u32)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let without_v = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    let core = without_v.split(['-', '+']).next()?.trim();
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() < 2 || parts.len() > 3 {
        return None;
    }
    let major: u32 = parts[0].parse().ok()?;
    let minor: u32 = parts[1].parse().ok()?;
    let patch: u32 = if parts.len() == 3 {
        parts[2].parse().ok()?
    } else {
        0
    };
    Some((major, minor, patch))
}

pub fn is_supported_node_version(version: (u32, u32, u32)) -> bool {
    version >= MIN_NODE_VERSION
}

fn is_executable_file(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

fn collect_versioned_node_binaries(parent_dir: &Path, relative_tail: &[&str]) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(parent_dir) else {
        return Vec::new();
    };
    let mut found: Vec<((u32, u32, u32), PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        let Some(ver) = parse_node_version(name_str) else {
            continue;
        };
        let mut candidate = entry.path();
        for seg in relative_tail {
            candidate.push(seg);
        }
        if is_executable_file(&candidate) {
            found.push((ver, candidate));
        }
    }
    found.sort_by_key(|a| std::cmp::Reverse(a.0));
    found.into_iter().map(|(_, p)| p).collect()
}

fn node_candidate_paths() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    let mut seen = HashSet::new();
    let mut push_unique = |path: PathBuf| {
        #[cfg(windows)]
        let key = path.to_string_lossy().to_ascii_lowercase();
        #[cfg(not(windows))]
        let key = path.to_string_lossy().into_owned();
        if !key.is_empty() && seen.insert(key) {
            candidates.push(path);
        }
    };

    // 1. Check PATH first so user-selected toolchains take priority.
    #[cfg(windows)]
    let bin_name = "node.exe";
    #[cfg(not(windows))]
    let bin_name = "node";

    if let Some(path_var) = env::var_os("PATH") {
        for dir in env::split_paths(&path_var) {
            if dir.is_absolute() && !dir.to_string_lossy().starts_with(r"\\") {
                push_unique(dir.join(bin_name));
            }
        }
    }

    // 2. Check standard OS and version-manager install locations (GUI apps often miss shell PATH).
    #[cfg(target_os = "windows")]
    {
        push_unique(PathBuf::from(r"C:\Program Files\nodejs\node.exe"));
        for var in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(base) = env::var_os(var) {
                push_unique(PathBuf::from(base).join("nodejs").join("node.exe"));
            }
        }
        if let Some(local_app_data) = env::var_os("LOCALAPPDATA") {
            let local = PathBuf::from(&local_app_data);
            push_unique(local.join("Programs").join("nodejs").join("node.exe"));
            push_unique(local.join("Volta").join("bin").join("node.exe"));
            for p in collect_versioned_node_binaries(
                &local.join("fnm").join("node-versions"),
                &["installation", "node.exe"],
            ) {
                push_unique(p);
            }
        }
        if let Some(nvm_symlink) = env::var_os("NVM_SYMLINK") {
            push_unique(PathBuf::from(nvm_symlink).join("node.exe"));
        }
        if let Some(nvm_home) = env::var_os("NVM_HOME") {
            for p in collect_versioned_node_binaries(Path::new(&nvm_home), &["node.exe"]) {
                push_unique(p);
            }
        }
        if let Some(app_data) = env::var_os("APPDATA") {
            let roaming = PathBuf::from(app_data);
            push_unique(
                roaming
                    .join("fnm")
                    .join("aliases")
                    .join("default")
                    .join("node.exe"),
            );
            for p in collect_versioned_node_binaries(
                &roaming.join("fnm").join("node-versions"),
                &["installation", "node.exe"],
            ) {
                push_unique(p);
            }
            for p in collect_versioned_node_binaries(&roaming.join("nvm"), &["node.exe"]) {
                push_unique(p);
            }
        }
        if let Some(profile) = env::var_os("USERPROFILE") {
            let home = PathBuf::from(profile);
            push_unique(home.join(".volta").join("bin").join("node.exe"));
            push_unique(
                home.join(".fnm")
                    .join("aliases")
                    .join("default")
                    .join("node.exe"),
            );
            for p in collect_versioned_node_binaries(
                &home.join(".fnm").join("node-versions"),
                &["installation", "node.exe"],
            ) {
                push_unique(p);
            }
            push_unique(
                home.join("scoop")
                    .join("apps")
                    .join("nodejs")
                    .join("current")
                    .join("node.exe"),
            );
            push_unique(
                home.join("scoop")
                    .join("apps")
                    .join("nodejs-lts")
                    .join("current")
                    .join("node.exe"),
            );
        }
    }

    #[cfg(target_os = "macos")]
    {
        push_unique(PathBuf::from("/opt/homebrew/bin/node"));
        push_unique(PathBuf::from("/usr/local/bin/node"));
        push_unique(PathBuf::from("/usr/bin/node"));
        if let Some(home_os) = env::var_os("HOME") {
            let home = PathBuf::from(home_os);
            push_unique(home.join(".volta").join("bin").join("node"));
            push_unique(
                home.join(".fnm")
                    .join("aliases")
                    .join("default")
                    .join("bin")
                    .join("node"),
            );
            push_unique(
                home.join("Library")
                    .join("Application Support")
                    .join("fnm")
                    .join("aliases")
                    .join("default")
                    .join("bin")
                    .join("node"),
            );
            for p in collect_versioned_node_binaries(
                &home.join(".nvm").join("versions").join("node"),
                &["bin", "node"],
            ) {
                push_unique(p);
            }
            for p in collect_versioned_node_binaries(
                &home.join(".fnm").join("node-versions"),
                &["installation", "bin", "node"],
            ) {
                push_unique(p);
            }
            for p in collect_versioned_node_binaries(
                &home
                    .join("Library")
                    .join("Application Support")
                    .join("fnm")
                    .join("node-versions"),
                &["installation", "bin", "node"],
            ) {
                push_unique(p);
            }
            push_unique(home.join(".asdf").join("shims").join("node"));
            push_unique(
                home.join(".local")
                    .join("share")
                    .join("mise")
                    .join("shims")
                    .join("node"),
            );
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        push_unique(PathBuf::from("/usr/local/bin/node"));
        push_unique(PathBuf::from("/usr/bin/node"));
        if let Some(home_os) = env::var_os("HOME") {
            let home = PathBuf::from(home_os);
            push_unique(home.join(".volta").join("bin").join("node"));
            push_unique(
                home.join(".fnm")
                    .join("aliases")
                    .join("default")
                    .join("bin")
                    .join("node"),
            );
            push_unique(
                home.join(".local")
                    .join("share")
                    .join("fnm")
                    .join("aliases")
                    .join("default")
                    .join("bin")
                    .join("node"),
            );
            for p in collect_versioned_node_binaries(
                &home.join(".nvm").join("versions").join("node"),
                &["bin", "node"],
            ) {
                push_unique(p);
            }
            for p in collect_versioned_node_binaries(
                &home.join(".fnm").join("node-versions"),
                &["installation", "bin", "node"],
            ) {
                push_unique(p);
            }
            for p in collect_versioned_node_binaries(
                &home
                    .join(".local")
                    .join("share")
                    .join("fnm")
                    .join("node-versions"),
                &["installation", "bin", "node"],
            ) {
                push_unique(p);
            }
            push_unique(home.join(".asdf").join("shims").join("node"));
            push_unique(
                home.join(".local")
                    .join("share")
                    .join("mise")
                    .join("shims")
                    .join("node"),
            );
        }
    }

    candidates
}

fn probe_node_version(binary: &Path) -> Option<(u32, u32, u32)> {
    let mut cmd = Command::new(binary);
    cmd.arg("-v")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    parse_node_version(&text)
}

/// Discovers a Node.js binary `>= 22.13.0` from PATH and standard platform install directories.
pub fn find_node_binary() -> Result<NodeBinary, NodeLookupError> {
    let mut best_old: Option<(u32, u32, u32)> = None;
    for candidate in node_candidate_paths() {
        if !is_executable_file(&candidate) {
            continue;
        }
        let Some(version) = probe_node_version(&candidate) else {
            continue;
        };
        if is_supported_node_version(version) {
            return Ok(NodeBinary {
                path: candidate,
                version,
            });
        }
        if best_old.is_none_or(|prev| version > prev) {
            best_old = Some(version);
        }
    }
    match best_old {
        Some((maj, min, pat)) => Err(NodeLookupError::TooOld {
            found: format!("v{maj}.{min}.{pat}"),
        }),
        None => Err(NodeLookupError::Missing),
    }
}

/// Resolves the bundled Agent Hub runtime root and its `src/server.mjs` entrypoint.
pub fn resolve_bundled_runtime(paths: &RuntimePaths) -> Option<(PathBuf, PathBuf)> {
    let mut candidates = Vec::new();
    if let Some(res) = &paths.resource_dir {
        let res = strip_windows_verbatim_prefix(res);
        candidates.push(res.join("runtime"));
        candidates.push(res);
    }
    if let Ok(exe) = env::current_exe() {
        let exe = strip_windows_verbatim_prefix(&exe);
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("runtime"));
            candidates.push(exe_dir.join("resources").join("runtime"));
            if let Some(contents_dir) = exe_dir.parent() {
                candidates.push(contents_dir.join("Resources").join("runtime"));
            }
        }
    }
    // Dev fallback when running from the source checkout (`cargo run` / `cargo test`).
    #[cfg(any(debug_assertions, test))]
    {
        let manifest_dir = strip_windows_verbatim_prefix(Path::new(env!("CARGO_MANIFEST_DIR")));
        candidates.push(manifest_dir.join("runtime"));
        if let Some(repo_root) = manifest_dir.parent() {
            candidates.push(repo_root.to_path_buf());
        }
    }

    for root in candidates {
        let root = strip_windows_verbatim_prefix(&root);
        let server = strip_windows_verbatim_prefix(&root.join("src").join("server.mjs"));
        if server.is_file() {
            return Some((root, server));
        }
    }
    None
}

/// Connects to the local Agent Hub room (auto-starting it seamlessly when stopped),
/// retrying transient errors with exponential backoff (`200ms -> 400ms -> 800ms -> 1500ms`).
pub fn connect_with_retry<F>(
    config_dir: &Path,
    sandbox: bool,
    runtime_paths: &RuntimePaths,
    on_status: F,
) -> Result<ConnectedRoom, ConnectFailure>
where
    F: FnMut(ConnectStatus),
{
    connect_with_retry_budget(
        config_dir,
        sandbox,
        runtime_paths,
        MAX_CONNECT_BUDGET,
        on_status,
    )
}

/// Safely stops a cryptographically verified local Agent Hub process owned by the
/// configured or built-in room, then restarts and reconnects to it.
pub fn restart_and_connect<F>(
    config_dir: &Path,
    sandbox: bool,
    runtime_paths: &RuntimePaths,
    mut on_status: F,
) -> Result<ConnectedRoom, ConnectFailure>
where
    F: FnMut(ConnectStatus),
{
    on_status(ConnectStatus::restarting(1));
    if let Ok(settings) = Settings::load(config_dir, sandbox) {
        stop_verified_local_hub(&settings, runtime_paths);
    }
    connect_with_retry_budget(
        config_dir,
        sandbox,
        runtime_paths,
        MAX_CONNECT_BUDGET,
        on_status,
    )
}

fn connect_with_retry_budget<F>(
    config_dir: &Path,
    sandbox: bool,
    runtime_paths: &RuntimePaths,
    budget: Duration,
    mut on_status: F,
) -> Result<ConnectedRoom, ConnectFailure>
where
    F: FnMut(ConnectStatus),
{
    let started = Instant::now();
    let mut attempt: u32 = 1;
    loop {
        let settings = match Settings::load(config_dir, sandbox) {
            Ok(s) => s,
            Err(message) => {
                // Retry once briefly in case connection.json is mid-write, then surface cleanly.
                let delay = retry_delay(attempt);
                if attempt == 1 && started.elapsed() + delay <= budget {
                    std::thread::sleep(delay);
                    attempt += 1;
                    continue;
                }
                let failure = ConnectFailure::simple(message);
                on_status(ConnectStatus::from_failure(&failure, attempt));
                return Err(failure);
            }
        };

        match connect_once(&settings, runtime_paths, attempt, &mut on_status) {
            Ok(room) => {
                on_status(ConnectStatus::connected(attempt));
                return Ok(room);
            }
            Err(err) => {
                let delay = retry_delay(attempt);
                if !err.retryable || started.elapsed() + delay > budget {
                    let failure = err.into_failure();
                    on_status(ConnectStatus::from_failure(&failure, attempt));
                    return Err(failure);
                }
                std::thread::sleep(delay);
                attempt += 1;
            }
        }
    }
}

fn connect_once<F>(
    settings: &Settings,
    runtime_paths: &RuntimePaths,
    attempt: u32,
    on_status: &mut F,
) -> Result<ConnectedRoom, ConnectError>
where
    F: FnMut(ConnectStatus),
{
    on_status(ConnectStatus::checking(attempt));

    // Mode 1: Configured local repository/folder (`settings.directory = Some(root)`).
    if let Some(raw_root) = &settings.directory {
        let root = strip_windows_verbatim_prefix(raw_root);
        let data_dir = root.join("data");
        let server_script = root.join("src").join("server.mjs");
        let nonce = generate_nonce_hex().map_err(ConnectError::fatal)?;
        let health = match probe_health(settings.port, Some(&nonce)) {
            Ok(h) => h,
            Err(ProbeError::NotRunning) => {
                if !server_script.is_file() {
                    return Err(ConnectError::fatal_with_action(
                        DIR_SERVER_MISSING,
                        Some("use_builtin"),
                        Some(format!("Missing {}", server_script.display())),
                    ));
                }
                on_status(ConnectStatus::starting(attempt));
                launch_and_wait_for_health(
                    &LaunchSpec {
                        runtime_root: &root,
                        server_script: &server_script,
                        data_dir: &data_dir,
                        port: settings.port,
                    },
                    &nonce,
                )?
            }
            Err(other) => return Err(probe_to_connect_error(other)),
        };

        on_status(ConnectStatus::verifying(attempt));
        let token = read_room_token(&data_dir)?;

        let verified_socket: Option<TcpStream> = match health.proof.as_deref() {
            Some(proof) => {
                // v3.0.0+ cryptographic HMAC-SHA256 proof (~5ms, zero PowerShell).
                // Never fall back to legacy PID scripts if a server returned an invalid proof.
                if !verify_health_proof(&token, &nonce, proof) {
                    return Err(ConnectError::fatal(UNEXPECTED));
                }
                None
            }
            None => {
                // Backwards compatibility for <3.0.0 servers without `/health?nonce=` proof.
                #[cfg(windows)]
                {
                    let socket = dial_loopback(settings.port, LOGIN_TIMEOUT, LOGIN_TIMEOUT)
                        .map_err(|_| ConnectError::retryable(OFFLINE))?;
                    let client_port = socket
                        .local_addr()
                        .map_err(|_| ConnectError::retryable(UNEXPECTED))?
                        .port();
                    verify_windows_owner(&root, settings.port, client_port)
                        .map_err(ConnectError::retryable)?;
                    Some(socket)
                }
                #[cfg(not(windows))]
                {
                    None
                }
            }
        };

        on_status(ConnectStatus::signing_in(attempt));
        let socket = match verified_socket {
            Some(s) => s,
            None => dial_loopback(settings.port, LOGIN_TIMEOUT, LOGIN_TIMEOUT)
                .map_err(|_| ConnectError::retryable(OFFLINE))?,
        };
        let cookie = login_with_token(socket, settings.port, &token)?;
        return Ok(ConnectedRoom {
            settings: settings.clone(),
            cookie: Some(cookie),
        });
    }

    // Mode 2: Built-in default local room (`settings.directory = None`).
    // First probe the configured port: if an external hub is already running, connect straight to it;
    // if our own built-in room is already running, verify its HMAC proof and sign in automatically!
    let nonce = generate_nonce_hex().map_err(ConnectError::fatal)?;
    let builtin_data_dir = runtime_paths.builtin_data_dir();

    match probe_health(settings.port, Some(&nonce)) {
        Ok(health) => {
            if let (Some(data_dir), Some(proof)) =
                (builtin_data_dir.as_deref(), health.proof.as_deref())
            {
                if let Some(token) = try_read_room_token(data_dir) {
                    if verify_health_proof(&token, &nonce, proof) {
                        on_status(ConnectStatus::verifying(attempt));
                        on_status(ConnectStatus::signing_in(attempt));
                        let socket = dial_loopback(settings.port, LOGIN_TIMEOUT, LOGIN_TIMEOUT)
                            .map_err(|_| ConnectError::retryable(OFFLINE))?;
                        let cookie = login_with_token(socket, settings.port, &token)?;
                        return Ok(ConnectedRoom {
                            settings: settings.clone(),
                            cookie: Some(cookie),
                        });
                    }
                    // Our built-in room has a token, yet another authenticated Hub is already
                    // occupying this port with a different room token. Fail cleanly with settings
                    // guidance instead of silently dropping into an unauthenticated 401 trap.
                    return Err(ConnectError::fatal_with_action(
                        "Another Agent Hub is already running on this port.",
                        Some("open_settings"),
                        Some(format!(
                            "Port {} is serving a different Agent Hub room. Switch ports in Room Settings, or point Room Settings to that Hub's data folder to sign in automatically.",
                            settings.port
                        )),
                    ));
                }
            }
            // An external Agent Hub server is already listening on this port.
            Ok(ConnectedRoom {
                settings: settings.clone(),
                cookie: None,
            })
        }
        Err(ProbeError::NotRunning) => {
            let Some(data_dir) = builtin_data_dir else {
                return Err(ConnectError::retryable(OFFLINE));
            };
            let Some((runtime_root, server_script)) = resolve_bundled_runtime(runtime_paths) else {
                return Err(ConnectError::fatal_with_action(
                    RUNTIME_MISSING,
                    Some("open_settings"),
                    None,
                ));
            };

            on_status(ConnectStatus::starting(attempt));
            let health = launch_and_wait_for_health(
                &LaunchSpec {
                    runtime_root: &runtime_root,
                    server_script: &server_script,
                    data_dir: &data_dir,
                    port: settings.port,
                },
                &nonce,
            )?;

            on_status(ConnectStatus::verifying(attempt));
            let token = read_room_token(&data_dir)?;
            let Some(proof) = health.proof.as_deref() else {
                return Err(ConnectError::fatal(UNEXPECTED));
            };
            if !verify_health_proof(&token, &nonce, proof) {
                return Err(ConnectError::fatal(UNEXPECTED));
            }

            on_status(ConnectStatus::signing_in(attempt));
            let socket = dial_loopback(settings.port, LOGIN_TIMEOUT, LOGIN_TIMEOUT)
                .map_err(|_| ConnectError::retryable(OFFLINE))?;
            let cookie = login_with_token(socket, settings.port, &token)?;
            Ok(ConnectedRoom {
                settings: settings.clone(),
                cookie: Some(cookie),
            })
        }
        Err(other) => Err(probe_to_connect_error(other)),
    }
}

fn try_read_room_token(data_dir: &Path) -> Option<String> {
    let raw = fs::read_to_string(data_dir.join("secret.token")).ok()?;
    let trimmed = raw.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

fn read_room_token(data_dir: &Path) -> Result<String, ConnectError> {
    if let Some(token) = try_read_room_token(data_dir) {
        return Ok(token);
    }
    std::thread::sleep(Duration::from_millis(50));
    try_read_room_token(data_dir)
        .ok_or_else(|| ConnectError::fatal("Could not read the room's local sign-in file."))
}

fn read_last_log_line(log_path: &Path) -> Option<String> {
    let raw = fs::read_to_string(log_path).ok()?;
    raw.lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| {
            let capped: String = line.chars().take(180).collect();
            capped
        })
}

fn launch_and_wait_for_health(
    spec: &LaunchSpec<'_>,
    nonce: &str,
) -> Result<HealthResponse, ConnectError> {
    let lock = LAUNCH_LOCK.get_or_init(|| Mutex::new(()));
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());

    // Re-probe under the launch lock so concurrent connect triggers never double-spawn.
    if let Ok(health) =
        probe_health_with_timeout(spec.port, Some(nonce), STARTUP_POLL_CONNECT_TIMEOUT)
    {
        return Ok(health);
    }

    let node = match find_node_binary() {
        Ok(bin) => bin,
        Err(NodeLookupError::Missing) => return Err(ConnectError::install_node(None)),
        Err(NodeLookupError::TooOld { found }) => {
            return Err(ConnectError::install_node(Some(format!(
                "Found Node.js {found}. Upgrade to Node.js 22.13 or newer."
            ))));
        }
    };

    let node_path = strip_windows_verbatim_prefix(&node.path);
    let runtime_root = strip_windows_verbatim_prefix(spec.runtime_root);
    let server_script = strip_windows_verbatim_prefix(spec.server_script);
    let data_dir = strip_windows_verbatim_prefix(spec.data_dir);

    fs::create_dir_all(&data_dir).map_err(|_| {
        ConnectError::fatal(
            "Could not create the local room data directory. Check folder permissions and try again.",
        )
    })?;

    let log_path = data_dir.join("hub.log");
    const MAX_HUB_LOG_BYTES: u64 = 5 * 1024 * 1024;
    if let Ok(meta) = fs::metadata(&log_path) {
        if meta.len() > MAX_HUB_LOG_BYTES {
            let rotated = data_dir.join("hub.log.1");
            let _ = fs::remove_file(&rotated);
            let _ = fs::rename(&log_path, &rotated);
        }
    }
    let (stdout_cfg, stderr_cfg) = match OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
    {
        Ok(file) => match file.try_clone() {
            Ok(clone) => (Stdio::from(file), Stdio::from(clone)),
            Err(_) => (Stdio::from(file), Stdio::null()),
        },
        Err(_) => (Stdio::null(), Stdio::null()),
    };

    let mut cmd = Command::new(&node_path);
    cmd.arg("--no-warnings")
        .arg(&server_script)
        .current_dir(&runtime_root)
        .env("AGENT_HUB_DATA_DIR", &data_dir)
        .env("AGENT_HUB_HOST", "127.0.0.1")
        .env("AGENT_HUB_PORT", spec.port.to_string())
        .env_remove("AGENT_HUB_TOKEN")
        .env_remove("AGENT_HUB_CONFIG")
        .env_remove("AGENT_HUB_URL")
        .env_remove("NODE_OPTIONS")
        .stdin(Stdio::null())
        .stdout(stdout_cfg)
        .stderr(stderr_cfg);

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        extern "C" {
            fn setsid() -> i32;
        }
        // Safety: `setsid` is async-signal-safe (POSIX) and detaches the child into its own
        // session so the local hub survives closing or restarting the Desktop window.
        unsafe {
            cmd.pre_exec(|| {
                let _ = setsid();
                Ok(())
            });
        }
    }

    let mut child = cmd.spawn().map_err(|err| {
        ConnectError::fatal_with_action(
            START_FAILED,
            None,
            Some(format!("Could not launch Node.js: {err}")),
        )
    })?;

    let deadline = Instant::now() + STARTUP_WAIT_BUDGET;
    std::thread::sleep(STARTUP_POLL_INTERVAL);
    loop {
        let tick_start = Instant::now();
        match probe_health_with_timeout(spec.port, Some(nonce), STARTUP_POLL_CONNECT_TIMEOUT) {
            Ok(health) => return Ok(health),
            Err(ProbeError::Fatal(msg)) => return Err(ConnectError::fatal(msg)),
            Err(ProbeError::NotRunning | ProbeError::Retryable(_)) => {}
        }

        if let Ok(Some(exit_status)) = child.try_wait() {
            if let Ok(health) =
                probe_health_with_timeout(spec.port, Some(nonce), STARTUP_POLL_CONNECT_TIMEOUT)
            {
                return Ok(health);
            }
            let detail = match read_last_log_line(&log_path) {
                Some(line) => format!("Hub exited ({exit_status}): {line}"),
                None => format!("Hub process exited early ({exit_status})."),
            };
            return Err(ConnectError::fatal_with_action(
                START_FAILED,
                None,
                Some(detail),
            ));
        }

        if Instant::now() >= deadline {
            return Err(ConnectError {
                message: START_FAILED.to_owned(),
                action: None,
                detail: read_last_log_line(&log_path),
                retryable: true,
            });
        }

        if let Some(remaining) = STARTUP_POLL_INTERVAL.checked_sub(tick_start.elapsed()) {
            std::thread::sleep(remaining);
        }
    }
}

fn stop_verified_local_hub(settings: &Settings, runtime_paths: &RuntimePaths) {
    let data_dir = match &settings.directory {
        Some(dir) => strip_windows_verbatim_prefix(dir).join("data"),
        None => match runtime_paths.builtin_data_dir() {
            Some(dir) => dir,
            None => return,
        },
    };
    let Some(token) = try_read_room_token(&data_dir) else {
        return;
    };
    let Ok(pid_raw) = fs::read_to_string(data_dir.join("hub.pid")) else {
        return;
    };
    let Ok(recorded_pid) = pid_raw.trim().parse::<u32>() else {
        return;
    };
    if recorded_pid == 0 || recorded_pid == std::process::id() {
        return;
    }
    let Ok(nonce) = generate_nonce_hex() else {
        return;
    };
    let Ok(health) = probe_health(settings.port, Some(&nonce)) else {
        return;
    };
    let Some(proof) = health.proof.as_deref() else {
        return;
    };
    if health.pid != Some(recorded_pid) || !verify_health_proof(&token, &nonce, proof) {
        return;
    }

    terminate_process(recorded_pid);

    let deadline = Instant::now() + STOP_WAIT_BUDGET;
    while Instant::now() < deadline {
        if matches!(
            probe_health_with_timeout(settings.port, None, Duration::from_millis(200)),
            Err(ProbeError::NotRunning)
        ) {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn terminate_process(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let taskkill = env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
            .join("System32/taskkill.exe");
        let _ = Command::new(taskkill)
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }

    #[cfg(unix)]
    {
        let _ = Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

fn probe_to_connect_error(err: ProbeError) -> ConnectError {
    match err {
        ProbeError::NotRunning => ConnectError::retryable(OFFLINE),
        ProbeError::Retryable(msg) => ConnectError::retryable(msg),
        ProbeError::Fatal(msg) => ConnectError::fatal(msg),
    }
}

fn classify_connect_error(kind: std::io::ErrorKind) -> ProbeError {
    match kind {
        // On Windows loopback (127.0.0.1), TcpStream::connect_timeout hits TimedOut
        // before TCP finishes SYN retries (~2.1s) and surfaces ConnectionRefused.
        // Treating both as NotRunning ensures auto-start triggers immediately on Attempt 1.
        std::io::ErrorKind::ConnectionRefused | std::io::ErrorKind::TimedOut => {
            ProbeError::NotRunning
        }
        _ => ProbeError::Retryable(OFFLINE),
    }
}

fn dial_loopback(
    port: u16,
    connect_timeout: Duration,
    io_timeout: Duration,
) -> std::io::Result<TcpStream> {
    let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, port);
    let socket = TcpStream::connect_timeout(&address.into(), connect_timeout)?;
    socket.set_read_timeout(Some(io_timeout))?;
    socket.set_write_timeout(Some(io_timeout))?;
    Ok(socket)
}

fn probe_health(port: u16, nonce: Option<&str>) -> Result<HealthResponse, ProbeError> {
    probe_health_with_timeout(port, nonce, PROBE_CONNECT_TIMEOUT)
}

fn probe_health_with_timeout(
    port: u16,
    nonce: Option<&str>,
    connect_timeout: Duration,
) -> Result<HealthResponse, ProbeError> {
    let mut socket = match dial_loopback(port, connect_timeout, PROBE_IO_TIMEOUT) {
        Ok(s) => s,
        Err(e) => return Err(classify_connect_error(e.kind())),
    };
    let path = match nonce {
        Some(n) => format!("/health?nonce={n}"),
        None => "/health".to_owned(),
    };
    let request = format!(
        "GET {path} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    socket
        .write_all(request.as_bytes())
        .map_err(|_| ProbeError::Retryable(OFFLINE))?;

    let (status_code, raw) =
        read_http_response(socket).map_err(|_| ProbeError::Retryable(OFFLINE))?;
    if status_code == 502 || status_code == 503 || status_code == 504 {
        return Err(ProbeError::Retryable(OFFLINE));
    }
    if status_code != 200 {
        return Err(ProbeError::Fatal(UNEXPECTED));
    }
    let (_, body) = raw
        .split_once("\r\n\r\n")
        .ok_or(ProbeError::Retryable(UNEXPECTED))?;
    let health: serde_json::Value =
        serde_json::from_str(body).map_err(|_| ProbeError::Retryable(UNEXPECTED))?;
    if health["service"] != "agent-hub" || health["ok"] != true {
        return Err(ProbeError::Fatal(UNEXPECTED));
    }
    let proof = health
        .get("proof")
        .and_then(|v| v.as_str())
        .map(str::to_owned);
    let pid = health
        .get("pid")
        .and_then(|v| v.as_u64())
        .and_then(|n| u32::try_from(n).ok());
    Ok(HealthResponse { proof, pid })
}

fn login_with_token(
    mut socket: TcpStream,
    port: u16,
    token: &str,
) -> Result<Cookie<'static>, ConnectError> {
    let body = serde_json::json!({ "token": token }).to_string();
    let request = format!(
        "POST /api/auth/login HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    socket
        .write_all(request.as_bytes())
        .map_err(|_| ConnectError::retryable(OFFLINE))?;

    let (status_code, raw) =
        read_http_response(socket).map_err(|_| ConnectError::retryable(OFFLINE))?;
    if status_code == 502 || status_code == 503 || status_code == 504 {
        return Err(ConnectError::retryable(OFFLINE));
    }
    if status_code != 200 {
        return Err(ConnectError::fatal(LOGIN_REJECTED));
    }
    session_cookie(&raw).map_err(ConnectError::fatal)
}

fn read_http_response(socket: TcpStream) -> std::io::Result<(u16, String)> {
    let mut reader = BufReader::new(socket).take(32 * 1024);
    let mut status_line = String::new();
    reader.read_line(&mut status_line)?;
    let status_code = status_line
        .split_ascii_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::InvalidData, "invalid HTTP status")
        })?;
    let mut rest = String::new();
    reader.read_to_string(&mut rest)?;
    Ok((status_code, rest))
}

fn session_cookie(response: &str) -> Result<Cookie<'static>, &'static str> {
    let (headers, _) = response.split_once("\r\n\r\n").ok_or(UNEXPECTED)?;
    let (name, value) = headers
        .lines()
        .filter_map(|line| line.split_once(':'))
        .find(|(key, _)| key.eq_ignore_ascii_case("set-cookie"))
        .and_then(|(_, v)| v.trim().split(';').next()?.split_once('='))
        .ok_or(UNEXPECTED)?;
    let hex = |s: &str| s.bytes().all(|c| c.is_ascii_hexdigit());
    if !(name == "ahub_session"
        || name
            .strip_prefix("ahub_session_")
            .is_some_and(|s| s.len() == 20 && hex(s)))
        || value.len() != 64
        || !hex(value)
    {
        return Err(UNEXPECTED);
    }
    Ok(Cookie::build((name.to_owned(), value.to_owned()))
        .domain("127.0.0.1")
        .path("/")
        .http_only(true)
        .same_site(tauri::webview::cookie::SameSite::Strict)
        .build())
}

// ---------------------------------------------------------------------------
// Zero-dependency FIPS 180-4 SHA-256 + RFC 2104 HMAC-SHA256 + OS CSPRNG nonce
// ---------------------------------------------------------------------------

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const SHA256_H0: [u32; 8] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

/// FIPS 180-4 SHA-256 digest.
pub fn sha256(data: &[u8]) -> [u8; 32] {
    let mut state = SHA256_H0;
    let bit_len = (data.len() as u64).wrapping_mul(8);

    let (full_chunks, rem) = data.as_chunks::<64>();
    for chunk in full_chunks {
        sha256_compress(&mut state, chunk);
    }

    let mut tail = [0u8; 128];
    tail[..rem.len()].copy_from_slice(rem);
    tail[rem.len()] = 0x80;
    let pad_blocks = if rem.len() < 56 { 1 } else { 2 };
    let len_offset = pad_blocks * 64 - 8;
    tail[len_offset..len_offset + 8].copy_from_slice(&bit_len.to_be_bytes());
    let (tail_blocks, _) = tail[..pad_blocks * 64].as_chunks::<64>();
    for block in tail_blocks {
        sha256_compress(&mut state, block);
    }

    let mut digest = [0u8; 32];
    for (i, word) in state.iter().enumerate() {
        digest[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    digest
}

fn sha256_compress(state: &mut [u32; 8], block: &[u8; 64]) {
    let mut w = [0u32; 64];
    let (words, _) = block.as_chunks::<4>();
    for (i, &chunk) in words.iter().enumerate() {
        w[i] = u32::from_be_bytes(chunk);
    }
    for i in 16..64 {
        let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
        let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16]
            .wrapping_add(s0)
            .wrapping_add(w[i - 7])
            .wrapping_add(s1);
    }

    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
    for i in 0..64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let temp1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(SHA256_K[i])
            .wrapping_add(w[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let temp2 = s0.wrapping_add(maj);

        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(temp1);
        d = c;
        c = b;
        b = a;
        a = temp1.wrapping_add(temp2);
    }

    state[0] = state[0].wrapping_add(a);
    state[1] = state[1].wrapping_add(b);
    state[2] = state[2].wrapping_add(c);
    state[3] = state[3].wrapping_add(d);
    state[4] = state[4].wrapping_add(e);
    state[5] = state[5].wrapping_add(f);
    state[6] = state[6].wrapping_add(g);
    state[7] = state[7].wrapping_add(h);
}

/// RFC 2104 HMAC-SHA256 returning raw 32-byte MAC.
pub fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut key_block = [0u8; 64];
    if key.len() > 64 {
        let hashed = sha256(key);
        key_block[..32].copy_from_slice(&hashed);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }

    let mut inner = Vec::with_capacity(64 + msg.len());
    for byte in key_block {
        inner.push(byte ^ 0x36);
    }
    inner.extend_from_slice(msg);
    let inner_hash = sha256(&inner);

    let mut outer = [0u8; 96];
    for (i, byte) in key_block.iter().enumerate() {
        outer[i] = byte ^ 0x5c;
    }
    outer[64..].copy_from_slice(&inner_hash);
    sha256(&outer)
}

/// RFC 2104 HMAC-SHA256 encoded as 64 lowercase hexadecimal characters.
pub fn hmac_sha256_hex(key: &[u8], msg: &[u8]) -> String {
    hex_encode(&hmac_sha256(key, msg))
}

pub fn verify_health_proof(secret_token: &str, nonce: &str, proof: &str) -> bool {
    let trimmed = proof.trim();
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    let expected = hmac_sha256_hex(secret_token.trim().as_bytes(), nonce.as_bytes());
    let normalized = trimmed.to_ascii_lowercase();
    constant_time_eq(normalized.as_bytes(), expected.as_bytes())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn generate_nonce_hex() -> Result<String, &'static str> {
    let mut buf = [0u8; 16];
    fill_os_random(&mut buf)?;
    Ok(hex_encode(&buf))
}

#[cfg(windows)]
fn fill_os_random(buf: &mut [u8]) -> Result<(), &'static str> {
    const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
    #[link(name = "bcrypt")]
    extern "system" {
        fn BCryptGenRandom(
            algorithm: *mut core::ffi::c_void,
            buffer: *mut u8,
            buffer_len: u32,
            flags: u32,
        ) -> i32;
    }
    let status = unsafe {
        BCryptGenRandom(
            std::ptr::null_mut(),
            buf.as_mut_ptr(),
            buf.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status >= 0 {
        Ok(())
    } else {
        Err("Could not generate a secure room verification challenge.")
    }
}

#[cfg(unix)]
fn fill_os_random(buf: &mut [u8]) -> Result<(), &'static str> {
    let mut file = fs::File::open("/dev/urandom")
        .map_err(|_| "Could not generate a secure room verification challenge.")?;
    file.read_exact(buf)
        .map_err(|_| "Could not generate a secure room verification challenge.")
}

#[cfg(windows)]
fn verify_windows_owner(root: &Path, port: u16, client_port: u16) -> Result<(), &'static str> {
    if room_script(include_str!("verify-owner.ps1"), root, port, client_port) == Some(0) {
        Ok(())
    } else {
        Err(UNEXPECTED)
    }
}

#[cfg(windows)]
fn room_script(script: &str, root: &Path, port: u16, client_port: u16) -> Option<i32> {
    use std::os::windows::process::CommandExt;
    let shell = PathBuf::from(env::var_os("SystemRoot")?)
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    Command::new(shell)
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            script,
        ])
        .env("AH_DESKTOP_ROOM", root)
        .env("AH_DESKTOP_PORT", port.to_string())
        .env("AH_DESKTOP_CLIENT", client_port.to_string())
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .ok()?
        .code()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    #[test]
    fn sha256_matches_nist_fips_180_4_vectors() {
        assert_eq!(
            hex_encode(&sha256(b"")),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            hex_encode(&sha256(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            hex_encode(&sha256(
                b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
            )),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn hmac_sha256_matches_rfc_4231_test_vectors() {
        // Test Case 1
        let key1 = [0x0bu8; 20];
        assert_eq!(
            hmac_sha256_hex(&key1, b"Hi There"),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );

        // Test Case 2
        assert_eq!(
            hmac_sha256_hex(b"Jefe", b"what do ya want for nothing?"),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );

        // Test Case 3
        let key3 = [0xaau8; 20];
        let data3 = [0xddu8; 50];
        assert_eq!(
            hmac_sha256_hex(&key3, &data3),
            "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe"
        );

        // Test Case 4
        let key4: Vec<u8> = (0x01u8..=0x19u8).collect();
        let data4 = [0xcdu8; 50];
        assert_eq!(
            hmac_sha256_hex(&key4, &data4),
            "82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b"
        );

        // Test Case 6 (key longer than 64-byte block size)
        let key6 = [0xaau8; 131];
        assert_eq!(
            hmac_sha256_hex(
                &key6,
                b"Test Using Larger Than Block-Size Key - Hash Key First"
            ),
            "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
        );

        // Test Case 7 (key > 64 bytes and message > 64 bytes)
        let key7 = [0xaau8; 131];
        assert_eq!(
            hmac_sha256_hex(
                &key7,
                b"This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm."
            ),
            "9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2"
        );
    }

    #[test]
    fn generates_distinct_32_char_hex_nonces() {
        let a = generate_nonce_hex().unwrap();
        let b = generate_nonce_hex().unwrap();
        assert_eq!(a.len(), 32);
        assert_eq!(b.len(), 32);
        assert!(a.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f')));
        assert_ne!(a, b);
    }

    #[test]
    fn verifies_valid_and_rejects_forged_health_proofs() {
        let token = "ahub_test_secret_token_0123456789abcdef\n";
        let nonce = "0123456789abcdef0123456789abcdef";
        let valid = hmac_sha256_hex(token.trim().as_bytes(), nonce.as_bytes());
        assert!(verify_health_proof(token, nonce, &valid));
        assert!(verify_health_proof(token, nonce, &valid.to_ascii_uppercase()));
        assert!(!verify_health_proof(
            token,
            "fedcba9876543210fedcba9876543210",
            &valid
        ));
        assert!(!verify_health_proof("wrong_token", nonce, &valid));
        assert!(!verify_health_proof(token, nonce, "not-hex"));
        assert!(!verify_health_proof(token, nonce, ""));
    }

    #[test]
    fn accepts_both_room_cookie_formats_but_rejects_unrelated_credentials() {
        let value = "a".repeat(64);
        for name in ["ahub_session", "ahub_session_0123456789abcdef0123"] {
            let response = format!("Set-Cookie: {name}={value}; HttpOnly; Path=/\r\n\r\n");
            let cookie = session_cookie(&response).unwrap();
            assert_eq!(cookie.name(), name);
            assert_eq!(cookie.http_only(), Some(true));
            assert_eq!(cookie.domain(), Some("127.0.0.1"));
        }
        assert!(session_cookie(&format!("Set-Cookie: other={value}\r\n\r\n")).is_err());
        assert!(session_cookie("Set-Cookie: ahub_session=invalid\r\n\r\n").is_err());
        assert!(session_cookie(&format!(
            "Header: value\r\n\r\nSet-Cookie: ahub_session={value}"
        ))
        .is_err());
    }

    #[test]
    fn backoff_schedule_matches_expected_curve() {
        assert_eq!(retry_delay(1), Duration::from_millis(200));
        assert_eq!(retry_delay(2), Duration::from_millis(400));
        assert_eq!(retry_delay(3), Duration::from_millis(800));
        assert_eq!(retry_delay(4), Duration::from_millis(1500));
        assert_eq!(retry_delay(7), Duration::from_millis(1500));
    }

    #[test]
    fn treats_loopback_timed_out_and_connection_refused_as_not_running() {
        assert_eq!(
            classify_connect_error(std::io::ErrorKind::ConnectionRefused),
            ProbeError::NotRunning
        );
        assert_eq!(
            classify_connect_error(std::io::ErrorKind::TimedOut),
            ProbeError::NotRunning
        );
        assert_eq!(
            classify_connect_error(std::io::ErrorKind::PermissionDenied),
            ProbeError::Retryable(OFFLINE)
        );

        // Live loopback check against an unused ephemeral port must report NotRunning
        // cleanly within the 750ms probe window (not Retryable(OFFLINE) on Windows!).
        let dead = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = dead.local_addr().unwrap().port();
        drop(dead);

        let started = Instant::now();
        let res = probe_health(port, None);
        assert!(matches!(res, Err(ProbeError::NotRunning)));
        assert!(
            started.elapsed() < Duration::from_millis(1800),
            "probe_health on unused loopback port should finish crisply, took {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn strips_windows_verbatim_and_unc_prefixes_cleanly() {
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(
                r"\\?\C:\Users\dev\AppData\Local\Agent Hub\runtime\src\server.mjs"
            )),
            PathBuf::from(r"C:\Users\dev\AppData\Local\Agent Hub\runtime\src\server.mjs")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\UNC\server\share\dir")),
            PathBuf::from(r"\\server\share\dir")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\unc\fileserver\rooms\hub")),
            PathBuf::from(r"\\fileserver\rooms\hub")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(
                r"C:\Users\dev\AppData\Local\Agent Hub\runtime\src\server.mjs"
            )),
            PathBuf::from(r"C:\Users\dev\AppData\Local\Agent Hub\runtime\src\server.mjs")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\server\share\dir")),
            PathBuf::from(r"\\server\share\dir")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new("/Users/dev/agent-hub/src/server.mjs")),
            PathBuf::from("/Users/dev/agent-hub/src/server.mjs")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\")),
            PathBuf::from(r"\\?\")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\UNC\")),
            PathBuf::from(r"\\?\UNC\")
        );
    }

    #[test]
    fn runtime_paths_strip_windows_verbatim_prefixes_when_resolving() {
        let paths = RuntimePaths {
            resource_dir: Some(PathBuf::from(r"\\?\C:\Users\dev\AppData\Local\Agent Hub")),
            local_data_dir: Some(PathBuf::from(r"\\?\C:\Users\dev\AppData\Local\Agent Hub")),
        };
        let builtin = paths.builtin_data_dir().unwrap();
        assert!(
            !builtin.to_string_lossy().starts_with(r"\\?\"),
            "builtin_data_dir must not retain verbatim prefix: {}",
            builtin.display()
        );
        assert_eq!(
            builtin,
            PathBuf::from(r"C:\Users\dev\AppData\Local\Agent Hub")
                .join("room")
                .join("data")
        );

        #[cfg(windows)]
        {
            let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .expect("desktop crate lives under repo root")
                .to_path_buf();
            let verbatim_root = PathBuf::from(format!(
                r"\\?\{}",
                strip_windows_verbatim_prefix(&repo_root).display()
            ));
            let (resolved_root, resolved_server) = resolve_bundled_runtime(&RuntimePaths {
                resource_dir: Some(verbatim_root),
                local_data_dir: None,
            })
            .expect("resolve_bundled_runtime should resolve verbatim resource_dir");
            assert!(
                !resolved_root.to_string_lossy().starts_with(r"\\?\"),
                "resolved runtime root must not start with verbatim prefix: {}",
                resolved_root.display()
            );
            assert!(
                !resolved_server.to_string_lossy().starts_with(r"\\?\"),
                "resolved server script must not start with verbatim prefix: {}",
                resolved_server.display()
            );
            assert!(resolved_server.is_file());
        }
    }

    #[test]
    fn parses_and_validates_node_versions_accurately() {
        assert_eq!(parse_node_version("v22.13.0\n"), Some((22, 13, 0)));
        assert_eq!(parse_node_version("v24.0.0\r\n"), Some((24, 0, 0)));
        assert_eq!(parse_node_version("22.14.1-nightly"), Some((22, 14, 1)));
        assert_eq!(parse_node_version("v20.18.0"), Some((20, 18, 0)));
        assert_eq!(parse_node_version("v22.12.9"), Some((22, 12, 9)));
        assert_eq!(parse_node_version(""), None);
        assert_eq!(parse_node_version("not-a-version"), None);

        assert!(is_supported_node_version(
            parse_node_version("v22.13.0").unwrap()
        ));
        assert!(is_supported_node_version(
            parse_node_version("v24.0.0").unwrap()
        ));
        assert!(!is_supported_node_version(
            parse_node_version("v20.18.0").unwrap()
        ));
        assert!(!is_supported_node_version(
            parse_node_version("v22.12.9").unwrap()
        ));
    }

    fn read_mock_request(stream: &mut TcpStream) -> String {
        let mut buf = [0u8; 4096];
        let mut req = Vec::new();
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        loop {
            match stream.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    req.extend_from_slice(&buf[..n]);
                    if let Some(pos) = req.windows(4).position(|w| w == b"\r\n\r\n") {
                        let header_str = String::from_utf8_lossy(&req[..pos]);
                        let content_len = header_str
                            .lines()
                            .filter_map(|l| l.split_once(':'))
                            .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
                            .and_then(|(_, v)| v.trim().parse::<usize>().ok())
                            .unwrap_or(0);
                        if req.len() >= pos + 4 + content_len {
                            break;
                        }
                    }
                }
                Err(_) => break,
            }
        }
        String::from_utf8_lossy(&req).into_owned()
    }

    #[test]
    fn connects_via_5ms_hmac_proof_and_retries_transient_503() {
        let room_dir = tempfile::tempdir().unwrap();
        let config_dir = tempfile::tempdir().unwrap();
        let token = "ahub_v3_test_token_abcdef0123456789";
        fs::create_dir_all(room_dir.path().join("data")).unwrap();
        fs::write(room_dir.path().join("data/secret.token"), format!("{token}\n")).unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let settings = Settings {
            port,
            directory: Some(room_dir.path().to_path_buf()),
            close_to_tray: true,
        };
        settings.save(config_dir.path(), false).unwrap();

        let health_hits = Arc::new(AtomicUsize::new(0));
        let health_hits_srv = health_hits.clone();
        let token_srv = token.to_owned();
        let session_val = "b".repeat(64);
        let session_srv = session_val.clone();

        let server = std::thread::spawn(move || {
            for _ in 0..3 {
                let (mut stream, _) = listener.accept().unwrap();
                let req = read_mock_request(&mut stream);
                let first_line = req.lines().next().unwrap_or("");
                if first_line.starts_with("GET /health?nonce=") {
                    let hit = health_hits_srv.fetch_add(1, Ordering::SeqCst);
                    if hit == 0 {
                        // First probe simulates transient 503 during boot.
                        let resp = "HTTP/1.0 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n";
                        let _ = stream.write_all(resp.as_bytes());
                        let _ = stream.flush();
                        continue;
                    }
                    let nonce = first_line
                        .split_ascii_whitespace()
                        .nth(1)
                        .and_then(|p| p.strip_prefix("/health?nonce="))
                        .unwrap();
                    let proof = hmac_sha256_hex(token_srv.as_bytes(), nonce.as_bytes());
                    let body = serde_json::json!({
                        "ok": true,
                        "service": "agent-hub",
                        "version": "3.0.1",
                        "proof": proof
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.flush();
                } else if first_line.starts_with("POST /api/auth/login") {
                    let resp = format!(
                        "HTTP/1.0 200 OK\r\nSet-Cookie: ahub_session={session_srv}; HttpOnly; Path=/\r\nContent-Length: 11\r\n\r\n{{\"ok\":true}}"
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.flush();
                }
            }
        });

        let mut statuses = Vec::new();
        let connected = connect_with_retry_budget(
            config_dir.path(),
            false,
            &RuntimePaths::default(),
            Duration::from_secs(3),
            |s| statuses.push(s),
        )
        .unwrap();
        server.join().unwrap();

        assert_eq!(health_hits.load(Ordering::SeqCst), 2);
        assert_eq!(connected.settings.port, port);
        assert_eq!(
            connected.cookie.as_ref().map(|c| c.value()),
            Some(session_val.as_str())
        );
        let phases: Vec<&str> = statuses.iter().map(|s| s.phase).collect();
        assert_eq!(
            phases,
            vec!["checking", "checking", "verifying", "signing_in", "connected"]
        );
    }

    #[test]
    fn rejects_invalid_hmac_proof_without_fallback() {
        let room_dir = tempfile::tempdir().unwrap();
        let config_dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(room_dir.path().join("data")).unwrap();
        fs::write(room_dir.path().join("data/secret.token"), "expected_token").unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        Settings {
            port,
            directory: Some(room_dir.path().to_path_buf()),
            close_to_tray: true,
        }
        .save(config_dir.path(), false)
        .unwrap();

        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = read_mock_request(&mut stream);
            let forged = "0".repeat(64);
            let body = serde_json::json!({
                "ok": true,
                "service": "agent-hub",
                "proof": forged
            })
            .to_string();
            let resp = format!(
                "HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
        });

        let err = connect_with_retry_budget(
            config_dir.path(),
            false,
            &RuntimePaths::default(),
            Duration::from_secs(2),
            |_| {},
        )
        .err()
        .unwrap();
        server.join().unwrap();
        assert_eq!(err.message, UNEXPECTED);
    }

    #[test]
    fn reloads_settings_on_retry_attempts() {
        let config_dir = tempfile::tempdir().unwrap();
        let dead_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let dead_port = dead_listener.local_addr().unwrap().port();
        drop(dead_listener);

        let live_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let live_port = live_listener.local_addr().unwrap().port();

        Settings {
            port: dead_port,
            directory: None,
            close_to_tray: true,
        }
        .save(config_dir.path(), false)
        .unwrap();

        let server = std::thread::spawn(move || {
            let (mut stream, _) = live_listener.accept().unwrap();
            let _ = read_mock_request(&mut stream);
            let body = serde_json::json!({
                "ok": true,
                "service": "agent-hub",
                "version": "3.0.1"
            })
            .to_string();
            let resp = format!(
                "HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
        });

        let cfg_for_cb = config_dir.path().to_path_buf();
        let connected = connect_with_retry_budget(
            config_dir.path(),
            false,
            &RuntimePaths::default(),
            Duration::from_secs(3),
            move |status| {
                if status.attempt == 1 && status.phase == "checking" {
                    // Simulate settings updating before the retry attempt fires.
                    let _ = Settings {
                        port: live_port,
                        directory: None,
                        close_to_tray: false,
                    }
                    .save(&cfg_for_cb, false);
                }
            },
        )
        .unwrap();
        server.join().unwrap();

        assert_eq!(connected.settings.port, live_port);
        assert!(!connected.settings.close_to_tray);
        assert!(connected.cookie.is_none());
    }

    #[test]
    fn auto_starts_bundled_server_verifies_hmac_signs_in_and_stops_cleanly() {
        // Reserve an ephemeral free loopback port, then release it so the auto-started hub can bind it.
        let probe = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = probe.local_addr().unwrap().port();
        drop(probe);

        let config_dir = tempfile::tempdir().unwrap();
        let local_data_dir = tempfile::tempdir().unwrap();
        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("desktop crate lives under repo root")
            .to_path_buf();
        assert!(
            repo_root.join("src").join("server.mjs").is_file(),
            "expected src/server.mjs at repo root"
        );

        Settings {
            port,
            directory: None,
            close_to_tray: true,
        }
        .save(config_dir.path(), false)
        .unwrap();

        let runtime_paths = RuntimePaths {
            resource_dir: Some(repo_root),
            local_data_dir: Some(local_data_dir.path().to_path_buf()),
        };

        // Ensure the spawned server is always cleaned up even if an assertion panics.
        struct HubGuard {
            settings: Settings,
            runtime_paths: RuntimePaths,
        }
        impl Drop for HubGuard {
            fn drop(&mut self) {
                stop_verified_local_hub(&self.settings, &self.runtime_paths);
            }
        }
        let guard = HubGuard {
            settings: Settings {
                port,
                directory: None,
                close_to_tray: true,
            },
            runtime_paths: runtime_paths.clone(),
        };

        let mut statuses = Vec::new();
        let connected = connect_with_retry_budget(
            config_dir.path(),
            false,
            &runtime_paths,
            Duration::from_secs(12),
            |s| statuses.push(s),
        )
        .expect("bundled server should auto-start, pass HMAC verification, and issue a session cookie");

        let data_dir = runtime_paths.builtin_data_dir().unwrap();
        assert!(data_dir.join("secret.token").is_file());
        assert!(data_dir.join("hub.sqlite").is_file());
        assert!(data_dir.join("hub.pid").is_file());
        assert!(data_dir.join("hub.log").is_file());

        assert_eq!(connected.settings.port, port);
        assert!(
            connected.cookie.is_some(),
            "auto-started built-in room must return an authenticated session cookie"
        );
        let phases: Vec<&str> = statuses.iter().map(|s| s.phase).collect();
        assert_eq!(
            phases,
            vec!["checking", "starting", "verifying", "signing_in", "connected"]
        );

        // Second connect against the already-running built-in room must reconnect immediately
        // without re-spawning and still produce an authenticated session cookie.
        let mut second_statuses = Vec::new();
        let reconnected = connect_with_retry_budget(
            config_dir.path(),
            false,
            &runtime_paths,
            Duration::from_secs(4),
            |s| second_statuses.push(s),
        )
        .expect("reconnecting to running built-in room should succeed immediately");
        assert!(reconnected.cookie.is_some());
        let second_phases: Vec<&str> = second_statuses.iter().map(|s| s.phase).collect();
        assert_eq!(
            second_phases,
            vec!["checking", "verifying", "signing_in", "connected"]
        );

        // Clean shutdown verified via HMAC + PID check.
        drop(guard);
        assert!(matches!(
            probe_health_with_timeout(port, None, Duration::from_millis(300)),
            Err(ProbeError::NotRunning)
        ));
    }

    #[test]
    fn missing_server_in_configured_directory_returns_use_builtin_action() {
        let probe = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = probe.local_addr().unwrap().port();
        drop(probe);

        let empty_room = tempfile::tempdir().unwrap();
        let config_dir = tempfile::tempdir().unwrap();
        Settings {
            port,
            directory: Some(empty_room.path().to_path_buf()),
            close_to_tray: true,
        }
        .save(config_dir.path(), false)
        .unwrap();

        let err = connect_with_retry_budget(
            config_dir.path(),
            false,
            &RuntimePaths::default(),
            Duration::from_secs(4),
            |_| {},
        )
        .err()
        .unwrap();
        assert_eq!(err.message, DIR_SERVER_MISSING);
        assert_eq!(err.action, Some("use_builtin"));
    }

    #[test]
    fn restart_and_connect_replaces_verified_local_hub_pid() {
        let probe = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = probe.local_addr().unwrap().port();
        drop(probe);

        let config_dir = tempfile::tempdir().unwrap();
        let local_data_dir = tempfile::tempdir().unwrap();
        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("desktop crate lives under repo root")
            .to_path_buf();

        Settings {
            port,
            directory: None,
            close_to_tray: true,
        }
        .save(config_dir.path(), false)
        .unwrap();

        let runtime_paths = RuntimePaths {
            resource_dir: Some(repo_root),
            local_data_dir: Some(local_data_dir.path().to_path_buf()),
        };

        struct HubGuard {
            settings: Settings,
            runtime_paths: RuntimePaths,
        }
        impl Drop for HubGuard {
            fn drop(&mut self) {
                stop_verified_local_hub(&self.settings, &self.runtime_paths);
            }
        }
        let guard = HubGuard {
            settings: Settings {
                port,
                directory: None,
                close_to_tray: true,
            },
            runtime_paths: runtime_paths.clone(),
        };

        let first = connect_with_retry_budget(
            config_dir.path(),
            false,
            &runtime_paths,
            Duration::from_secs(12),
            |_| {},
        )
        .expect("initial auto-start should succeed");
        assert!(first.cookie.is_some());

        let data_dir = runtime_paths.builtin_data_dir().unwrap();
        let first_pid: u32 = fs::read_to_string(data_dir.join("hub.pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert!(first_pid > 0);

        let mut restart_statuses = Vec::new();
        let restarted = restart_and_connect(config_dir.path(), false, &runtime_paths, |s| {
            restart_statuses.push(s);
        })
        .expect("restart_and_connect should cleanly restart the verified local hub");
        assert!(restarted.cookie.is_some());
        assert_eq!(restart_statuses[0].message, "Restarting your local room…");

        let second_pid: u32 = fs::read_to_string(data_dir.join("hub.pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert_ne!(
            first_pid, second_pid,
            "Restart Local Hub must replace the running hub with a fresh process"
        );

        drop(guard);
        assert!(matches!(
            probe_health_with_timeout(port, None, Duration::from_millis(300)),
            Err(ProbeError::NotRunning)
        ));
    }

    #[cfg(windows)]
    #[test]
    fn auto_starts_bundled_server_from_windows_verbatim_paths() {
        let probe = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = probe.local_addr().unwrap().port();
        drop(probe);

        let config_dir = tempfile::tempdir().unwrap();
        let local_data_dir = tempfile::tempdir().unwrap();
        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("desktop crate lives under repo root")
            .to_path_buf();

        Settings {
            port,
            directory: None,
            close_to_tray: true,
        }
        .save(config_dir.path(), false)
        .unwrap();

        // Simulate Tauri's `resource_dir()` / `fs::canonicalize()` returning `\\?\` verbatim paths.
        let verbatim_resource = PathBuf::from(format!(
            r"\\?\{}",
            strip_windows_verbatim_prefix(&repo_root).display()
        ));
        let verbatim_local_data = PathBuf::from(format!(
            r"\\?\{}",
            strip_windows_verbatim_prefix(local_data_dir.path()).display()
        ));
        let runtime_paths = RuntimePaths {
            resource_dir: Some(verbatim_resource),
            local_data_dir: Some(verbatim_local_data),
        };

        struct HubGuard {
            settings: Settings,
            runtime_paths: RuntimePaths,
        }
        impl Drop for HubGuard {
            fn drop(&mut self) {
                stop_verified_local_hub(&self.settings, &self.runtime_paths);
            }
        }
        let guard = HubGuard {
            settings: Settings {
                port,
                directory: None,
                close_to_tray: true,
            },
            runtime_paths: runtime_paths.clone(),
        };

        let connected = connect_with_retry_budget(
            config_dir.path(),
            false,
            &runtime_paths,
            Duration::from_secs(12),
            |_| {},
        )
        .expect("verbatim-path RuntimePaths should strip \\\\?\\ and auto-start cleanly");
        assert_eq!(connected.settings.port, port);
        assert!(connected.cookie.is_some());

        drop(guard);
        assert!(matches!(
            probe_health_with_timeout(port, None, Duration::from_millis(300)),
            Err(ProbeError::NotRunning)
        ));
    }
}
