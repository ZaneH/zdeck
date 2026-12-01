//! Resolved built-in Subway tone, cached independently of decks and theme packages.
use std::{io::{Read, Write}, path::PathBuf};
use serde::{Deserialize, Serialize};
use tokio::sync::{watch, Mutex};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SubwayTone {
    #[default]
    Light,
    Dark,
}

pub struct SubwayToneState {
    path: Option<PathBuf>,
    mutation: Mutex<()>,
    restore_error: Mutex<Option<String>>,
    changed: watch::Sender<SubwayTone>,
}

impl Default for SubwayToneState {
    fn default() -> Self { Self::new(None) }
}

impl SubwayToneState {
    pub fn new(directory: Option<PathBuf>) -> Self {
        let path = directory.map(|dir| dir.join("subway-tone.v1.json"));
        // This is only a resolved cache. The editor reapplies the user's preference on launch.
        let restored = path.as_ref().map(|path| -> std::io::Result<SubwayTone> {
            let file = match std::fs::File::open(path) {
                Ok(file) => file,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(SubwayTone::Light),
                Err(error) => return Err(error),
            };
            let metadata = file.metadata()?;
            if !metadata.is_file() || metadata.len() > 32 {
                return Err(std::io::ErrorKind::InvalidData.into());
            }
            let mut bytes = Vec::new();
            file.take(33).read_to_end(&mut bytes)?;
            serde_json::from_slice(&bytes).map_err(std::io::Error::other)
        }).unwrap_or(Ok(SubwayTone::Light));
        let restore_error = restored.as_ref().err().map(|_| "Saved phone appearance could not be loaded. The current appearance has been reapplied.".into());
        let (changed, _) = watch::channel(restored.unwrap_or_default());
        Self { path, mutation: Mutex::new(()), restore_error: Mutex::new(restore_error), changed }
    }

    pub fn tone(&self) -> SubwayTone { *self.changed.borrow() }
    pub fn subscribe(&self) -> watch::Receiver<SubwayTone> { self.changed.subscribe() }

    pub async fn set(&self, tone: SubwayTone) -> Result<Option<String>, String> {
        let _guard = self.mutation.lock().await;
        // Publish even if persistence fails; the command reports the failure to Settings.
        self.changed.send_if_modified(|current| {
            if *current == tone { return false; }
            *current = tone;
            true
        });
        let path = self.path.clone().ok_or("Phone appearance storage is unavailable.")?;
        tokio::task::spawn_blocking(move || -> std::io::Result<()> {
            let parent = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
            std::fs::create_dir_all(parent)?;
            let mut nonce = [0u8; 16];
            getrandom::fill(&mut nonce).map_err(|_| std::io::Error::other("Random source unavailable"))?;
            let temp = parent.join(format!(".subway-tone.{:x}.tmp", u128::from_le_bytes(nonce)));
            let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&temp)?;
            let result = (|| {
                file.write_all(serde_json::to_string(&tone)?.as_bytes())?;
                file.sync_all()?;
                drop(file);
                std::fs::rename(&temp, &path)?;
                // shortcut: directory sync is best-effort, as in DeckStore; upgrade for power-loss durability.
                if let Ok(dir) = std::fs::File::open(parent) { let _ = dir.sync_all(); }
                Ok(())
            })();
            if result.is_err() { let _ = std::fs::remove_file(&temp); }
            result
        }).await.map_err(|_| "Phone appearance could not be saved.".to_string())?
            .map_err(|_| "Phone appearance could not be saved.".to_string())?;
        Ok(self.restore_error.lock().await.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn tone_round_trip_and_live_notification_without_a_deck_change() {
        let path = std::env::temp_dir().join(format!("zdeck-tone-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let state = SubwayToneState::new(Some(path.clone()));
        assert_eq!(state.tone(), SubwayTone::Light);
        let mut updates = state.subscribe();
        state.set(SubwayTone::Dark).await.unwrap();
        updates.changed().await.unwrap();
        assert_eq!(*updates.borrow(), SubwayTone::Dark);
        assert_eq!(SubwayToneState::new(Some(path.clone())).tone(), SubwayTone::Dark);
        std::fs::write(path.join("subway-tone.v1.json"), b"invalid").unwrap();
        let recovered = SubwayToneState::new(Some(path.clone()));
        assert_eq!(recovered.tone(), SubwayTone::Light);
        assert!(recovered.set(SubwayTone::Dark).await.unwrap().is_some());
        assert_eq!(SubwayToneState::new(Some(path.clone())).tone(), SubwayTone::Dark);
        std::fs::remove_dir_all(path).unwrap();
    }

    #[tokio::test]
    async fn persistence_failure_is_reported_but_does_not_block_live_tone() {
        let state = SubwayToneState::default();
        assert!(state.set(SubwayTone::Dark).await.is_err());
        assert_eq!(state.tone(), SubwayTone::Dark);
        let path = std::env::temp_dir().join(format!("zdeck-tone-blocked-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(path.join("subway-tone.v1.json")).unwrap();
        let state = SubwayToneState::new(Some(path.clone()));
        assert!(state.set(SubwayTone::Dark).await.is_err());
        assert_eq!(state.tone(), SubwayTone::Dark);
        assert!(path.join("subway-tone.v1.json").is_dir());
        assert_eq!(std::fs::read_dir(&path).unwrap().count(), 1, "Failed writes leave no temporary file");
        std::fs::remove_dir_all(path).unwrap();
    }
}
