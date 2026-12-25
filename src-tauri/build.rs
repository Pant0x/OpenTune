fn main() {
    // Cargo does not track the icon, so regenerating it (`tauri icon`) leaves the old one
    // embedded in the exe until something else forces a relink. Declaring it here means a
    // new icon is picked up on the next build instead of needing `cargo clean -p`.
    println!("cargo:rerun-if-changed=icons/icon.ico");

    // Android 8.0 (API 26) provides libaaudio.so required by rodio/cpal.
    // Tauri's Android linker defaults to API 24, so point ld.lld at the NDK API 26 sysroot lib dir.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        let arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
        let triple = match arch.as_str() {
            "aarch64" => Some("aarch64-linux-android"),
            "arm" => Some("arm-linux-androideabi"),
            "x86_64" => Some("x86_64-linux-android"),
            "x86" => Some("i686-linux-android"),
            _ => None,
        };
        if let Some(triple) = triple {
            let ndk_home = std::env::var("NDK_HOME")
                .or_else(|_| std::env::var("ANDROID_NDK_HOME"))
                .ok();
            let host_tag = if cfg!(target_os = "windows") {
                "windows-x86_64"
            } else if cfg!(target_os = "macos") {
                "darwin-x86_64"
            } else {
                "linux-x86_64"
            };
            if let Some(ndk) = ndk_home {
                let api26_dir = std::path::PathBuf::from(ndk)
                    .join("toolchains/llvm/prebuilt")
                    .join(host_tag)
                    .join("sysroot/usr/lib")
                    .join(triple)
                    .join("26");
                if api26_dir.exists() {
                    println!("cargo:rustc-link-search=native={}", api26_dir.display());
                }
            }
        }
    }

    tauri_build::build()
}
