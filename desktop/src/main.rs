#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

mod room;
mod settings;
mod tray;

use serde::Serialize;
use settings::{
    MonitorBounds, Settings, WindowState, WindowStatePersister, DEFAULT_WINDOW_HEIGHT,
    DEFAULT_WINDOW_WIDTH, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH,
};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU16, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{
    webview::{NewWindowResponse, PageLoadEvent},
    window::Color,
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

const OBSIDIAN_BG: Color = Color(13, 14, 17, 255);
const REVEAL_SAFETY_TIMEOUT: Duration = Duration::from_millis(1200);

struct DesktopState {
    config_dir: PathBuf,
    runtime_paths: room::RuntimePaths,
    sandbox: bool,
    offscreen: bool,
    current_port: Arc<AtomicU16>,
    close_to_tray: Arc<AtomicBool>,
    quitting: Arc<AtomicBool>,
    starting: Arc<AtomicBool>,
    pending_restart: Arc<AtomicBool>,
    revealed: Arc<AtomicBool>,
    initial_maximized: Arc<AtomicBool>,
    welcome_url: Arc<Mutex<Option<tauri::Url>>>,
    normal_bounds: Arc<Mutex<Option<WindowState>>>,
    persister: Option<WindowStatePersister>,
}

#[derive(Clone, Debug, Serialize)]
struct RoomConfigView {
    port: u16,
    default_port: u16,
    directory: Option<String>,
    close_to_tray: bool,
    sandbox: bool,
    config_file: String,
    builtin_data_dir: Option<String>,
    version: &'static str,
}

fn welcome(url: &tauri::Url) -> bool {
    matches!(
        (url.scheme(), url.host_str()),
        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
    )
}

fn is_welcome_switch_mode(url: &tauri::Url) -> bool {
    welcome(url) && url.query_pairs().any(|(k, v)| k == "switch" && v == "1")
}

fn is_room_url(url: &tauri::Url, port: u16) -> bool {
    port > 0
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port_or_known_default() == Some(port)
        && url.username().is_empty()
        && url.password().is_none()
}

fn is_external_http_url(url: &tauri::Url, room_port: u16) -> bool {
    !welcome(url)
        && !is_room_url(url, room_port)
        && matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
}

fn desktop_user_agent() -> String {
    let version = env!("CARGO_PKG_VERSION");
    #[cfg(target_os = "windows")]
    {
        format!(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0 AgentHubDesktop/{version}"
        )
    }
    #[cfg(target_os = "macos")]
    {
        format!(
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15 AgentHubDesktop/{version}"
        )
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        format!(
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 AgentHubDesktop/{version}"
        )
    }
}

fn default_welcome_url() -> tauri::Url {
    #[cfg(windows)]
    let raw = "http://tauri.localhost/index.html";
    #[cfg(not(windows))]
    let raw = "tauri://localhost/index.html";
    tauri::Url::parse(raw).expect("valid welcome URL")
}

fn resolve_welcome_url(state: &DesktopState, switch_mode: bool) -> tauri::Url {
    let mut url = state
        .welcome_url
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_else(default_welcome_url);
    url.set_path("/index.html");
    url.set_fragment(None);
    if switch_mode {
        url.set_query(Some("switch=1"));
    } else {
        url.set_query(None);
    }
    url
}

fn format_window_title(document_title: &str, sandbox: bool) -> String {
    let fallback = if sandbox {
        "Agent Hub Studio — Sandbox"
    } else {
        "Agent Hub Studio"
    };
    let cleaned: String = document_title
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if cleaned.is_empty() {
        return fallback.to_owned();
    }
    let capped: String = cleaned.chars().take(120).collect();
    let capped = capped.trim_end();
    if sandbox && !capped.ends_with("Sandbox") {
        format!("{capped} — Sandbox")
    } else {
        capped.to_owned()
    }
}

fn reveal_main_window(app: &AppHandle) {
    let Some(state) = app.try_state::<DesktopState>() else {
        return;
    };
    if state.offscreen {
        return;
    }
    if state.revealed.swap(true, Ordering::AcqRel) {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        if state.initial_maximized.load(Ordering::Acquire) {
            let _ = window.maximize();
        }
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn push_status_to_welcome(window: &WebviewWindow, status: &room::ConnectStatus) {
    let _ = window.emit("connect-status", status);
    if window.url().is_ok_and(|u| welcome(&u)) {
        if let Ok(json) = serde_json::to_string(status) {
            let script = format!(
                "if(typeof window.__ahubConnectStatus==='function'){{window.__ahubConnectStatus({json});}}else{{const s=document.getElementById('status');if(s)s.textContent=({json}).message;const r=document.getElementById('retry');if(r)r.hidden=(({json}).phase!=='error');}}"
            );
            let _ = window.eval(script);
        }
    }
}

fn build_config_view(state: &DesktopState, settings: &Settings) -> RoomConfigView {
    RoomConfigView {
        port: settings.port,
        default_port: Settings::default_port(state.sandbox),
        directory: settings
            .directory
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
        close_to_tray: settings.close_to_tray,
        sandbox: state.sandbox,
        config_file: state
            .config_dir
            .join(Settings::config_file_name(state.sandbox))
            .to_string_lossy()
            .into_owned(),
        builtin_data_dir: state
            .runtime_paths
            .builtin_data_dir()
            .map(|p| p.to_string_lossy().into_owned()),
        version: env!("CARGO_PKG_VERSION"),
    }
}

fn start_connect_worker(app: AppHandle, window: WebviewWindow, restart_hub: bool) {
    let Some(state) = app.try_state::<DesktopState>() else {
        return;
    };
    if state.starting.swap(true, Ordering::AcqRel) {
        if restart_hub {
            state.pending_restart.store(true, Ordering::Release);
        }
        return;
    }

    let config_dir = state.config_dir.clone();
    let runtime_paths = state.runtime_paths.clone();
    let sandbox = state.sandbox;
    let current_port = state.current_port.clone();
    let close_to_tray = state.close_to_tray.clone();
    let starting = state.starting.clone();
    let pending_restart = state.pending_restart.clone();

    tray::set_connection_state(&app, tray::ConnectionState::Connecting, None);

    std::thread::spawn(move || {
        let app_for_status = app.clone();
        let win_for_status = window.clone();
        let on_status = move |status: room::ConnectStatus| {
            push_status_to_welcome(&win_for_status, &status);
            // If cold-starting the hub or retrying/failing, reveal the dark welcome card
            // immediately so the user sees live progress rather than waiting blind.
            if status.phase == "starting" || status.phase == "error" || status.attempt > 1 {
                reveal_main_window(&app_for_status);
            }
        };

        let outcome = if restart_hub {
            room::restart_and_connect(&config_dir, sandbox, &runtime_paths, on_status)
        } else {
            room::connect_with_retry(&config_dir, sandbox, &runtime_paths, on_status)
        };

        match outcome {
            Ok(connected) => {
                let port = connected.settings.port;
                current_port.store(port, Ordering::Release);
                close_to_tray.store(connected.settings.close_to_tray, Ordering::Release);
                tray::set_connection_state(&app, tray::ConnectionState::Connected, Some(port));

                let nav_result: Result<(), &'static str> = (|| {
                    if let Some(cookie) = connected.cookie {
                        window.set_cookie(cookie).map_err(|_| {
                            "The room accepted sign-in, but the window could not open the session."
                        })?;
                    }
                    let url: tauri::Url = room::desktop_room_url(port)
                        .parse()
                        .expect("loopback room URL");
                    window
                        .navigate(url)
                        .map_err(|_| "The window could not open the room.")
                })();

                if let Err(message) = nav_result {
                    tray::set_connection_state(&app, tray::ConnectionState::Disconnected, None);
                    push_status_to_welcome(&window, &room::ConnectStatus::error(message, 1));
                    reveal_main_window(&app);
                }
            }
            Err(failure) => {
                tray::set_connection_state(&app, tray::ConnectionState::Disconnected, None);
                push_status_to_welcome(&window, &room::ConnectStatus::from_failure(&failure, 1));
                reveal_main_window(&app);
            }
        }

        starting.store(false, Ordering::Release);
        if pending_restart.swap(false, Ordering::AcqRel) {
            start_connect_worker(app, window, true);
        }
    });
}

fn handle_tray_action(app: &AppHandle, action: tray::TrayAction) {
    let Some(state) = app.try_state::<DesktopState>() else {
        return;
    };
    match action {
        tray::TrayAction::RestartHub => {
            reveal_main_window(app);
            tray::show_room(app, state.offscreen);
            if let Some(window) = app.get_webview_window("main") {
                if window
                    .url()
                    .is_ok_and(|u| welcome(&u) && !is_welcome_switch_mode(&u))
                {
                    start_connect_worker(app.clone(), window, true);
                } else {
                    state.pending_restart.store(true, Ordering::Release);
                    let target = resolve_welcome_url(&state, false);
                    let _ = window.navigate(target);
                }
            }
        }
        tray::TrayAction::SwitchRoom => {
            reveal_main_window(app);
            tray::show_room(app, state.offscreen);
            if let Some(window) = app.get_webview_window("main") {
                state.pending_restart.store(false, Ordering::Release);
                let target = resolve_welcome_url(&state, true);
                let _ = window.navigate(target);
            }
        }
        tray::TrayAction::Quit => {
            state.quitting.store(true, Ordering::Release);
            if let Some(persister) = &state.persister {
                persister.flush();
            }
            app.exit(0);
        }
    }
}

fn capture_window_state(window: &WebviewWindow, state: &DesktopState) {
    if state.offscreen || !state.revealed.load(Ordering::Acquire) {
        return;
    }
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let Some(persister) = &state.persister else {
        return;
    };
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        let next = state
            .normal_bounds
            .lock()
            .ok()
            .and_then(|g| *g)
            .map(|mut prev| {
                prev.maximized = true;
                prev
            })
            .unwrap_or(WindowState {
                x: 80,
                y: 80,
                width: DEFAULT_WINDOW_WIDTH,
                height: DEFAULT_WINDOW_HEIGHT,
                maximized: true,
            });
        persister.schedule(next);
        return;
    }
    let (Ok(pos), Ok(size)) = (window.outer_position(), window.inner_size()) else {
        return;
    };
    if pos.x <= -10_000 || pos.y <= -10_000 {
        return;
    }
    let current = WindowState {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        maximized: false,
    };
    if current.is_valid_size() {
        if let Ok(mut guard) = state.normal_bounds.lock() {
            *guard = Some(current);
        }
        persister.schedule(current);
    }
}

#[tauri::command]
fn get_room_config(state: State<'_, DesktopState>) -> RoomConfigView {
    let loaded = Settings::load(&state.config_dir, state.sandbox).unwrap_or(Settings {
        port: Settings::default_port(state.sandbox),
        directory: None,
        close_to_tray: true,
    });
    build_config_view(&state, &loaded)
}

#[tauri::command]
fn save_room_config(
    app: AppHandle,
    state: State<'_, DesktopState>,
    port: u16,
    directory: Option<String>,
    close_to_tray: bool,
) -> Result<RoomConfigView, String> {
    let dir_path = directory
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .map(|s| room::strip_windows_verbatim_prefix(&PathBuf::from(s)));
    let next = Settings {
        port,
        directory: dir_path,
        close_to_tray,
    };
    next.save(&state.config_dir, state.sandbox)
        .map_err(str::to_owned)?;
    state.current_port.store(next.port, Ordering::Release);
    state
        .close_to_tray
        .store(next.close_to_tray, Ordering::Release);
    tray::set_connection_state(&app, tray::ConnectionState::Connecting, Some(next.port));
    Ok(build_config_view(&state, &next))
}

#[tauri::command]
fn use_builtin_room(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, DesktopState>,
) -> Result<RoomConfigView, String> {
    let close_to_tray = Settings::load(&state.config_dir, state.sandbox)
        .map(|s| s.close_to_tray)
        .unwrap_or(true);
    let next = Settings {
        port: Settings::default_port(state.sandbox),
        directory: None,
        close_to_tray,
    };
    next.save(&state.config_dir, state.sandbox)
        .map_err(str::to_owned)?;
    state.current_port.store(next.port, Ordering::Release);
    state
        .close_to_tray
        .store(next.close_to_tray, Ordering::Release);
    let view = build_config_view(&state, &next);
    start_connect_worker(app, window, false);
    Ok(view)
}

#[tauri::command]
fn reconnect_room(app: AppHandle, window: WebviewWindow) {
    start_connect_worker(app, window, false);
}

#[tauri::command]
fn open_node_download() -> Result<(), String> {
    tray::open_url_in_browser(room::NODE_DOWNLOAD_URL)
        .map_err(|err| format!("Could not open Node.js download page: {err}"))
}

fn main() {
    let sandbox = std::env::args().any(|arg| arg == "--sandbox");
    let offscreen = std::env::var("AGENT_HUB_QA_OFFSCREEN").as_deref() == Ok("1");
    let mut context = tauri::generate_context!();
    if sandbox {
        context.config_mut().identifier.push_str(".sandbox");
    }
    if offscreen {
        context.config_mut().identifier.push_str(".qa");
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(move |app, _, _| {
            reveal_main_window(app);
            tray::show_room(app, offscreen);
        }))
        .invoke_handler(tauri::generate_handler![
            get_room_config,
            save_room_config,
            use_builtin_room,
            reconnect_room,
            open_node_download
        ])
        .setup(move |app| {
            let config = room::strip_windows_verbatim_prefix(&app.path().app_config_dir()?);
            let config = if sandbox || offscreen {
                config.with_file_name("dev.mythikwolf.agenthub.studio")
            } else {
                config
            };
            let config = if sandbox && offscreen {
                std::env::var_os("AGENT_HUB_QA_CONFIG_DIR")
                    .map(|p| room::strip_windows_verbatim_prefix(&PathBuf::from(p)))
                    .unwrap_or(config)
            } else {
                config
            };

            let local_data_dir =
                room::strip_windows_verbatim_prefix(&app.path().app_local_data_dir()?);
            let runtime_paths = room::RuntimePaths {
                resource_dir: app
                    .path()
                    .resource_dir()
                    .ok()
                    .map(|p| room::strip_windows_verbatim_prefix(&p)),
                local_data_dir: Some(local_data_dir.clone()),
            };

            let initial_settings = Settings::load(&config, sandbox);
            let initial_port = initial_settings.as_ref().map(|s| s.port).unwrap_or(0);
            let initial_close_to_tray = initial_settings
                .as_ref()
                .map(|s| s.close_to_tray)
                .unwrap_or(true);

            let current_port = Arc::new(AtomicU16::new(initial_port));
            let close_to_tray = Arc::new(AtomicBool::new(initial_close_to_tray));
            let quitting = Arc::new(AtomicBool::new(false));
            let starting = Arc::new(AtomicBool::new(false));
            let pending_restart = Arc::new(AtomicBool::new(false));
            let revealed = Arc::new(AtomicBool::new(false));
            let initial_maximized = Arc::new(AtomicBool::new(false));
            let welcome_url = Arc::new(Mutex::new(None));
            let normal_bounds = Arc::new(Mutex::new(None));
            let persister = (!offscreen).then(|| WindowStatePersister::spawn(config.clone()));

            app.manage(DesktopState {
                config_dir: config.clone(),
                runtime_paths,
                sandbox,
                offscreen,
                current_port: current_port.clone(),
                close_to_tray: close_to_tray.clone(),
                quitting: quitting.clone(),
                starting,
                pending_restart,
                revealed: revealed.clone(),
                initial_maximized: initial_maximized.clone(),
                welcome_url: welcome_url.clone(),
                normal_bounds: normal_bounds.clone(),
                persister,
            });

            let label = if sandbox {
                "Agent Hub Studio — Sandbox"
            } else {
                "Agent Hub Studio"
            };
            let nav_port = current_port.clone();
            let new_win_port = current_port.clone();

            let mut builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title(label)
                    .inner_size(
                        f64::from(DEFAULT_WINDOW_WIDTH),
                        f64::from(DEFAULT_WINDOW_HEIGHT),
                    )
                    .min_inner_size(f64::from(MIN_WINDOW_WIDTH), f64::from(MIN_WINDOW_HEIGHT))
                    .visible(false)
                    .background_color(OBSIDIAN_BG)
                    .user_agent(&desktop_user_agent())
                    .on_document_title_changed(move |window, title| {
                        let resolved = format_window_title(&title, sandbox);
                        let _ = window.set_title(&resolved);
                        tray::update_tooltip(window.app_handle(), &resolved);
                    })
                    .on_navigation(move |url| {
                        let port = nav_port.load(Ordering::Acquire);
                        if welcome(url) || is_room_url(url, port) {
                            return true;
                        }
                        if is_external_http_url(url, port) {
                            let target = url.as_str().to_owned();
                            std::thread::spawn(move || {
                                if let Err(err) = tray::open_url_in_browser(&target) {
                                    eprintln!("Agent Hub could not open external link: {err}");
                                }
                            });
                        }
                        false
                    })
                    .on_new_window(move |url, _| {
                        let port = new_win_port.load(Ordering::Acquire);
                        let is_api_room_url = is_room_url(&url, port) && url.path().starts_with("/api/");
                        if !is_api_room_url && (is_external_http_url(&url, port) || is_room_url(&url, port)) {
                            let target = url.as_str().to_owned();
                            std::thread::spawn(move || {
                                if let Err(err) = tray::open_url_in_browser(&target) {
                                    eprintln!("Agent Hub could not open link in browser: {err}");
                                }
                            });
                        }
                        NewWindowResponse::Deny
                    })
                    .on_page_load(move |window, page| {
                        if page.event() != PageLoadEvent::Finished {
                            return;
                        }
                        let app_handle = window.app_handle().clone();
                        let url = page.url();
                        if welcome(url) {
                            let mut should_restart = false;
                            if let Some(state) = app_handle.try_state::<DesktopState>() {
                                if let Ok(mut guard) = state.welcome_url.lock() {
                                    if guard.is_none() {
                                        let mut base = url.clone();
                                        base.set_query(None);
                                        base.set_fragment(None);
                                        *guard = Some(base);
                                    }
                                }
                                if !is_welcome_switch_mode(url) {
                                    should_restart =
                                        state.pending_restart.swap(false, Ordering::AcqRel);
                                }
                            }
                            if is_welcome_switch_mode(url) {
                                reveal_main_window(&app_handle);
                                return;
                            }
                            start_connect_worker(app_handle, window, should_restart);
                            return;
                        }
                        let port = app_handle
                            .try_state::<DesktopState>()
                            .map(|s| s.current_port.load(Ordering::Acquire))
                            .unwrap_or(0);
                        if is_room_url(url, port) {
                            reveal_main_window(&app_handle);
                        }
                    });

            if sandbox {
                builder = builder
                    .data_directory(local_data_dir.join("sandbox-webview"))
                    .incognito(true);
            }
            // UI automation exercises the real window without interrupting the user's desktop.
            if offscreen {
                builder = builder.focused(false).skip_taskbar(true);
            }

            let window = builder.build()?;

            if offscreen {
                window.set_position(PhysicalPosition::new(-30_000, -30_000))?;
                if window.outer_position()?.x >= -10_000 {
                    return Err("Could not position the QA window off-screen".into());
                }
                window.show()?;
            } else {
                // Restore persisted window geometry while hidden so the window never jumps on screen.
                if let Some(saved) = WindowState::load(&config) {
                    let monitors: Vec<MonitorBounds> = window
                        .available_monitors()
                        .unwrap_or_default()
                        .into_iter()
                        .map(|m| {
                            let pos = m.position();
                            let size = m.size();
                            MonitorBounds {
                                x: pos.x,
                                y: pos.y,
                                width: size.width,
                                height: size.height,
                            }
                        })
                        .collect();
                    if let Some(resolved) = saved.resolve_for_monitors(&monitors) {
                        let _ =
                            window.set_size(PhysicalSize::new(resolved.width, resolved.height));
                        let _ =
                            window.set_position(PhysicalPosition::new(resolved.x, resolved.y));
                        initial_maximized.store(resolved.maximized, Ordering::Release);
                        if let Ok(mut guard) = normal_bounds.lock() {
                            *guard = Some(WindowState {
                                maximized: false,
                                ..resolved
                            });
                        }
                    }
                }

                // Safety reveal timeout ensures the window can never stay permanently hidden.
                let safety_app = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(REVEAL_SAFETY_TIMEOUT);
                    reveal_main_window(&safety_app);
                });
            }

            let win_for_events = window.clone();
            let app_for_events = app.handle().clone();
            window.on_window_event(move |event| {
                let Some(state) = app_for_events.try_state::<DesktopState>() else {
                    return;
                };
                match event {
                    WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                        capture_window_state(&win_for_events, &state);
                    }
                    WindowEvent::CloseRequested { api, .. } => {
                        capture_window_state(&win_for_events, &state);
                        if let Some(persister) = &state.persister {
                            persister.flush();
                        }
                        if !state.offscreen
                            && !state.quitting.load(Ordering::Acquire)
                            && state.close_to_tray.load(Ordering::Acquire)
                        {
                            api.prevent_close();
                            let _ = win_for_events.hide();
                        }
                    }
                    WindowEvent::Destroyed => {
                        if let Some(persister) = &state.persister {
                            persister.flush();
                        }
                    }
                    _ => {}
                }
            });

            if let Err(error) = tray::install(
                app.handle(),
                label,
                current_port,
                sandbox,
                offscreen,
                handle_tray_action,
            ) {
                eprintln!("Agent Hub notification area unavailable: {error}");
            }
            Ok(())
        })
        .run(context)
        .expect("Agent Hub could not open its window");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_unread_document_titles_for_window_and_sandbox() {
        assert_eq!(format_window_title("(3) Agent Hub", false), "(3) Agent Hub");
        assert_eq!(format_window_title("Agent Hub", false), "Agent Hub");
        assert_eq!(
            format_window_title("(3) Agent Hub", true),
            "(3) Agent Hub — Sandbox"
        );
        assert_eq!(
            format_window_title("Agent Hub Studio — Sandbox", true),
            "Agent Hub Studio — Sandbox"
        );
        assert_eq!(format_window_title("  \n\t ", false), "Agent Hub Studio");
        assert_eq!(format_window_title("", true), "Agent Hub Studio — Sandbox");
        assert_eq!(
            format_window_title("(2)\nAgent\tHub", false),
            "(2) Agent Hub"
        );
        let long = format!("(9) {}", "a".repeat(200));
        assert_eq!(format_window_title(&long, false).chars().count(), 120);
    }

    #[test]
    fn detects_welcome_room_and_external_urls_accurately() {
        let ok = tauri::Url::parse("tauri://localhost/index.html").unwrap();
        let ok_http = tauri::Url::parse("http://tauri.localhost/index.html?switch=1").unwrap();
        let room = tauri::Url::parse("http://127.0.0.1:18790/?desktop=1").unwrap();
        let other_local = tauri::Url::parse("http://127.0.0.1:3000/preview").unwrap();
        let external = tauri::Url::parse("https://github.com/agent-hub/agent-hub").unwrap();
        let cred = tauri::Url::parse("https://user:pass@example.com/").unwrap();
        let js = tauri::Url::parse("javascript:alert(1)").unwrap();

        assert!(welcome(&ok));
        assert!(welcome(&ok_http));
        assert!(is_welcome_switch_mode(&ok_http));
        assert!(!is_welcome_switch_mode(&ok));
        assert!(!welcome(&room));

        assert!(is_room_url(&room, 18790));
        assert!(!is_room_url(&room, 18791));
        assert!(!is_room_url(&other_local, 18790));

        assert!(is_external_http_url(&external, 18790));
        assert!(is_external_http_url(&other_local, 18790));
        assert!(!is_external_http_url(&room, 18790));
        assert!(!is_external_http_url(&ok, 18790));
        assert!(!is_external_http_url(&cred, 18790));
        assert!(!is_external_http_url(&js, 18790));
    }

    #[test]
    fn desktop_user_agent_includes_desktop_token_and_version() {
        let ua = desktop_user_agent();
        assert!(ua.contains(&format!("AgentHubDesktop/{}", env!("CARGO_PKG_VERSION"))));
        assert!(ua.starts_with("Mozilla/5.0 "));
    }
}
