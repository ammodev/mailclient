# Builds the signed Windows installer locally.
# Output: src-tauri\target\release\bundle\nsis\Surf Mail_<version>_x64-setup.exe (+ .sig for the updater)
$ErrorActionPreference = "Stop"
$key = Join-Path $HOME ".tauri\surf-mail.key"
if (-not (Test-Path $key)) {
  throw "Signaturschlüssel fehlt: $key (pnpm tauri signer generate -w `"$key`" --ci)"
}
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content $key -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
Push-Location (Join-Path $PSScriptRoot "..")
try {
  pnpm tauri build
} finally {
  Pop-Location
}
