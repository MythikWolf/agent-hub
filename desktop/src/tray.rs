use std::{
    env,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicU16, Ordering},
        Arc,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, Wry,
};

pub const TRAY_ID: &str = "agent-hub";
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConnectionState {
    Connecting,
    Connected,
    Disconnected,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayAction {
    RestartHub,
    SwitchRoom,
    Quit,
}

pub struct TrayState {
    status_item: MenuItem<Wry>,
    open_browser_item: MenuItem<Wry>,
    copy_url_item: MenuItem<Wry>,
    port: Arc<AtomicU16>,
    sandbox: bool,
}

pub fn local_room_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/")
}

pub fn format_status_header(version: &str, sandbox: bool, state: ConnectionState) -> String {
    let status = match state {
        ConnectionState::Connecting => "Connecting…",
        ConnectionState::Connected => "Connected",
        ConnectionState::Disconnected => "Disconnected",
    };
    if sandbox {
        format!("Agent Hub Studio v{version} (Sandbox) · {status}")
    } else {
        format!("Agent Hub Studio v{version} · {status}")
    }
}

pub fn update_tooltip(app: &AppHandle, tooltip: &str) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(tooltip));
    }
}

pub fn set_connection_state(app: &AppHandle, state: ConnectionState, port: Option<u16>) {
    if let Some(tray_state) = app.try_state::<TrayState>() {
        if let Some(p) = port.filter(|&p| p > 0) {
            tray_state.port.store(p, Ordering::Release);
        }
        let active_port = tray_state.port.load(Ordering::Acquire);
        let has_port = active_port > 0;
        let _ = tray_state
            .status_item
            .set_text(format_status_header(APP_VERSION, tray_state.sandbox, state));
        let _ = tray_state.open_browser_item.set_enabled(has_port);
        let _ = tray_state.copy_url_item.set_enabled(has_port);
    }
}

pub fn is_safe_browser_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return false;
    }
    let Ok(parsed) = tauri::Url::parse(trimmed) else {
        return false;
    };
    matches!(parsed.scheme(), "http" | "https")
        && parsed.host_str().is_some()
        && parsed.username().is_empty()
        && parsed.password().is_none()
}

pub fn open_url_in_browser(url: &str) -> std::io::Result<()> {
    if !is_safe_browser_url(url) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Refused to open non-HTTP or malformed URL",
        ));
    }

    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;

        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: *mut core::ffi::c_void,
                operation: *const u16,
                file: *const u16,
                parameters: *const u16,
                directory: *const u16,
                show_cmd: i32,
            ) -> isize;
        }

        const SW_SHOWNORMAL: i32 = 1;
        let verb: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
        let target: Vec<u16> = OsStr::new(url).encode_wide().chain(Some(0)).collect();
        // ShellExecuteW passes the URL directly to Windows without cmd.exe shell parsing.
        let rc = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if rc <= 32 {
            return Err(std::io::Error::other(format!(
                "ShellExecuteW failed with code {rc}"
            )));
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        let status = Command::new("open")
            .arg(url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()?;
        if status.success() {
            Ok(())
        } else {
            Err(std::io::Error::other("open exited with non-zero status"))
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let status = Command::new("xdg-open")
            .arg(url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()?;
        if status.success() {
            Ok(())
        } else {
            Err(std::io::Error::other(
                "xdg-open exited with non-zero status",
            ))
        }
    }
}

pub fn copy_to_clipboard(text: &str) -> std::io::Result<()> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let clip = env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
            .join("System32/clip.exe");
        let mut child = Command::new(clip)
            .creation_flags(0x0800_0000)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(text.as_bytes())?;
        }
        let status = child.wait()?;
        if status.success() {
            Ok(())
        } else {
            Err(std::io::Error::other("clip.exe exited with non-zero status"))
        }
    }

    #[cfg(target_os = "macos")]
    {
        let mut child = Command::new("pbcopy")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(text.as_bytes())?;
        }
        let status = child.wait()?;
        if status.success() {
            Ok(())
        } else {
            Err(std::io::Error::other("pbcopy exited with non-zero status"))
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for (program, args) in [
            ("wl-copy", &[][..]),
            ("xclip", &["-selection", "clipboard"][..]),
            ("xsel", &["--clipboard", "--input"][..]),
        ] {
            if let Ok(mut child) = Command::new(program)
                .args(args)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                if let Some(mut stdin) = child.stdin.take() {
                    let _ = stdin.write_all(text.as_bytes());
                }
                if child.wait().is_ok_and(|s| s.success()) {
                    return Ok(());
                }
            }
        }
        Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "No clipboard helper found (wl-copy, xclip, xsel)",
        ))
    }
}

pub fn show_room(app: &AppHandle, offscreen: bool) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        if !offscreen {
            let _ = window.set_focus();
        }
    }
}

pub fn install<F>(
    app: &AppHandle,
    title: &str,
    port: Arc<AtomicU16>,
    sandbox: bool,
    offscreen: bool,
    on_action: F,
) -> tauri::Result<()>
where
    F: Fn(&AppHandle, TrayAction) + Send + Sync + 'static,
{
    let initial_port = port.load(Ordering::Acquire);
    let has_port = initial_port > 0;
    let status_item = MenuItem::with_id(
        app,
        "status_header",
        format_status_header(APP_VERSION, sandbox, ConnectionState::Connecting),
        false,
        None::<&str>,
    )?;
    let sep_top = PredefinedMenuItem::separator(app)?;
    let open_hub = MenuItem::with_id(app, "open_hub", "Open Agent Hub", true, None::<&str>)?;
    let restart_hub = MenuItem::with_id(
        app,
        "restart_hub",
        "Restart Local Hub",
        true,
        None::<&str>,
    )?;
    let open_browser_item = MenuItem::with_id(
        app,
        "open_browser",
        "Open in Browser",
        has_port,
        None::<&str>,
    )?;
    let copy_url_item = MenuItem::with_id(
        app,
        "copy_url",
        "Copy Local Room URL",
        has_port,
        None::<&str>,
    )?;
    let switch_room = MenuItem::with_id(
        app,
        "switch_room",
        "Switch Room / Welcome",
        true,
        None::<&str>,
    )?;
    let clients = Submenu::new(app, "Detected clients", true)?;
    let checking = MenuItem::new(app, "Checking this computer…", false, None::<&str>)?;
    clients.append(&checking)?;
    let sep_bottom = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit_app", "Quit Agent Hub", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &status_item,
            &sep_top,
            &open_hub,
            &restart_hub,
            &open_browser_item,
            &copy_url_item,
            &switch_room,
            &clients,
            &sep_bottom,
            &quit,
        ],
    )?;

    app.manage(TrayState {
        status_item,
        open_browser_item,
        copy_url_item,
        port: port.clone(),
        sandbox,
    });

    let on_action = Arc::new(on_action);
    let action_port = port;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip(title)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "open_hub" => show_room(app, offscreen),
            "restart_hub" => on_action(app, TrayAction::RestartHub),
            "open_browser" => {
                let p = action_port.load(Ordering::Acquire);
                if p > 0 {
                    let url = local_room_url(p);
                    std::thread::spawn(move || {
                        if let Err(err) = open_url_in_browser(&url) {
                            eprintln!("Agent Hub could not open the room in your browser: {err}");
                        }
                    });
                }
            }
            "copy_url" => {
                let p = action_port.load(Ordering::Acquire);
                if p > 0 {
                    let url = local_room_url(p);
                    std::thread::spawn(move || {
                        if let Err(err) = copy_to_clipboard(&url) {
                            eprintln!("Agent Hub could not copy the sign-in URL: {err}");
                        }
                    });
                }
            }
            "switch_room" => on_action(app, TrayAction::SwitchRoom),
            "quit_app" => on_action(app, TrayAction::Quit),
            _ => {}
        })
        .on_tray_icon_event(move |tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show_room(tray.app_handle(), offscreen);
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;

    let app = app.clone();
    std::thread::spawn(move || {
        let detected = detected_clients();
        if let Ok(dir) = app.path().app_local_data_dir() {
            if let Err(err) = save_inventory(&dir, &detected) {
                eprintln!("Agent Hub could not save the detected client list: {err}");
            }
        }
        if detected.is_empty() {
            let _ = checking.set_text("No supported clients found");
            return;
        }
        for name in detected {
            if let Ok(item) = MenuItem::new(&app, name, false, None::<&str>) {
                let _ = clients.append(&item);
            }
        }
        let _ = clients.remove(&checking);
    });
    Ok(())
}

fn save_inventory(dir: &Path, names: &[&str]) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let checked_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(std::io::Error::other)?
        .as_millis() as u64;
    let snapshot = serde_json::json!({ "checked_at_ms": checked_at_ms, "clients": names });
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(file.as_file_mut(), &snapshot)?;
    file.persist(dir.join("detected-clients.json"))?;
    Ok(())
}

// Installation hints only. Do not execute candidate programs or inspect account files.
fn on_path(dirs: &[PathBuf], command: &str) -> bool {
    #[cfg(windows)]
    let suffixes = [".exe", ".cmd", ".bat"];
    #[cfg(not(windows))]
    let suffixes = [""];
    dirs.iter().any(|dir| {
        suffixes.iter().any(|ext| {
            let p = dir.join(format!("{command}{ext}"));
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                p.metadata()
                    .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            }
            #[cfg(not(unix))]
            {
                p.is_file()
            }
        })
    })
}

fn desktop_client(relative: &str, mac_bundle: &str) -> bool {
    if cfg!(windows) {
        ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"]
            .iter()
            .filter_map(env::var_os)
            .any(|base| Path::new(&base).join(relative).is_file())
    } else if cfg!(target_os = "macos") {
        let app = Path::new("Applications").join(mac_bundle);
        Path::new("/").join(&app).is_dir()
            || env::var_os("HOME").is_some_and(|home| Path::new(&home).join(app).is_dir())
    } else {
        false
    }
}

#[cfg(windows)]
fn registered_package(family: &str) -> bool {
    use windows_sys::Win32::{
        Foundation::ERROR_INSUFFICIENT_BUFFER, Storage::Packaging::Appx::GetPackagesByPackageFamily,
    };
    let name: Vec<u16> = family.encode_utf16().chain(Some(0)).collect();
    let (mut count, mut length) = (0, 0);
    // The documented size query returns the number of packages registered for this user.
    let result = unsafe {
        GetPackagesByPackageFamily(
            name.as_ptr(),
            &mut count,
            std::ptr::null_mut(),
            &mut length,
            std::ptr::null_mut(),
        )
    };
    result == ERROR_INSUFFICIENT_BUFFER && count > 0
}

#[cfg(not(windows))]
fn registered_package(_: &str) -> bool {
    false
}

fn detected_clients() -> Vec<&'static str> {
    let path = env::var_os("PATH").unwrap_or_default();
    let dirs: Vec<_> = env::split_paths(&path)
        .filter(|p| p.is_absolute() && !p.to_string_lossy().starts_with(r"\\"))
        .collect();
    let mut names = Vec::new();
    for (name, command) in [
        ("Claude Code CLI", "claude"),
        ("Codex CLI", "codex"),
        ("Gemini CLI", "gemini"),
        ("Antigravity CLI", "agy"),
        ("OpenCode CLI", "opencode"),
        ("Oh My Pi CLI", "omp"),
        ("Qwen Code CLI", "qwen"),
        ("Kimi CLI", "kimi"),
        ("Grok CLI", "grok"),
        ("Hermes CLI", "hermes"),
        ("Goose CLI", "goose"),
        ("Cline CLI", "cline"),
        ("Kiro CLI", "kiro-cli"),
        ("Zed", "zed"),
        ("Windsurf", "windsurf"),
        ("VS Code", "code"),
    ] {
        if on_path(&dirs, command) {
            names.push(name);
        }
    }
    if on_path(&dirs, "cursor") || desktop_client("Programs/cursor/Cursor.exe", "Cursor.app") {
        names.push("Cursor");
    }
    if registered_package("OpenAI.Codex_2p2nqsd0c76g0")
        || desktop_client("Microsoft/WindowsApps/Codex.exe", "Codex.app")
    {
        names.push("Codex desktop");
    }
    if registered_package("Claude_pzs8sxrjxfjjc")
        || desktop_client("AnthropicClaude/Claude.exe", "Claude.app")
    {
        names.push("Claude desktop");
    }
    for (name, executable, bundle) in [
        (
            "Antigravity",
            "Programs/Antigravity/Antigravity.exe",
            "Antigravity.app",
        ),
        ("T3 Code", "Programs/T3 Code/T3 Code.exe", "T3 Code.app"),
        (
            "BridgeMind One",
            "Programs/BridgeMind One/BridgeMind One.exe",
            "BridgeMind One.app",
        ),
    ] {
        if desktop_client(executable, bundle) {
            names.push(name);
        }
    }
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inventory_replaces_previous_results_even_when_no_clients_remain() {
        let dir = tempfile::tempdir().unwrap();
        for names in [vec!["Codex desktop", "Oh My Pi CLI"], vec![]] {
            save_inventory(dir.path(), &names).unwrap();
            let bytes = std::fs::read(dir.path().join("detected-clients.json")).unwrap();
            let snapshot: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(snapshot["clients"], serde_json::json!(names));
            assert!(snapshot["checked_at_ms"].as_u64().unwrap() > 0);
        }
    }

    #[test]
    fn launcher_detection_checks_files_without_executing_them() {
        let folder = env::temp_dir().join(format!("hub-detect-{}", std::process::id()));
        std::fs::create_dir(&folder).unwrap();
        let launcher = folder.join(if cfg!(windows) {
            "fixture.exe"
        } else {
            "fixture"
        });
        std::fs::write(&launcher, b"dummy launcher").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let dirs = std::slice::from_ref(&folder);
        assert!(on_path(dirs, "fixture"));
        assert!(!on_path(dirs, "absent"));
        std::fs::remove_file(launcher).unwrap();
        std::fs::remove_dir(folder).unwrap();
    }

    #[test]
    fn local_room_url_uses_loopback_http_without_credentials() {
        assert_eq!(local_room_url(18790), "http://127.0.0.1:18790/");
        assert_eq!(local_room_url(18791), "http://127.0.0.1:18791/");
    }

    #[test]
    fn formats_tray_status_header_cleanly() {
        assert_eq!(
            format_status_header("3.0.0", false, ConnectionState::Connected),
            "Agent Hub Studio v3.0.0 · Connected"
        );
        assert_eq!(
            format_status_header("3.0.0", false, ConnectionState::Disconnected),
            "Agent Hub Studio v3.0.0 · Disconnected"
        );
        assert_eq!(
            format_status_header("3.0.0", true, ConnectionState::Connected),
            "Agent Hub Studio v3.0.0 (Sandbox) · Connected"
        );
    }

    #[test]
    fn validates_safe_external_browser_urls() {
        assert!(is_safe_browser_url("https://github.com/org/repo?a=1&b=2"));
        assert!(is_safe_browser_url("http://127.0.0.1:3000/dashboard"));
        assert!(!is_safe_browser_url("javascript:alert(1)"));
        assert!(!is_safe_browser_url("file:///C:/Windows/System32/calc.exe"));
        assert!(!is_safe_browser_url("https://user:pass@example.com/"));
        assert!(!is_safe_browser_url("https://example.com/\r\nfoo"));
    }
}
