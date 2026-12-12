use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::mpsc,
    time::{Duration, Instant},
};

pub const DEFAULT_WINDOW_WIDTH: u32 = 1180;
pub const DEFAULT_WINDOW_HEIGHT: u32 = 790;
pub const MIN_WINDOW_WIDTH: u32 = 720;
pub const MIN_WINDOW_HEIGHT: u32 = 520;
pub const MAX_WINDOW_DIM: u32 = 16_384;
pub const WINDOW_STATE_FILE: &str = "window-state.json";

const SAVE_DEBOUNCE: Duration = Duration::from_millis(350);

fn default_close_to_tray() -> bool {
    true
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Settings {
    pub port: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub directory: Option<PathBuf>,
    #[serde(default = "default_close_to_tray")]
    pub close_to_tray: bool,
}

impl Settings {
    pub fn config_file_name(sandbox: bool) -> &'static str {
        if sandbox {
            "sandbox.json"
        } else {
            "connection.json"
        }
    }

    pub fn default_port(sandbox: bool) -> u16 {
        if sandbox {
            18793
        } else {
            18792
        }
    }

    pub fn validate(&self, sandbox: bool) -> Result<(), &'static str> {
        if self.port == 0
            || (sandbox && matches!(self.port, 18790 | 18792))
            || self.directory.as_ref().is_some_and(|p| !p.is_absolute())
        {
            return Err("Check the port and absolute room directory in the connection file.");
        }
        Ok(())
    }

    pub fn load(dir: &Path, sandbox: bool) -> Result<Self, &'static str> {
        let name = Self::config_file_name(sandbox);
        let settings: Self = match fs::read(dir.join(name)) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|_| "The room connection file is invalid.")?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Self {
                port: Self::default_port(sandbox),
                directory: None,
                close_to_tray: true,
            },
            Err(_) => return Err("The room connection file could not be read."),
        };
        settings.validate(sandbox)?;
        Ok(settings)
    }

    pub fn save(&self, dir: &Path, sandbox: bool) -> Result<(), &'static str> {
        self.validate(sandbox)?;
        let path = dir.join(Self::config_file_name(sandbox));
        atomic_write_json(dir, &path, self)
            .map_err(|_| "Could not save the room connection settings.")
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct WindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MonitorBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl WindowState {
    pub fn is_valid_size(&self) -> bool {
        self.width >= MIN_WINDOW_WIDTH
            && self.height >= MIN_WINDOW_HEIGHT
            && self.width <= MAX_WINDOW_DIM
            && self.height <= MAX_WINDOW_DIM
    }

    pub fn load(dir: &Path) -> Option<Self> {
        let bytes = fs::read(dir.join(WINDOW_STATE_FILE)).ok()?;
        let state: Self = serde_json::from_slice(&bytes).ok()?;
        state.is_valid_size().then_some(state)
    }

    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        if !self.is_valid_size() {
            return Ok(());
        }
        let path = dir.join(WINDOW_STATE_FILE);
        atomic_write_json(dir, &path, self)
    }

    /// Validates saved window geometry against available displays.
    /// If the saved coordinates are visible on any monitor, preserves them.
    /// Otherwise recenters onto the primary monitor with clamped sensible bounds.
    pub fn resolve_for_monitors(&self, monitors: &[MonitorBounds]) -> Option<Self> {
        if !self.is_valid_size() {
            return None;
        }
        if monitors.is_empty() {
            return (self.x > -10_000 && self.y > -10_000).then_some(*self);
        }
        let win_left = i64::from(self.x);
        let win_top = i64::from(self.y);
        let win_right = win_left + i64::from(self.width);
        let win_bottom = win_top + i64::from(self.height);
        let min_visible_w = i64::from((self.width / 4).clamp(100, 200));
        let min_visible_h = i64::from((self.height / 4).clamp(48, 120));

        let visible = monitors.iter().any(|m| {
            let mon_left = i64::from(m.x);
            let mon_top = i64::from(m.y);
            let mon_right = mon_left + i64::from(m.width);
            let mon_bottom = mon_top + i64::from(m.height);
            let overlap_w = win_right.min(mon_right) - win_left.max(mon_left);
            let overlap_h = win_bottom.min(mon_bottom) - win_top.max(mon_top);
            let titlebar_reachable = win_top >= mon_top - 24 && win_top <= mon_bottom - 48;
            overlap_w >= min_visible_w && overlap_h >= min_visible_h && titlebar_reachable
        });

        if visible {
            return Some(*self);
        }

        let primary = monitors[0];
        if primary.width < 320 || primary.height < 240 {
            return None;
        }
        let width = self
            .width
            .min(primary.width)
            .max(MIN_WINDOW_WIDTH.min(primary.width));
        let height = self
            .height
            .min(primary.height)
            .max(MIN_WINDOW_HEIGHT.min(primary.height));
        let x = primary.x + ((primary.width.saturating_sub(width)) / 2) as i32;
        let y = primary.y + ((primary.height.saturating_sub(height)) / 2) as i32;
        Some(Self {
            x,
            y,
            width,
            height,
            maximized: self.maximized,
        })
    }
}

enum PersistCommand {
    Update(WindowState),
    Flush(mpsc::SyncSender<()>),
}

#[derive(Clone)]
pub struct WindowStatePersister {
    tx: mpsc::Sender<PersistCommand>,
}

impl WindowStatePersister {
    pub fn spawn(dir: PathBuf) -> Self {
        let (tx, rx) = mpsc::channel::<PersistCommand>();
        std::thread::spawn(move || {
            let mut pending: Option<WindowState> = None;
            let mut deadline: Option<Instant> = None;
            loop {
                let next = match deadline {
                    Some(target) => {
                        let wait = target.saturating_duration_since(Instant::now());
                        match rx.recv_timeout(wait) {
                            Ok(cmd) => Some(cmd),
                            Err(mpsc::RecvTimeoutError::Timeout) => {
                                if let Some(state) = pending.take() {
                                    let _ = state.save(&dir);
                                }
                                deadline = None;
                                continue;
                            }
                            Err(mpsc::RecvTimeoutError::Disconnected) => None,
                        }
                    }
                    None => rx.recv().ok(),
                };
                match next {
                    Some(PersistCommand::Update(state)) => {
                        pending = Some(state);
                        deadline = Some(Instant::now() + SAVE_DEBOUNCE);
                    }
                    Some(PersistCommand::Flush(ack)) => {
                        if let Some(state) = pending.take() {
                            let _ = state.save(&dir);
                        }
                        deadline = None;
                        let _ = ack.send(());
                    }
                    None => {
                        if let Some(state) = pending.take() {
                            let _ = state.save(&dir);
                        }
                        break;
                    }
                }
            }
        });
        Self { tx }
    }

    pub fn schedule(&self, state: WindowState) {
        if state.is_valid_size() {
            let _ = self.tx.send(PersistCommand::Update(state));
        }
    }

    pub fn flush(&self) {
        let (ack_tx, ack_rx) = mpsc::sync_channel(1);
        if self.tx.send(PersistCommand::Flush(ack_tx)).is_ok() {
            let _ = ack_rx.recv_timeout(Duration::from_secs(1));
        }
    }
}

fn atomic_write_json<T: Serialize>(dir: &Path, path: &Path, value: &T) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer_pretty(file.as_file_mut(), value)?;
    file.persist(path).map_err(|err| err.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_default_close_to_tray_true_and_roundtrips() {
        let dir = tempfile::tempdir().unwrap();
        let default_settings = Settings::load(dir.path(), false).unwrap();
        assert_eq!(default_settings.port, 18792);
        assert!(default_settings.directory.is_none());
        assert!(default_settings.close_to_tray);

        let sandbox_defaults = Settings::load(dir.path(), true).unwrap();
        assert_eq!(sandbox_defaults.port, 18793);
        assert!(sandbox_defaults.close_to_tray);

        // Legacy connection.json without close_to_tray defaults to true.
        fs::write(dir.path().join("connection.json"), r#"{"port": 18888}"#).unwrap();
        let legacy = Settings::load(dir.path(), false).unwrap();
        assert_eq!(legacy.port, 18888);
        assert!(legacy.close_to_tray);

        // Saving explicit close_to_tray: false persists cleanly.
        let custom = Settings {
            port: 18999,
            directory: None,
            close_to_tray: false,
        };
        custom.save(dir.path(), false).unwrap();
        let reloaded = Settings::load(dir.path(), false).unwrap();
        assert_eq!(reloaded, custom);
    }

    #[test]
    fn settings_rejects_invalid_port_sandbox_collision_and_relative_directory() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("connection.json"), r#"{"port": 0}"#).unwrap();
        assert!(Settings::load(dir.path(), false).is_err());

        fs::write(dir.path().join("sandbox.json"), r#"{"port": 18792}"#).unwrap();
        assert!(Settings::load(dir.path(), true).is_err());

        fs::write(
            dir.path().join("connection.json"),
            r#"{"port": 18792, "directory": "relative/path"}"#,
        )
        .unwrap();
        assert!(Settings::load(dir.path(), false).is_err());
    }

    #[test]
    fn window_state_validates_minimum_size_and_monitor_visibility() {
        let primary = MonitorBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        let secondary = MonitorBounds {
            x: 1920,
            y: 0,
            width: 2560,
            height: 1440,
        };

        // Too small is rejected.
        let tiny = WindowState {
            x: 100,
            y: 100,
            width: 640,
            height: 480,
            maximized: false,
        };
        assert!(!tiny.is_valid_size());
        assert!(tiny.resolve_for_monitors(&[primary]).is_none());

        // Valid window on secondary monitor stays put when monitor is connected.
        let on_second = WindowState {
            x: 2100,
            y: 120,
            width: 1200,
            height: 820,
            maximized: false,
        };
        assert_eq!(
            on_second.resolve_for_monitors(&[primary, secondary]),
            Some(on_second)
        );

        // When secondary monitor is unplugged, window recenters onto primary monitor.
        let recentered = on_second.resolve_for_monitors(&[primary]).unwrap();
        assert_eq!(recentered.width, 1200);
        assert_eq!(recentered.height, 820);
        assert_eq!(recentered.x, 360);
        assert_eq!(recentered.y, 130);

        // Off-screen negative titlebar above screen also recovers to primary.
        let off_top = WindowState {
            x: 200,
            y: -500,
            width: 1000,
            height: 700,
            maximized: true,
        };
        let recovered = off_top.resolve_for_monitors(&[primary]).unwrap();
        assert_eq!(recovered.x, 460);
        assert_eq!(recovered.y, 190);
        assert!(recovered.maximized);
    }

    #[test]
    fn window_state_persister_flushes_to_disk() {
        let dir = tempfile::tempdir().unwrap();
        let persister = WindowStatePersister::spawn(dir.path().to_path_buf());
        let state = WindowState {
            x: 140,
            y: 90,
            width: 1280,
            height: 840,
            maximized: false,
        };
        persister.schedule(state);
        persister.flush();
        assert_eq!(WindowState::load(dir.path()), Some(state));
    }
}
