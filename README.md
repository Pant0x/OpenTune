<p align="center">
  <img width="112" src="public/icon.png" alt="OpenTune" />
</p>

<h1 align="center">OpenTune</h1>

<p align="center">
  A fast, open-source music client with native audio decoding, real-time synced lyrics, and cross-device cloud sync.<br />
  Available on <b>Windows</b>, <b>macOS</b> (Apple Silicon &amp; Intel), <b>Linux</b>, <b>Android</b>, and the <b>Web</b>.
</p>

<p align="center">
  <a href="https://pant0x.github.io/OpenTune/"><img src="https://img.shields.io/badge/Landing_Page-GitHub_Pages-e55454?style=for-the-badge&logo=github&logoColor=white" alt="Landing Page"></a>
  <a href="https://opentunex.vercel.app/"><img src="https://img.shields.io/badge/Web_App-Launch-000000?style=for-the-badge&logo=vercel&logoColor=white" alt="Web App"></a>
  <a href="https://github.com/Pant0x/OpenTune/releases/latest"><img src="https://img.shields.io/github/v/release/Pant0x/OpenTune?style=for-the-badge&color=ffffff&label=release&labelColor=18181b" alt="Latest Release"></a>
  <a href="https://github.com/Pant0x/OpenTune/releases/latest"><img src="https://img.shields.io/github/downloads/Pant0x/OpenTune/total?style=for-the-badge&color=ffffff&label=downloads&labelColor=18181b" alt="Downloads"></a>
  <a href="https://github.com/Pant0x/OpenTune/blob/main/LICENSE"><img src="https://img.shields.io/github/license/Pant0x/OpenTune?style=for-the-badge&color=ffffff&label=license&labelColor=18181b" alt="License"></a>
  <a href="https://github.com/Pant0x/OpenTune/stargazers"><img src="https://img.shields.io/github/stars/Pant0x/OpenTune?style=for-the-badge&color=ffffff&label=stars&labelColor=18181b" alt="Stars"></a>
</p>

<p align="center">
  <a href="https://pant0x.github.io/OpenTune/"><b>Website &amp; Direct Downloads</b></a> &bull;
  <a href="https://github.com/Pant0x/OpenTune/releases/latest"><b>Latest Release</b></a> &bull;
  <a href="https://opentunex.vercel.app/"><b>Open Web App</b></a> &bull;
  <a href="https://ko-fi.com/pant0x"><b>Support on Ko-fi</b></a>
</p>

> [!IMPORTANT]
> OpenTune is an independent, unofficial open-source project. It is not affiliated with, authorized by, sponsored by, or endorsed by YouTube, Google, Spotify, or any third-party platform.

---

## Highlights

| Feature | Details |
| --- | --- |
| **Cross-Platform** | Native desktop apps for Windows, macOS (Apple Silicon &amp; Intel), and Linux, Android APK (Android 8+), plus a full Web app. |
| **Cross-Device Sync** | Sync your playlists, likes, listening history, profile stats, and friends across desktop, mobile, and web via Supabase. |
| **Native Rust Audio Engine** | Built on `rodio`, `symphonia`, and `libopus` with gapless playback, crossfade, 10-band EQ, reverb, speed/pitch DSP (desktop), and 48 kHz AAudio background playback with media controls (Android). |
| **Smart Home Feed** | Personalized **Top picks**, **For you**, **Albums for you**, **Quick picks**, **Jump back in**, **From Community**, and public **Tuner's Playlists**. |
| **Playlist Importer** | Import playlists by URL from Spotify, YouTube / YouTube Music, SoundCloud, Deezer, Amazon Music, Tidal, Anghami, iTunes, Last.fm, and Yandex. |
| **Synced Lyrics** | Time-synced lyrics with automatic best-source selection and uncensored wording restoration. |
| **Multi-Platform Sharing** | Branded share menu lets you copy or share links for **OpenTune**, **Spotify**, **YouTube**, and **SoundCloud**. |
| **Official Audio Resolution** | Prioritizes official album/single releases over music video clips while still supporting regular videos and podcasts. |
| **Offline Downloads** | Save tracks, albums, and playlists locally for offline listening (Desktop). |
| **Instant Search** | Fast search across songs, albums, artists, playlists, and videos (`Ctrl+Space` on desktop). |
| **Discord Rich Presence** | Live listening status with album art and progress bar (Desktop). |
| **Built-In Auto-Updater** | Checks GitHub Releases automatically, picks the right installer for your OS and CPU architecture (`setup.exe`, `.dmg`, `.AppImage`/`.deb`/`.rpm`, `.apk`), downloads with live progress, and launches the update while keeping your local data and session intact. |

---

## Downloads

Grab the latest build from **[GitHub Releases](https://github.com/Pant0x/OpenTune/releases/latest)**:

| Platform | File | Notes |
| --- | --- | --- |
| **Windows (x64)** | `OpenTune_2.0.7_x64-setup.exe` | Recommended installer (preserves settings &amp; account on update). `.msi` and portable `.exe` are also attached. |
| **macOS (Apple Silicon)** | `OpenTune_2.0.7_aarch64.dmg` | M1 / M2 / M3 / M4 Macs |
| **macOS (Intel)** | `OpenTune_2.0.7_x64.dmg` | x86_64 Macs |
| **Linux (x64)** | `.AppImage`, `.deb`, `.rpm` | Universal AppImage, Debian/Ubuntu `.deb`, Fedora/RHEL `.rpm` |
| **Android (8.0+)** | `OpenTune_2.0.7_arm64.apk` | Background playback, status bar indicator, lock-screen &amp; media controls |
| **Web** | [opentunex.vercel.app](https://opentunex.vercel.app/) | Runs directly in your browser with synced account &amp; library |

### Updating

OpenTune automatically checks for new releases on startup (and anytime under **Settings &rarr; About &rarr; Check for updates**).
- **Windows / macOS / Linux**: Downloads the matching installer for your OS and architecture and launches it directly while keeping all settings, offline data, and your signed-in account.
- **Android**: Detects the newest APK on GitHub Releases and opens the direct download link in your browser.

---

## Development

### Prerequisites

- [Node.js](https://nodejs.org/) 18+ and npm
- [Rust &amp; Cargo](https://rustup.rs/) (desktop &amp; Android builds)
- Platform toolchain: MSVC Build Tools + WebView2 (Windows), Xcode Command Line Tools (macOS), or `webkit2gtk-4.1` + build tools (Linux)

### Commands

```bash
# Install dependencies
npm install

# Run web dev server
npm run dev

# Run desktop app (Tauri)
npm run tauri dev

# Typecheck + run all self-checks
npm run verify

# Build web bundle
npm run build

# Build native desktop installers
npm run tauri build
```

---

## Project Structure

- `src/ui/` — React UI, pages, mobile Now Playing sheet, settings, and design tokens
- `src/datasource/` — Music search, release resolution, artwork, lyrics, and playlist importers
- `src/player/` — Playback controller, queue engine, recommendations, and platform bridges
- `src/internal/` — Auto-updater, caching, logging, and utility modules
- `src-tauri/` — Tauri 2 Rust backend, `rodio`/`symphonia`/`libopus` audio engine, DSP, Discord RPC, and OS integration
- `api/` — Serverless proxy endpoints for the web app

---

## Contributing

1. Fork the repository and create a branch.
2. Make your changes and run `npm run verify`.
3. Open a Pull Request.

See [CLA.md](CLA.md) for contributor licensing details.

---

## Support &amp; License

- Released under the [Apache 2.0 License](LICENSE).
- If you enjoy OpenTune, consider starring the repo or supporting development on [Ko-fi](https://ko-fi.com/pant0x).

---

## Disclaimer

OpenTune interacts with third-party music and metadata services governed by their own terms of service. OpenTune does not host, upload, or claim ownership of any third-party audio, video, artwork, or lyrics. All rights belong to their respective owners.

<p align="center">
  Made by <a href="https://github.com/Pant0x">Pant0x</a>
</p>
