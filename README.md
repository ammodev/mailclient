# Surf Mail

Desktop-Mailclient für Windows, gebaut mit Tauri 2, React und shadcn/ui (Base UI, Stil `base-nova`) im Workbench-Design des NexoBuilder.

- **Mehrere Konten** nebeneinander, dazu „Alle Posteingänge“, „Ungelesen“ und „Markiert“ über alle Konten
- **Gmail** per „Mit Google anmelden“ (OAuth 2.0 + PKCE, IMAP/SMTP mit XOAUTH2)
- **IMAP/SMTP** für alle anderen Anbieter, mit Vorlagen für OVH (MX Plan, E-Mail Pro)
- Push über IMAP IDLE, Hintergrund-Sync alle 5 Minuten, Windows-Benachrichtigungen
- Lesen (HTML bereinigt, externe Bilder blockiert bis zum Klick), Antworten, Allen antworten, Weiterleiten (mit Anhängen), Anhänge senden/öffnen/speichern
- Archivieren, Löschen, Verschieben (auch per Drag & Drop auf einen Ordner), Markieren, Ungelesen
- Lokale Suche, Befehlspalette (`Strg K`), Tastaturkürzel (`J`/`K`, `R`, `⇧R`, `F`, `E`, `Entf`, `S`, `U`, `/`, `F5`, `Strg N`)
- **Kalender** aus abonnierten ICS-Adressen (https/webcal, nur lesend, alle 30 Minuten neu geladen): Monatsansicht und Terminliste, Wiederholungen, Zeitzonen und Ganztagstermine
- Konten in der Seitenleiste per Drag & Drop sortieren
- Fünf Farbschemata (Deepslate, Amethyst, Copper, Prismarine, Crimson), hell und dunkel, dazu GUI-Skalierung und Schriftgröße
- Installer (NSIS, ohne Adminrechte) und Autoupdater über GitHub Releases

Passwörter und Google-Refresh-Tokens liegen in der Windows-Anmeldeinformationsverwaltung, Mails als Cache in `%APPDATA%\dev.slne.surfmail\mail.db`.

## Entwicklung

```powershell
pnpm install
pnpm tauri dev
```

Rust-Tests: `cargo test --manifest-path src-tauri/Cargo.toml`

## Gmail einrichten (einmalig)

Gmail braucht einen eigenen OAuth-Client. Die Schritt-für-Schritt-Anleitung steht in der App unter **Einstellungen → Google-Anmeldung**. Kurz: Projekt in der Google Cloud Console anlegen, Gmail API aktivieren, Google Auth Platform mit Bereich `https://mail.google.com/` einrichten, die App **veröffentlichen** (sonst laufen Tokens nach 7 Tagen ab) und einen Client vom Typ **Desktop-App** anlegen.

## Installer bauen

```powershell
.\scripts\build-installer.ps1
```

Ergebnis: `src-tauri\target\release\bundle\nsis\Surf Mail_<version>_x64-setup.exe` plus `.sig` für den Updater. Der Signaturschlüssel liegt in `%USERPROFILE%\.tauri\surf-mail.key` und gehört nie ins Repository. Geht er verloren, können installierte Versionen keine Updates mehr annehmen.

## Updates veröffentlichen

Der Updater fragt `https://github.com/ammodev/mailclient/releases/latest/download/latest.json` ab (Endpunkt in `src-tauri/tauri.conf.json`).

1. Secret `TAURI_SIGNING_PRIVATE_KEY` mit dem Inhalt von `%USERPROFILE%\.tauri\surf-mail.key` hinterlegen.
2. Nach `main` pushen. Das war's.

Der Workflow `.github/workflows/release.yml` läuft bei jedem Push auf `main` (reine Markdown-Änderungen ausgenommen) und auf Knopfdruck. Er baut den Installer, signiert ihn und veröffentlicht das Release samt `latest.json`. Die Version ist `<major>.<minor>.<Lauf-Nummer>`: Major und Minor stammen aus `src-tauri/tauri.conf.json`, die Patch-Nummer zählt automatisch hoch. Laufende Installationen melden das Update beim Start (oder über Einstellungen → Updates) und installieren es mit einem Klick.
