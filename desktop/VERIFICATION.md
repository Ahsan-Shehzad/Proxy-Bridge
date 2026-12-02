# Desktop verification

## 2.3.0 Exclusions and credential guidance — 2026-11-01

- All **87 combined desktop/exporter tests passed**. New coverage includes URL normalization, domain boundaries, executable-path and rule-injection restrictions, settings migration/clearing, Windows and NO_PROXY patterns, app lookup failure blocking, real direct HTTP and CONNECT traffic with an unavailable VPN endpoint, a real unelevated Windows socket-owner lookup, custom Clash rule priority/DNS, and forwarding saved exclusions from the GUI exporter.
- Both the NSIS installer payload and portable ZIP passed **39 packaged app checks** with Node.js removed from PATH. The real utility process spawned its bundled hidden PowerShell helper, identified a connection from the packaged Electron executable, sent it DIRECT despite an unreachable VPN endpoint, and stripped Proxy-Authorization from the direct HTTP request. UI/IPC checks verified exclusion defaults, matching Clash export rules, password isolation, compact layout and the existing server/export/tray workflows. Windows proxy status was identical before and after smoke tests; no production proxy settings or account credentials were changed.
- Development diagnostics also passed all 39 checks. The actual exclusions UI screenshot was visually inspected. The default CXStudy paths include both the launcher and installed `latest` executable. Native file-picker invocation is wired through trusted IPC; no claim is made that its interactive dialog was manually operated.
- The installed Mihomo core accepted the refreshed 70-location template. An isolated core integration check passed DIRECT routing for a domain and a full Windows process path; clearing exclusions correctly hit the deliberately unreachable local VPN fixture. Repeated checks passed after the harness was made to wait for core/provider initialization. All target and upstream sockets in this integration check were loopback fixtures; no real VPN credentials were used. The test is `node desktop/scripts/check-clash-exclusions.js`.
- No script, remote rule provider, external-controller listener or certificate verification bypass is added to exported profiles. Excluded domains use system DNS; process rules alone do not associate all DNS requests with apps. Rule mode and the relevant executable/domain rules are necessary; Global mode or another VPN/TUN can override routing. Separate helper executables and third-party course domains need separate exclusions.
- Both package ASARs are identical; changed renderer/main/store/controller/export sources, shared exclusion validation, backend routing and native helper match their tested source files. SHA-256 hashes are recorded in `build/SHA256SUMS.txt`. The installer wizard was not run and the user's installed application was not replaced.
- **Actual CXStudy, the Edge course session, Pintia sign-in, and Clash TUN-mode sessions have not been exercised with the new exclusions.** The core routing checks used isolated HTTP fixtures. After installing, reconnect/reopen affected apps and verify DIRECT in Clash Connections. Existing imported private profiles are not rewritten automatically; export and re-import to apply saved lists. This work is not a full security audit of Clash Verge Rev or its installed binary.

## 2.2.0 Servers, flags and lookup refresh — 2026-11-01

- All **80 combined desktop and exporter tests passed**, including new tests for bounded server-check concurrency, individual checks, cancellation, credential invalidation, stale results, failure classification, country flags, provider-domain fallback, URL-bound cached addresses and re-resolving the original selection on reconnect.
- Development Electron diagnostics passed all checks, including eleven new Servers checks: tab order before Exports, busy controls, cancellation, error/status distinctions, real bundled flag-image decoding, working-server filtering, search, selection persistence, secret-free metadata, credential-change invalidation and compact layout. The UI was visually inspected using clearly isolated, simulated availability results.
- The actual new Windows probe was exercised against three provider endpoints using the prior VPNAC profile's service login, without printing credentials. India and Singapore passed authenticated, certificate-verified HTTPS checks. Japan returned **CERT_HAS_EXPIRED**, correctly classified as a certificate failure. No TLS verification bypass was introduced and no system proxy changes were made for these checks.
- The main engine continues to use the operating-system resolver. The reconnect change refreshes provider endpoints without adopting pending account/location edits, changing Windows proxy ownership or restarting an unchanged worker. The catalogue supports fallback from either provider domain and rejects cached endpoints if their provider configuration URL changes.
- Flag SVGs from **flag-icons 7.6.0** were checked to exclude scripts, event attributes and external resource references before bundling; its MIT license and provenance are included. Exported server names and selector references include matching Unicode flags.
- The flagged 70-location Clash template passed the installed Mihomo core's configuration validation. Both 2.2.0 installer and portable payloads passed **34 packaged app checks** with Node.js absent from PATH, including real flag-image decoding and Servers IPC workflows. Windows proxy status was unchanged during package tests. Both ASAR payloads are identical; application sources, export libraries, country helper, probe and packaged flag assets match the build inputs. Package hashes are in `build/SHA256SUMS.txt`.

## 2.1.1 Clash DNS bootstrap fix — 2026-11-01

Clash exports now bootstrap VPN server hostnames with system DNS rather than requiring directly reachable Cloudflare DoH. Ordinary DNS remains on proxied Cloudflare DoH, and TLS certificate verification remains enabled. The prior direct bootstrap failed on the user's network; live troubleshooting verified working authenticated HTTPS and proxied DNS after the fix. The source profile was backed up before correcting the active local import. See [Clash verification](../clash/VERIFICATION.md).

The existing Exports UI, saved credential handling, account storage and proxy engine are unchanged. The installer is rebuilt so future in-app exports use the corrected shared library.

All **68 combined desktop/exporter tests passed**. Both 2.1.1 package payloads each passed the 23 packaged app checks with Node.js absent from PATH; Windows proxy settings were unchanged during those checks. Their application payloads are identical, and the bundled Clash exporter matches the corrected source. Updated hashes are in `build/SHA256SUMS.txt`.

## 2.1.0 Exports — 2026-11-01

- **39 desktop tests passed**, including nine new export-service tests. The existing **28 standalone exporter tests** also passed. Tests cover both formats, native Save As options, saved credential handling, secret-free status metadata, cancellation, cached-address warnings, incomplete output preservation, error handling, reveal restrictions and quit-time cleanup.
- Development Electron diagnostics passed **23 checks**, including twelve checks for the new Exports UI and its real preload/main-process IPC. Both buttons generated configurations using test-only DPAPI-backed credentials and a deterministic two-location catalogue. Busy controls, cancel, Save As cancellation, missing credentials, draft-setting hints, unsupported Shadowrocket credential errors, saved-file results and credential isolation were exercised.
- Exports screenshots were captured from the actual Electron renderer and visually inspected. The compact three-tab navigation fits, long paths wrap, the page scrolls without horizontal overflow, and status/error content and the footer remain reachable. Existing Overview and Settings layout and tray checks also passed.
- Save As selection is stubbed in automated diagnostics; the actual application uses Electron's native save dialog. Catalogue requests in those diagnostics are deterministic fixtures, and no real account password is used. These checks do not claim another authenticated client connection test.
- The Electron 45.0.0 runtime was obtained from its official GitHub release. SHA-256 matched both the release checksum and pinned npm package checksum: `ae53887a23bb640369c93dbd38c408a2af5c0deb86f2fa76c6c244cb444b7f47`.
- The **2.1.0 NSIS installer payload** and **portable ZIP** were extracted and their actual executables each passed all **23 app checks** with Node.js removed from `PATH`. This includes both exports through real sandboxed IPC. Windows proxy status was identical before and after both runs. The installer wizard itself was not run and the user's installed application was not replaced by diagnostics.
- Installer and portable ASAR payloads are identical. Main/preload/renderer/export service sources and all seven bundled exporter library files match the tested workspace sources byte-for-byte. Package SHA-256 hashes, including the unchanged original 2.0.1 installer, are recorded in `build/SHA256SUMS.txt`.

The export runtime is copied into `resources/exporters` and loaded by the Electron main process. The renderer receives progress, warnings and saved-file metadata only. The standalone tools remain available.

## Earlier verification

Automated tests use Node's built-in test runner. Windows writes and remote connection outcomes are mocked in controller tests; the network-only engine test uses a real loopback HTTP transfer and the ownership test uses real Windows named pipes.

Run `npm test` for credential storage, validation, catalogue fallback/cache handling, verified activation ordering, independent toggles, pending settings, cancellation, retry classification, worker recovery, restoration failures, visibility handling, and ownership exclusion.

## Results

- **30 automated tests passed**, including retrying a rejected worker configuration, preventing Windows activation on an unconfirmed changed port, compact sizing, native minimize-to-tray handling, taskbar restoration, close-versus-Quit behavior, and safe handling of destroyed windows.
- The live provider catalogue returned **78 validated locations**.
- Development diagnostics passed on **Electron 45.0.0**: a real read-only Windows query, real Windows DPAPI encryption/decryption, sandboxed preload/IPC, the network-only utility process, and one-second telemetry.
- Both the **NSIS installer payload** and **portable ZIP** were extracted and their actual packaged executables passed the same diagnostics with Node.js removed from `PATH`.
- Windows proxy status was identical before and after package diagnostics. Automated controller tests mocked all Windows writes.
- Final packaged ASAR sources match the workspace sources; installer and ZIP contain identical application payloads. Package SHA-256 hashes are in `build/SHA256SUMS.txt`. The installer is unsigned as intended.
- The actual native Settings window was inspected and displayed all 78 locations, account fields, local configuration, and the saved-settings control.
- **2.0.1 compact UI:** actual Electron window diagnostics confirm that maximize, resize, and full screen are disabled. The nominal window is 440 × 740 logical pixels; Windows display scaling can round the native bounds by a few pixels. The normal dashboard fits, there is no horizontal overflow, and Settings keeps Apply changes reachable while scrolling.
- Hidden Electron captures of Overview and both ends of Settings were visually inspected. These screenshots use a clearly isolated, simulated connected state, not a live VPN account. The native minimize event and custom minimize control both hid the real diagnostic window. Taskbar flag changes and tray restoration ordering are covered by mocked window-policy tests.

## Limits

- The earlier Computer Use session stopped on the user's Escape key. This update used the app's isolated diagnostic mode instead of controlling other desktop apps. Full manual tray-menu, keyboard, and installer-wizard interaction checks were not repeated.
- The installer payload was extracted and exercised without installing shortcuts or changing Windows installed-app registrations. This does not claim a complete installation/uninstallation UI test.
- No live VPN.AC account connection was attempted. Enter credentials locally to verify the chosen server; no browser credentials were read or imported.
- Quit any older build with `Ctrl+Q` or its tray menu before opening the updated package; the app deliberately allows one instance per user profile. Closing its window only hides it to the tray.

The Electron runtime was downloaded from its official GitHub release and verified against the checksum supplied by the pinned npm package: `ae53887a23bb640369c93dbd38c408a2af5c0deb86f2fa76c6c244cb444b7f47`.


## Historical 2.0.1 source and cleanup

The original retained installer is version 2.0.1. Runtime application sources and external backend scripts were recovered from that exact installer and compared byte-for-byte. At that point, package metadata and the pinned build configuration were set to 2.0.1. The historical package and UI results describe the original 2.0.1 verification; its portable/unpacked test copies and dependency caches were removed at that time. The current 2.1.0 changes and verification are described above. The source can be rebuilt with npm ci followed by npm run build:win.

During cleanup, all 30 restored-source tests and JavaScript syntax checks passed. The actual 2.0.1 installer payload passed read-only Electron diagnostics again; Windows proxy settings remained unchanged. The retained installer SHA-256 is unchanged: `3805c4adc1dae9cefa767a6e376440b618288677cb12be8c780b5469e747d0e2`.

