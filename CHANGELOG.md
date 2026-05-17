# Changelog — RegionSwitcher

All notable changes to this plugin are listed here. Format loosely follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the version line matches `@version` inside `RegionSwitcher.plugin.js`.

## [4.2.1] — 2026-05-17

### Fixed
- `@updateUrl`, `@source` and the in-code auto-updater `RAW_URL` now point to the standalone repo `pathetixx/190x4-regionswitcher` (after the monorepo was split). They previously referenced the deleted `pathetixx/190x4` path, so BD auto-update was broken.

## [4.2.0] — 2026-05-10 — first public release

First version published as part of the `pathetixx/190x4` monorepo (since split into `pathetixx/190x4-regionswitcher`). Earlier versions lived only in my local BetterDiscord folder.

### Features at this version

- Region picker rendered into the **Voice Connected** tray (bottom-left in Discord).
- Country flags next to region names (toggle: `showFlag`).
- **Re-roll** on second click of `Auto` — temporary fixed region → `null`, with configurable delay (`rerollDelayMs`, default 600 ms, range 200–3000).
- Settings panel via BetterDiscord's `getSettingsPanel`.
