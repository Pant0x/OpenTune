use discord_rich_presence::{DiscordIpc, DiscordIpcClient};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

/// Obfuscated default OpenTune Discord Application Client ID.
fn get_default_discord_client_id() -> String {
    if let Some(env_id) = option_env!("DISCORD_RPC_CLIENT_ID") {
        let trimmed = env_id.trim();
        if !trimmed.is_empty() && trimmed.chars().all(|c| c.is_ascii_digit()) {
            return trimmed.to_string();
        }
    }
    const ENCODED: &[u8] = &[
        107, 111, 105, 99, 105, 108, 111, 99, 111, 108, 107, 111, 108, 107, 105, 109, 111, 99, 104,
    ];
    ENCODED.iter().map(|&b| (b ^ 0x5A) as char).collect()
}

fn resolve_discord_client_id(custom_id: Option<&str>) -> String {
    if let Some(id) = custom_id {
        let trimmed = id.trim();
        if trimmed.len() >= 15 && trimmed.chars().all(|c| c.is_ascii_digit()) {
            return trimmed.to_string();
        }
    }
    get_default_discord_client_id()
}

/// Asset key for the OpenTune logo uploaded to Discord Developer Portal
/// Upload assets/img/discordlogo-W.png (white version for dark theme) with key "opentune-logo"
const OPENTUNE_LOGO_ASSET_KEY: &str = "opentune-logo";
const OPENTUNE_APP_URL: &str = "https://github.com/Pant0x/OpenTune";

/// How long to wait before retrying a failed connection (milliseconds).
const RECONNECT_DELAY_MS: u64 = 5_000;

/// Maximum number of consecutive reconnection attempts before giving up.
const MAX_RECONNECT_ATTEMPTS: u32 = 10;

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DiscordPresenceData {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub artwork_url: Option<String>,
    pub small_image_url: Option<String>,
    pub song_url: Option<String>,
    pub artist_url: Option<String>,
    pub album_url: Option<String>,
    pub duration: u64,
    pub current_time: u64,
    pub is_playing: bool,
    pub status_display_type: Option<u8>,
    pub show_timestamps: Option<bool>,
    pub button_label: Option<String>,
    pub button_url: Option<String>,
    pub button2_label: Option<String>,
    pub button2_url: Option<String>,
    pub client_id: Option<String>,
}

pub struct DiscordRpcManager {
    client: Arc<Mutex<Option<DiscordIpcClient>>>,
    connected: Arc<Mutex<bool>>,
    active_client_id: Arc<Mutex<String>>,
    reconnect_attempts: Arc<Mutex<u32>>,
    last_presence: Arc<Mutex<Option<DiscordPresenceData>>>,
    paused_at: Arc<Mutex<Option<u64>>>,
    refresh_task_handle: Arc<Mutex<Option<std::thread::JoinHandle<()>>>>,
    shutdown: Arc<Mutex<bool>>,
}

impl DiscordRpcManager {
    pub fn new() -> Self {
        Self {
            client: Arc::new(Mutex::new(None)),
            connected: Arc::new(Mutex::new(false)),
            active_client_id: Arc::new(Mutex::new(get_default_discord_client_id())),
            reconnect_attempts: Arc::new(Mutex::new(0)),
            last_presence: Arc::new(Mutex::new(None)),
            paused_at: Arc::new(Mutex::new(None)),
            refresh_task_handle: Arc::new(Mutex::new(None)),
            shutdown: Arc::new(Mutex::new(false)),
        }
    }

    /// Initialize Discord RPC connection (optionally using a custom Discord Application ID).
    pub fn connect(&self) -> Result<(), String> {
        self.connect_with_client_id(None)
    }

    pub fn connect_with_client_id(&self, custom_id: Option<&str>) -> Result<(), String> {
        let target_id = resolve_discord_client_id(custom_id);
        let mut client_lock = self.client.lock().map_err(|e| e.to_string())?;
        let mut active_id_lock = self.active_client_id.lock().map_err(|e| e.to_string())?;

        if client_lock.is_some() && *active_id_lock == target_id {
            return Ok(());
        }

        // Client ID changed: drop the old connection cleanly so we reconnect as the new app.
        if client_lock.is_some() {
            if let Some(mut old_client) = client_lock.take() {
                let _ = old_client.clear_activity();
                let _ = old_client.close();
            }
            if let Ok(mut connected) = self.connected.lock() {
                *connected = false;
            }
        }

        match DiscordIpcClient::new(&target_id) {
            Ok(mut client) => {
                if let Err(e) = client.connect() {
                    return Err(format!("Failed to connect to Discord: {}", e));
                }
                *client_lock = Some(client);
                *active_id_lock = target_id;
                let mut connected = self.connected.lock().map_err(|e| e.to_string())?;
                *connected = true;
                let mut attempts = self.reconnect_attempts.lock().map_err(|e| e.to_string())?;
                *attempts = 0;
                Ok(())
            }
            Err(e) => Err(format!("Failed to create Discord client: {}", e)),
        }
    }

    /// Update Discord presence with current track info
    pub fn update_presence(&self, data: DiscordPresenceData) -> Result<(), String> {
        // If not playing, hide activity completely (exactly like Spotify)
        if !data.is_playing {
            // Keep the latest position so resuming (and any seek made while paused) starts
            // from where playback actually is instead of the last playing snapshot.
            if let Ok(mut last) = self.last_presence.lock() {
                *last = Some(data.clone());
            }
            if let Ok(mut paused) = self.paused_at.lock() {
                if paused.is_none() {
                    *paused = Some(
                        SystemTime::now()
                            .duration_since(UNIX_EPOCH)
                            .unwrap_or_default()
                            .as_millis() as u64,
                    );
                }
            }
            return self.clear_presence_keep_last();
        }

        // Store the latest presence for reconnection/retry purposes
        {
            let mut last = self.last_presence.lock().map_err(|e| e.to_string())?;
            *last = Some(data.clone());
        }

        let target_id = resolve_discord_client_id(data.client_id.as_deref());
        let needs_reconnect = {
            let connected = *self.connected.lock().map_err(|e| e.to_string())?;
            let current_id = self.active_client_id.lock().map_err(|e| e.to_string())?.clone();
            !connected || current_id != target_id
        };

        if needs_reconnect {
            if let Err(e) = self.connect_with_client_id(data.client_id.as_deref()) {
                eprintln!("[Discord RPC] Failed to connect/reconnect: {}", e);
                return Ok(()); // Silent failure - Discord might not be running
            }
        }

        let mut client_lock = self.client.lock().map_err(|e| e.to_string())?;

        let client = client_lock
            .as_mut()
            .ok_or("Discord client not initialized")?;

        // Calculate progress timestamps
        let elapsed = data.current_time;
        let duration = data.duration;

        let state_str = data.artist.clone();

        let artwork_image = data.artwork_url.clone();
        let artwork_key = artwork_image.as_deref().unwrap_or(OPENTUNE_LOGO_ASSET_KEY);
        let has_artist_avatar = data
            .small_image_url
            .as_deref()
            .is_some_and(|url| !url.trim().is_empty());
        let small_image_key = data
            .small_image_url
            .as_deref()
            .filter(|url| !url.trim().is_empty())
            .unwrap_or(OPENTUNE_LOGO_ASSET_KEY);

        let now_secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;
        let start_ts = now_secs - elapsed as i64;
        let end_ts = start_ts + duration as i64;

        let mut assets_map = serde_json::Map::new();
        assets_map.insert("large_image".to_string(), json!(artwork_key));
        if !data.album.is_empty() {
            assets_map.insert("large_text".to_string(), json!(data.album));
        }
        if let Some(large_url) = data.album_url.as_deref().or(data.song_url.as_deref()) {
            if large_url.starts_with("https://") {
                assets_map.insert("large_url".to_string(), json!(large_url));
            }
        }
        assets_map.insert("small_image".to_string(), json!(small_image_key));
        if has_artist_avatar && !data.artist.trim().is_empty() {
            assets_map.insert("small_text".to_string(), json!(data.artist));
            if let Some(artist_url) = data.artist_url.as_deref().filter(|u| u.starts_with("https://")) {
                assets_map.insert("small_url".to_string(), json!(artist_url));
            }
        } else {
            assets_map.insert("small_text".to_string(), json!("OpenTune"));
            assets_map.insert("small_url".to_string(), json!(OPENTUNE_APP_URL));
        }

        // status_display_type = 1 displays "Listening to <Artist>" (state) in profile header & member list.
        // Fall back to 0 ("Listening to OpenTune") if artist is empty or caller requested 0.
        let requested_display = data.status_display_type.unwrap_or(1);
        let status_display_type = if requested_display == 1 && state_str.trim().is_empty() {
            0
        } else {
            requested_display.min(2)
        };

        let mut activity = json!({
            "name": "OpenTune",
            "type": 2, // LISTENING
            "status_display_type": status_display_type,
            "details": data.title,
            "state": state_str,
            "assets": assets_map,
        });

        if let Some(song_url) = data.song_url.as_deref() {
            if song_url.starts_with("https://") {
                activity["details_url"] = json!(song_url);
            }
        }
        if let Some(artist_url) = data.artist_url.as_deref() {
            if artist_url.starts_with("https://") {
                activity["state_url"] = json!(artist_url);
            }
        }

        // Timestamps only while playing - Discord runs its own clock
        if data.show_timestamps.unwrap_or(true) && duration > 0 && data.is_playing {
            activity["timestamps"] = json!({
                "start": start_ts,
                "end": end_ts,
            });
        }

        let mut buttons: Vec<serde_json::Value> = Vec::new();
        for (label, url) in [
            (data.button_label.as_deref(), data.button_url.as_deref()),
            (data.button2_label.as_deref(), data.button2_url.as_deref()),
        ] {
            if let (Some(label), Some(url)) = (label, url) {
                let clean_label = label.trim();
                if !clean_label.is_empty() && url.starts_with("https://") && buttons.len() < 2 {
                    buttons.push(json!({ "label": clean_label, "url": url }));
                }
            }
        }
        if !buttons.is_empty() {
            activity["buttons"] = json!(buttons);
        }

        let payload = json!({
            "cmd": "SET_ACTIVITY",
            "args": {
                "pid": std::process::id(),
                "activity": activity,
            },
            "nonce": format!("opentune-{}-{}", std::process::id(), start_ts),
        });

        if let Err(e) = client.send(payload, 1) {
            eprintln!("[Discord RPC] Failed to set activity: {}", e);
            *client_lock = None;
            if let Ok(mut connected) = self.connected.lock() {
                *connected = false;
            }
            // Schedule reconnection attempt
            self.schedule_reconnect();
        }

        Ok(())
    }

    /// Clear presence (show idle)
    pub fn clear_presence(&self) -> Result<(), String> {
        self.clear_presence_keep_last()?;
        if let Ok(mut last) = self.last_presence.lock() {
            *last = None;
        }
        if let Ok(mut paused) = self.paused_at.lock() {
            *paused = None;
        }
        Ok(())
    }

    /// Clears the visible activity but keeps `last_presence` for a later resume.
    fn clear_presence_keep_last(&self) -> Result<(), String> {
        if !*self.connected.lock().map_err(|e| e.to_string())? {
            return Ok(());
        }

        let mut client_lock = self.client.lock().map_err(|e| e.to_string())?;
        let client = client_lock
            .as_mut()
            .ok_or("Discord client not initialized")?;

        if let Err(e) = client.clear_activity() {
            eprintln!("[Discord RPC] Failed to clear activity: {}", e);
            *client_lock = None;
            if let Ok(mut connected) = self.connected.lock() {
                *connected = false;
            }
        }

        Ok(())
    }

    /// Pause presence - clears activity so it disappears like Spotify, but keeps last_presence for resume
    pub fn pause_presence(&self) -> Result<(), String> {
        if let Ok(mut paused) = self.paused_at.lock() {
            if paused.is_none() {
                *paused = Some(now_millis());
            }
        }
        self.clear_presence_keep_last()
    }

    /// Resume presence - restores the activity with the elapsed pause added to the position,
    /// so Discord's progress bar continues from where playback actually is.
    pub fn resume_presence(&self) -> Result<(), String> {
        let last = {
            let last_lock = self.last_presence.lock().map_err(|e| e.to_string())?;
            last_lock.clone()
        };
        let paused_for_secs = {
            let mut paused = self.paused_at.lock().map_err(|e| e.to_string())?;
            paused.take().map(|at| now_millis().saturating_sub(at) / 1000).unwrap_or(0)
        };

        if let Some(mut data) = last {
            data.is_playing = true;
            if paused_for_secs > 0 {
                let target = data.current_time.saturating_add(paused_for_secs);
                data.current_time = if data.duration > 0 { target.min(data.duration) } else { target };
            }
            self.update_presence(data)
        } else {
            Ok(())
        }
    }

    /// Schedule a reconnection attempt with exponential backoff
    fn schedule_reconnect(&self) {
        let mut attempts = match self.reconnect_attempts.lock() {
            Ok(lock) => lock,
            Err(_) => return,
        };

        if *attempts >= MAX_RECONNECT_ATTEMPTS {
            eprintln!("[Discord RPC] Max reconnection attempts reached, giving up");
            return;
        }

        *attempts += 1;
        let attempt = *attempts;
        let delay = RECONNECT_DELAY_MS * (2u64.saturating_pow(attempt.saturating_sub(1)));

        let client = self.client.clone();
        let connected = self.connected.clone();
        let active_client_id = self.active_client_id.clone();
        let reconnect_attempts = self.reconnect_attempts.clone();
        let last_presence = self.last_presence.clone();
        let shutdown = self.shutdown.clone();

        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(delay));

            // Check if shutdown was requested
            if *shutdown.lock().unwrap_or_else(|_| panic!("shutdown lock poisoned")) {
                return;
            }

            eprintln!("[Discord RPC] Attempting reconnection (attempt {})", attempt);

            let custom_id = last_presence
                .lock()
                .ok()
                .and_then(|l| l.as_ref().and_then(|p| p.client_id.clone()));
            let target_id = resolve_discord_client_id(custom_id.as_deref());

            let mut client_lock = match client.lock() {
                Ok(lock) => lock,
                Err(_) => return,
            };

            match DiscordIpcClient::new(&target_id) {
                Ok(mut new_client) => {
                    if let Err(e) = new_client.connect() {
                        eprintln!("[Discord RPC] Reconnection failed: {}", e);
                        if let Ok(mut attempts) = reconnect_attempts.lock() {
                            *attempts = attempt; // Keep current attempt count
                        }
                        return;
                    }

                    *client_lock = Some(new_client);
                    if let Ok(mut active) = active_client_id.lock() {
                        *active = target_id;
                    }
                    if let Ok(mut conn) = connected.lock() {
                        *conn = true;
                    }
                    if let Ok(mut attempts) = reconnect_attempts.lock() {
                        *attempts = 0;
                    }

                    eprintln!("[Discord RPC] Reconnection successful");

                    // Re-send last known presence
                    if let Ok(last_lock) = last_presence.lock() {
                        if let Some(presence) = last_lock.as_ref() {
                            let temp_manager = DiscordRpcManager {
                                client: client.clone(),
                                connected: connected.clone(),
                                active_client_id: active_client_id.clone(),
                                reconnect_attempts: reconnect_attempts.clone(),
                                last_presence: last_presence.clone(),
                                paused_at: Arc::new(Mutex::new(None)),
                                refresh_task_handle: Arc::new(Mutex::new(None)),
                                shutdown: shutdown.clone(),
                            };
                            let _ = temp_manager.update_presence(presence.clone());
                        }
                    }
                }
                Err(e) => {
                    eprintln!("[Discord RPC] Failed to create client for reconnection: {}", e);
                    if let Ok(mut attempts) = reconnect_attempts.lock() {
                        *attempts = attempt;
                    }
                }
            }
        });
    }

    /// Discord manages its own internal clock accurately between start and end timestamps.
    /// Resending static current_time snapshots caused Discord playback progress to continuously reset.
    pub fn start_periodic_refresh(&self) {
        // No-op: activity timestamps are pushed on play, seek, and track change directly from frontend.
    }

    /// Stop periodic refresh
    pub fn stop_periodic_refresh(&self) {
        if let Ok(mut handle_lock) = self.refresh_task_handle.lock() {
            if let Some(handle) = handle_lock.take() {
                let _ = handle.join();
            }
        }
    }

    /// Shutdown - clean up all resources
    pub fn shutdown(&self) {
        if let Ok(mut flag) = self.shutdown.lock() {
            *flag = true;
        }
        self.stop_periodic_refresh();
        let _ = self.clear_presence();
        let _ = self.client.lock().map(|mut c| c.take());
        *self.connected.lock().unwrap_or_else(|_| panic!("connected lock poisoned")) = false;
    }
}

impl Default for DiscordRpcManager {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for DiscordRpcManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_discord_rpc_manager_creation() {
        let manager = DiscordRpcManager::new();
        assert!(!*manager.connected.lock().unwrap());
    }

    #[test]
    fn test_resolve_custom_client_id() {
        assert_eq!(
            resolve_discord_client_id(Some("123456789012345678")),
            "123456789012345678"
        );
        assert_eq!(
            resolve_discord_client_id(Some("invalid")),
            get_default_discord_client_id()
        );
    }
}
