(function () {
  const RELEASE_API = "https://api.github.com/repos/Pant0x/OpenTune/releases/latest";

  function formatSize(bytes) {
    if (!bytes || bytes <= 0) return "";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  function showToast(message) {
    const toast = document.getElementById("download-toast");
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      toast.hidden = true;
    }, 3600);
  }

  function detectPlatform() {
    const ua = navigator.userAgent || "";
    const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "";

    if (/Android/i.test(ua)) return { id: "android", assetKey: "android-apk", label: "Download for Android" };
    if (/Win/i.test(platform) || /Win/i.test(ua)) return { id: "windows", assetKey: "win-setup", label: "Download for Windows" };
    if (/Mac/i.test(platform) || /Mac/i.test(ua)) {
      const isIntel = /x86_64|Intel/i.test(ua);
      return {
        id: "macos",
        assetKey: isIntel ? "mac-intel" : "mac-arm",
        label: isIntel ? "Download for macOS (Intel)" : "Download for macOS",
      };
    }
    if (/Linux/i.test(platform) || /Linux/i.test(ua)) {
      return { id: "linux", assetKey: "linux-appimage", label: "Download for Linux" };
    }
    return { id: "windows", assetKey: "win-setup", label: "Download OpenTune" };
  }

  function applyPrimaryButton(detected, assetMap) {
    const btn = document.getElementById("primary-download-btn");
    const label = document.getElementById("primary-download-label");
    const sub = document.getElementById("primary-download-sub");
    const card = document.querySelector(`.dl-card[data-platform="${detected.id}"]`);
    if (card) card.classList.add("is-recommended");

    const asset = assetMap[detected.assetKey];
    if (btn && label && asset && asset.url) {
      btn.href = asset.url;
      btn.setAttribute("download", "");
      label.textContent = asset.size
        ? `${detected.label} (${formatSize(asset.size)})`
        : detected.label;
      if (sub && asset.name) {
        sub.textContent = `Direct download: ${asset.name} • Free & Apache 2.0`;
      }
    }
  }

  function matchAsset(assets, matcher) {
    return assets.find((a) => matcher((a.name || "").toLowerCase()));
  }

  const FALLBACK_ASSETS = {
    "win-setup": {
      name: "OpenTune_2.0.7_x64-setup.exe",
      url: "https://github.com/Pant0x/OpenTune/releases/download/v2.0.7/OpenTune_2.0.7_x64-setup.exe",
      size: 10765614,
    },
    "win-msi": {
      name: "OpenTune_2.0.7_x64_en-US.msi",
      url: "https://github.com/Pant0x/OpenTune/releases/download/v2.0.7/OpenTune_2.0.7_x64_en-US.msi",
      size: 13295616,
    },
    "win-portable": {
      name: "opentune.exe",
      url: "https://github.com/Pant0x/OpenTune/releases/download/v2.0.7/opentune.exe",
      size: 30910464,
    },
    "mac-arm": {
      name: "OpenTune_2.0.7_aarch64.dmg",
      url: "https://github.com/Pant0x/OpenTune/releases/download/v2.0.7/OpenTune_2.0.7_aarch64.dmg",
      size: 14000357,
    },
    "mac-intel": {
      name: "OpenTune_2.0.7_x64.dmg",
      url: "https://github.com/Pant0x/OpenTune/releases/download/v2.0.7/OpenTune_2.0.7_x64.dmg",
      size: 14711395,
    },
    "linux-appimage": {
      name: "OpenTune_2.0.7_amd64.AppImage",
      url: "https://github.com/Pant0x/OpenTune/releases/download/v2.0.7/OpenTune_2.0.7_amd64.AppImage",
      size: 109369848,
    },
    "linux-deb": {
      name: "OpenTune_2.0.7_amd64.deb",
      url: "https://github.com/Pant0x/OpenTune/releases/download/v2.0.7/OpenTune_2.0.7_amd64.deb",
      size: 14692862,
    },
    "linux-rpm": {
      name: "OpenTune-2.0.7-1.x86_64.rpm",
      url: "https://github.com/Pant0x/OpenTune/releases/download/v2.0.7/OpenTune-2.0.7-1.x86_64.rpm",
      size: 14693303,
    },
    "android-apk": {
      name: "OpenTune_2.0.7_arm64.apk",
      url: "https://github.com/Pant0x/OpenTune/releases/download/v2.0.7/OpenTune_2.0.7_arm64.apk",
      size: 34076232,
    },
  };

  function hydrateAssets(assetMap) {
    Object.entries(assetMap).forEach(([key, asset]) => {
      if (!asset) return;
      document.querySelectorAll(`[data-asset="${key}"]`).forEach((el) => {
        el.href = asset.url;
        el.setAttribute("download", "");
      });
      document.querySelectorAll(`[data-size="${key}"]`).forEach((el) => {
        if (asset.size) el.textContent = formatSize(asset.size);
      });
    });
  }

  // Bind download toast feedback
  document.addEventListener("click", (event) => {
    const link = event.target.closest("a[download]");
    if (!link) return;
    const href = link.getAttribute("href") || "";
    const fileName = href.split("/").pop() || "OpenTune";
    showToast(`Starting download: ${fileName}`);
  });

  // Preview tabs
  document.querySelectorAll(".preview-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      const target = tab.getAttribute("data-tab");
      document.querySelectorAll(".preview-tab").forEach((t) => {
        const active = t === tab;
        t.classList.toggle("is-active", active);
        t.setAttribute("aria-selected", String(active));
      });
      document.querySelectorAll(".preview-panel").forEach((panel) => {
        panel.classList.toggle("is-active", panel.getAttribute("data-panel") === target);
      });
    });
  });

  // Interactive preview playback timer
  let playing = true;
  let elapsed = 72;
  const duration = 187;
  const progressEl = document.getElementById("preview-progress");
  const timeEl = document.getElementById("preview-time");
  const playBtn = document.getElementById("preview-play-btn");
  const playIcon = document.getElementById("preview-play-icon");

  function fmtTime(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function renderProgress() {
    if (progressEl) progressEl.style.width = `${(elapsed / duration) * 100}%`;
    if (timeEl) timeEl.textContent = `${fmtTime(elapsed)} / ${fmtTime(duration)}`;
  }

  if (playBtn && playIcon) {
    playBtn.addEventListener("click", () => {
      playing = !playing;
      playBtn.setAttribute("aria-label", playing ? "Pause preview animation" : "Play preview animation");
      playIcon.innerHTML = playing
        ? '<rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect>'
        : '<polygon points="6,4 20,12 6,20"></polygon>';
    });
  }

  const prefersReduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!prefersReduced) {
    setInterval(() => {
      if (!playing) return;
      elapsed = (elapsed + 1) % duration;
      renderProgress();
    }, 1000);
  }
  renderProgress();

  // Apply instant fallback links immediately, then upgrade from GitHub Releases API
  const detected = detectPlatform();
  hydrateAssets(FALLBACK_ASSETS);
  applyPrimaryButton(detected, FALLBACK_ASSETS);

  fetch(RELEASE_API, { headers: { Accept: "application/vnd.github+json" } })
    .then((res) => (res.ok ? res.json() : null))
    .then((release) => {
      if (!release || !Array.isArray(release.assets)) return;

      const tag = release.tag_name || "v2.0.7";
      const pill = document.getElementById("release-pill");
      const pillText = document.getElementById("release-pill-text");
      const previewVer = document.getElementById("preview-version");
      if (pill && release.html_url) pill.href = release.html_url;
      if (pillText) {
        const dateStr = release.published_at
          ? new Date(release.published_at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
          : "";
        pillText.textContent = dateStr ? `${tag} — released ${dateStr}` : `${tag} — latest release`;
      }
      if (previewVer) previewVer.textContent = tag;

      const assets = release.assets;
      const map = {};
      const assign = (key, found) => {
        if (found && found.browser_download_url) {
          map[key] = { name: found.name, url: found.browser_download_url, size: found.size };
        }
      };

      assign("win-setup", matchAsset(assets, (n) => n.endsWith(".exe") && (n.includes("setup") || n.includes("install"))));
      assign("win-msi", matchAsset(assets, (n) => n.endsWith(".msi")));
      assign("win-portable", matchAsset(assets, (n) => n === "opentune.exe" || n === "opentune-windows-portable.exe"));
      assign("mac-arm", matchAsset(assets, (n) => n.endsWith(".dmg") && (n.includes("aarch64") || n.includes("arm64"))));
      assign("mac-intel", matchAsset(assets, (n) => n.endsWith(".dmg") && (n.includes("x64") || n.includes("x86_64") || n.includes("intel"))));
      assign("linux-appimage", matchAsset(assets, (n) => n.endsWith(".appimage")));
      assign("linux-deb", matchAsset(assets, (n) => n.endsWith(".deb")));
      assign("linux-rpm", matchAsset(assets, (n) => n.endsWith(".rpm")));
      assign("android-apk", matchAsset(assets, (n) => n.endsWith(".apk")));

      const merged = Object.assign({}, FALLBACK_ASSETS, map);
      hydrateAssets(merged);
      applyPrimaryButton(detected, merged);
    })
    .catch(() => {
      // Keep fallback links silently
    });
})();
