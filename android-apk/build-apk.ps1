param(
  [switch]$Release,
  [switch]$Arm64Only
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot

$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:NDK_HOME = "$env:ANDROID_HOME\ndk\27.2.12479018"
$NdkBin = "$env:NDK_HOME\toolchains\llvm\prebuilt\windows-x86_64\bin"
$NdkSysLib = "$env:NDK_HOME\toolchains\llvm\prebuilt\windows-x86_64\sysroot\usr\lib"
# Android 8.0 (API 26) is required by libaaudio.so (rodio/cpal)
$env:CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER = "$NdkBin\x86_64-linux-android26-clang.cmd"
$env:CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER = "$NdkBin\aarch64-linux-android26-clang.cmd"
$env:CARGO_TARGET_X86_64_LINUX_ANDROID_RUSTFLAGS = "-L native=$NdkSysLib\x86_64-linux-android\26"
$env:CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS = "-L native=$NdkSysLib\aarch64-linux-android\26"
if (Test-Path "C:\Program Files\Eclipse Adoptium\jdk-21.0.12.101-hotspot") {
  $env:JAVA_HOME = "C:\Program Files\Eclipse Adoptium\jdk-21.0.12.101-hotspot"
} elseif (Test-Path "C:\Program Files\Android\Android Studio\jbr") {
  $env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
}
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:ANDROID_HOME\emulator;$env:Path"

Set-Location $RepoRoot

$argsList = @("tauri", "android", "build", "--apk")
if (-not $Release) {
  $argsList += "--debug"
}
if ($Arm64Only) {
  $argsList += @("--target", "aarch64")
}

Write-Host "Running: npx $($argsList -join ' ')"
& npx @argsList
