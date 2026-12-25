# OpenTune Android (APK Workspace)

This folder holds the scripts and configuration for building and iterating on the **OpenTune Android app** (`com.pant0x.opentune`). No APK releases are published yet — this workspace is for local development and emulator testing first.

## Compatibility
- **Minimum Android**: **Android 8.0 Oreo (`minSdk = 26`)**
- **Target / Compile SDK**: **Android 16 (`targetSdk = 36`, `compileSdk = 36`)**
- **NDK**: `27.2.12479018`
- **Tauri Android project**: `../src-tauri/gen/android`

## Shared 1:1 Codebase & Sync
The Android app reuses the exact same React + TypeScript UI and Rust backend as Windows, Linux, macOS, and Web (`https://opentunex.vercel.app`):
- **Supabase Cloud Sync**: Playlists, liked songs, saved albums, followed artists, merged play history (`recent_v1`), top tracks/artists, user status, pinned playlists, profile layout, and avatar all sync automatically across every device.
- **Playback**: Native Rust audio + DSP (Slowed + Pitch, Speed, Reverb, 10-band EQ) and YouTube/SoundCloud sources.
- **Lyrics**: Synced lyrics with RTL Arabic support and multi-source switcher.

## Local Scripts (Windows PowerShell)
Run from the repo root or inside `android-apk/`:

### 1. Start the Android Emulator (`Pixel_7_Pro`) and run live dev build
```powershell
.\android-apk\run-emulator.ps1
```

### 2. Build a debug or release APK
```powershell
.\android-apk\build-apk.ps1            # debug APK
.\android-apk\build-apk.ps1 -Release   # release APK
```

Built APKs appear under `src-tauri/gen/android/app/build/outputs/apk/`.

## Notes
- Do **not** commit unsigned release APKs or signing keystores to Git.
- Keystore credentials should live strictly in local environment variables.
