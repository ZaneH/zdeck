//! Explicit theme preferences, independent of decks, packages and transient execution state.
use std::{io::{Read, Write}, path::{Path, PathBuf}, sync::atomic::{AtomicBool, Ordering}};
use serde::{Deserialize, Serialize};
use tokio::sync::{watch, Mutex};
pub use zdeck_schema::theme_package::{ThemePreferences, ThemeChoices, AppAppearance, MAX_THEME_SETTINGS_BYTES};

#[derive(Serialize)]
pub struct ThemeSettingsSnapshot { pub value: ThemePreferences, pub error: Option<String>, pub restored: bool }

pub struct ThemeSettingsState {
    path: Option<PathBuf>,
    mutation: Mutex<()>,
    restore_error: Option<String>,
    restored: AtomicBool,
    changed: watch::Sender<ThemePreferences>,
}
impl Default for ThemeSettingsState { fn default() -> Self { Self::new(None) } }

fn read_bounded<T: serde::de::DeserializeOwned>(path: &Path, max: usize) -> std::io::Result<Option<T>> {
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.len() > max as u64 { return Err(std::io::ErrorKind::InvalidData.into()); }
    let mut bytes = Vec::new();
    file.take(max as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > max { return Err(std::io::ErrorKind::InvalidData.into()); }
    serde_json::from_slice(&bytes).map(Some).map_err(std::io::Error::other)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SavedThemeSettings { value: ThemePreferences, applied: bool }

fn save(path: &Path, value: &ThemePreferences, applied: bool) -> std::io::Result<()> {
    let parent = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    std::fs::create_dir_all(parent)?;
    let mut nonce = [0u8; 16];
    getrandom::fill(&mut nonce).map_err(|_| std::io::Error::other("Random source unavailable"))?;
    let temp = parent.join(format!(".theme-settings.{:x}.tmp", u128::from_le_bytes(nonce)));
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&temp)?;
    let result = (|| {
        file.write_all(&serde_json::to_vec(&SavedThemeSettings { value: value.clone(), applied })?)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&temp, path)?;
        // shortcut: directory sync is best-effort, as in DeckStore; upgrade for power-loss durability.
        if let Ok(dir) = std::fs::File::open(parent) { let _ = dir.sync_all(); }
        Ok(())
    })();
    if result.is_err() { let _ = std::fs::remove_file(&temp); }
    result
}

impl ThemeSettingsState {
    pub fn new(directory: Option<PathBuf>) -> Self {
        let path = directory.as_ref().map(|dir| dir.join("theme-settings.v1.json"));
        let mut migration_error = None;
        let mut authoritative = false;
        let restored = (|| -> std::io::Result<ThemePreferences> {
            let Some(path) = &path else { return Ok(ThemePreferences::default()); };
            if let Some(saved) = read_bounded::<SavedThemeSettings>(path, MAX_THEME_SETTINGS_BYTES)? {
                if !saved.value.valid() { return Err(std::io::ErrorKind::InvalidData.into()); }
                authoritative = saved.applied;
                return Ok(saved.value);
            }
            let mut value = ThemePreferences::default();
            if let Some(tone) = read_bounded::<AppAppearance>(&directory.as_ref().unwrap().join("subway-tone.v1.json"), 32)? {
                let option = match tone { AppAppearance::Light => "light", AppAppearance::Dark => "dark" };
                value.values.insert("builtin:subway".into(), ThemeChoices(std::collections::BTreeMap::from([("appearance".into(), option.into())])));
                // Retain the old file even if migration fails; the next launch can retry.
                if save(path, &value, false).is_err() { migration_error = Some("Theme settings migration could not be saved. The previous choice is still available for retry.".into()); }
            }
            Ok(value)
        })();
        let restore_error = restored.as_ref().err().map(|_| "Saved theme settings could not be loaded. Reapply choices in Theme settings to save them.".into()).or(migration_error);
        let (changed, _) = watch::channel(restored.unwrap_or_default());
        Self { path, mutation: Mutex::new(()), restore_error, restored: AtomicBool::new(authoritative), changed }
    }
    pub fn preferences(&self) -> ThemePreferences { self.changed.borrow().clone() }
    pub fn snapshot(&self) -> ThemeSettingsSnapshot {
        let restored = self.restored.load(Ordering::Acquire);
        ThemeSettingsSnapshot { value: self.preferences(), error: if restored { None } else { self.restore_error.clone() }, restored }
    }
    pub fn subscribe(&self) -> watch::Receiver<ThemePreferences> { self.changed.subscribe() }
    pub async fn set(&self, value: ThemePreferences) -> Result<Option<String>, String> {
        if !value.valid() { return Err("Invalid theme settings.".into()); }
        let _guard = self.mutation.lock().await;
        // Publish current choices even on disk failure, while the caller displays the save error.
        self.changed.send_if_modified(|current| { if *current == value { false } else { *current = value.clone(); true } });
        let path = self.path.clone().ok_or("Theme settings storage is unavailable.")?;
        tokio::task::spawn_blocking(move || save(&path, &value, true)).await
            .map_err(|_| "Theme settings could not be saved.".to_string())?
            .map_err(|_| "Theme settings could not be saved.".to_string())?;
        self.restored.store(true, Ordering::Release);
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn directory() -> PathBuf {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        std::env::temp_dir().join(format!("zdeck-theme-settings-{}-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos(), NEXT.fetch_add(1, Ordering::Relaxed)))
    }
    fn preferences() -> ThemePreferences { serde_json::from_value(serde_json::json!({"values":{"builtin:subway":{"appearance":"match"}},"appAppearance":"dark"})).unwrap() }
    #[tokio::test]
    async fn invalid_and_oversized_settings_cannot_replace_saved_choices() {
        let path = directory();
        let state = ThemeSettingsState::new(Some(path.clone()));
        state.set(preferences()).await.unwrap();
        let mut invalid = preferences();
        invalid.values.insert("bad/url".into(), ThemeChoices::default());
        assert!(state.set(invalid).await.is_err());
        assert_eq!(state.preferences(), preferences());
        assert_eq!(ThemeSettingsState::new(Some(path.clone())).preferences(), preferences());
        let oversized = vec![b' '; MAX_THEME_SETTINGS_BYTES + 1];
        std::fs::write(path.join("theme-settings.v1.json"), &oversized).unwrap();
        assert!(ThemeSettingsState::new(Some(path.clone())).snapshot().error.is_some());
        assert_eq!(std::fs::read(path.join("theme-settings.v1.json")).unwrap(), oversized);
        std::fs::remove_dir_all(path).unwrap();
    }

    #[tokio::test]
    async fn round_trip_notification_and_failure() {
        let path = directory();
        let state = ThemeSettingsState::new(Some(path.clone()));
        let mut updates = state.subscribe();
        state.set(preferences()).await.unwrap();
        updates.changed().await.unwrap();
        assert_eq!(*updates.borrow(), preferences());
        assert_eq!(ThemeSettingsState::new(Some(path.clone())).preferences(), preferences());
        std::fs::write(path.join("theme-settings.v1.json"), b"invalid").unwrap();
        let restored = ThemeSettingsState::new(Some(path.clone()));
        assert!(restored.snapshot().error.is_some());
        assert!(restored.set(preferences()).await.unwrap().is_none());
        assert!(restored.snapshot().error.is_none());
        assert!(ThemeSettingsState::new(Some(path.clone())).snapshot().error.is_none());
        let unavailable = ThemeSettingsState::default();
        assert!(unavailable.set(preferences()).await.is_err());
        assert_eq!(unavailable.preferences(), preferences());
        std::fs::remove_dir_all(path).unwrap();
    }
    #[tokio::test]
    async fn corrupt_legacy_warning_clears_only_after_successful_save() {
        let path = directory();
        let destination = path.join("theme-settings.v1.json");
        std::fs::create_dir_all(&path).unwrap();
        std::fs::write(path.join("subway-tone.v1.json"), b"invalid").unwrap();
        let state = ThemeSettingsState::new(Some(path.clone()));
        let warning = state.snapshot().error;
        assert!(warning.is_some());
        std::fs::create_dir(&destination).unwrap();
        assert!(state.set(preferences()).await.is_err());
        assert_eq!(state.snapshot().error, warning);
        std::fs::remove_dir(&destination).unwrap();
        assert!(state.set(preferences()).await.unwrap().is_none());
        assert!(state.snapshot().error.is_none());
        assert!(ThemeSettingsState::new(Some(path.clone())).snapshot().error.is_none());
        std::fs::remove_dir_all(path).unwrap();
    }
    #[tokio::test]
    async fn migrates_legacy_without_deleting_and_preserves_on_failed_save() {
        let path = directory();
        std::fs::create_dir_all(&path).unwrap();
        std::fs::write(path.join("subway-tone.v1.json"), b"\"dark\"").unwrap();
        let restored = ThemeSettingsState::new(Some(path.clone()));
        assert_eq!(restored.preferences().values["builtin:subway"].0["appearance"], "dark");
        assert!(path.join("subway-tone.v1.json").is_file());
        let reopened = ThemeSettingsState::new(Some(path.clone()));
        assert_eq!(reopened.preferences(), restored.preferences());
        assert!(!restored.snapshot().restored);
        assert!(!reopened.snapshot().restored, "browser migration remains eligible until editor apply, even across a crash/restart");
        reopened.set(preferences()).await.unwrap();
        assert!(reopened.snapshot().restored);
        assert!(ThemeSettingsState::new(Some(path.clone())).snapshot().restored);
        std::fs::remove_file(path.join("theme-settings.v1.json")).unwrap();
        std::fs::create_dir(path.join("theme-settings.v1.json")).unwrap();
        let blocked = ThemeSettingsState::new(Some(path.clone()));
        let warning = blocked.snapshot().error;
        assert!(warning.is_some());
        assert!(blocked.set(preferences()).await.is_err());
        assert_eq!(blocked.snapshot().error, warning);
        std::fs::remove_dir(path.join("theme-settings.v1.json")).unwrap();
        assert!(blocked.set(preferences()).await.unwrap().is_none());
        assert!(blocked.snapshot().error.is_none());
        assert!(path.join("subway-tone.v1.json").is_file());
        assert_eq!(std::fs::read_dir(&path).unwrap().count(), 2);
        std::fs::remove_dir_all(path).unwrap();
    }
}
