# Release checklist

Everything the app needs before a public GitHub release. The desktop build works
offline without any of this; the online features degrade gracefully when a step is
missing.

## 1. Database (Supabase)

Required once per Supabase project, in this order, in the SQL editor:

1. `supabase/migrations/20260522_opentune_cloud_sync.sql` - cloud library, playlists,
   saves, RLS policies.
2. `supabase/migrations/20260523_opentune_community.sql` - community listening stats
   (`opentune_listening_stats`), `opentune_record_play`,
   `opentune_get_community_top`, `opentune_list_public_playlists`, and the stricter
   public-playlist read policy.

Without the second migration the app still runs, but Top picks falls back to public
playlist content and public playlist owner names come from `profiles` instead of the
RPC. Applying it is what makes Top picks based on real listens.

Then:

- Copy the project URL and **anon** key into `.env` (`VITE_SUPABASE_URL`,
  `VITE_SUPABASE_ANON_KEY`). Never commit `.env`; only `.env.example` is tracked.
- Enable the sign-in providers you want (Email, Google, Discord) in
  Authentication -> Providers, and add your desktop/web redirect URLs.
- The anon key is public by design; the **service_role** key must never appear in the
  app or the repo.

## 2. GitHub repository

- Push the cleaned project folder (`OpenTune - Cleaned/`) as the repository root if
  you want the tidy layout.
- Keep `.env`, `APK/`, `*.exe`, `src-tauri/target/` out of git (already in
  `.gitignore`).
- Add repository secrets if you use CI:
  - `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` for builds.
  - `TAURI_SIGNING_PRIVATE_KEY` + `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if you publish
    signed auto-updates (the updater public key belongs in `tauri.conf.json`).
- Create a release tag (`v2.0.3`) and attach the Windows installer/portable exe.
  The in-app updater reads `https://api.github.com/repos/Pant0x/OpenTune/releases/latest`.

## 3. APIs

| API | Needed for | Key |
| --- | --- | --- |
| YouTube Music (InnerTube) | catalog, search, playback metadata | none |
| YouTube web | video search fallback | none |
| SoundCloud | fallback search / imports | none |
| Spotify public web | playlist imports, covers, credits | optional user-provided client id/secret |
| Supabase | accounts, cloud sync, community, presence | project URL + anon key |
| GitHub Releases | update checks | none |
| Last.fm | scrobbling | optional user key/secret |
| Deezer, Apple Music, Tidal, Amazon, Yandex, Anghami | link imports | none (public pages) |

## 4. Android APK

Not built yet. Requirements:

- Rust Android targets (`aarch64-linux-android`, `armv7-linux-androideabi`,
  `i686-linux-android`, `x86_64-linux-android`).
- Android Studio with the Android SDK and NDK, JDK 17, Gradle.
- `npx tauri android init` once, then `npx tauri android build`.
- A signing keystore for the release APK/AAB (keep it out of git).
- Mobile-specific app work before shipping: responsive layout, Android storage
  paths, foreground-service/background audio, `INTERNET` and Android 13+
  notification permissions, and WebView testing.

## 5. Final desktop build

```powershell
npm run verify
npx tauri build --no-bundle   # portable exe in src-tauri/target/release/opentune.exe
```
