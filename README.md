# Proxy Bridge

A Windows HTTPS proxy bridge and multi-client configuration toolkit (`v2.4.0`). **Proxy Bridge** connects to HTTPS/SecureProxy endpoints, runs a verified local HTTP/HTTPS listener on `127.0.0.1` (default port `1080`), manages Windows user-level (**WinINet**) and machine-wide (**WinHTTP**) proxy routing safely with automatic state restoration, supports domain and per-application exclusions, and exports ready-to-import profiles for **Shadowrocket (iOS)** and **Clash Verge Rev (Mihomo)**.

---

## Components

| Module | Purpose | Docs |
| :--- | :--- | :--- |
| **`desktop/`** | Standalone Windows tray & Electron desktop app (`v2.4.0`) — no browser required. Includes live traffic telemetry, server health monitor, **Windows auto-configure (WinINet)**, **WinHTTP system proxy switch**, exclusions, and one-click profile exports. | [desktop/README.md](desktop/README.md) · [WinHTTP Testing Guide](desktop/WINHTTP_TESTS_README.md) |
| **`extension/` & `host/`** | Manifest V3 Chrome extension and Node.js Native Messaging Host sharing `host/proxy.js`, `host/proxy_manager.ps1`, and `host/winhttp_manager.ps1`. | [Extension Install](#chrome-extension--native-host) |
| **`ios/`** | CLI & shared library to export **Shadowrocket** `.conf` profiles with sanitized templates (`YOUR_VPN_USERNAME` / `YOUR_VPN_PASSWORD`). | [ios/README.md](ios/README.md) |
| **`clash/`** | CLI & shared library to export **Clash Verge Rev / Mihomo** `.yaml` profiles with `Rule` mode and `PROCESS-PATH` direct exclusions. | [clash/README.md](clash/README.md) |

---

## Key Features (`v2.4.0`)

- **Standalone Desktop App (`Proxy Bridge.exe`)**: Runs cleanly in the Windows system tray, verifies HTTPS end-to-end before routing system traffic, and reconnects automatically on transient network drops while stopping retries on auth (`407`) or TLS certificate errors.
- **WinINet & Environment Sync (Windows Auto-Configure)**: Configures current-user Windows Internet Settings (`HKCU`) plus `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, and `NO_PROXY` without requiring administrator elevation, saving recovery state in `%LOCALAPPDATA%\LocalProxyBridge\proxy-state.json`.
- **WinHTTP System Proxy Switch (`v2.4.0`)**:
  - Dedicated **WinHTTP system proxy** toggle on the **Overview** screen to route machine-wide `WinHTTP` traffic (`netsh winhttp`)—used by Windows background services, `WAM` / `TokenBroker`, Windows Update, and WinHTTP CLI tools—through `127.0.0.1:<localPort>`.
  - Additional WinHTTP controls under **Settings → WinHTTP (system & background services)**: bypass sync with `Proxy exclusions`, custom semicolon-separated WinHTTP bypass hosts, toggleable auto-restore on disconnect/quit, non-elevated **Refresh status**, and one-click **Reset WinHTTP to Direct**.
  - Prompts for Administrator permission (UAC) only when changing `WinHTTP`, preserves prior `HKLM` WinHTTP configuration in `%LOCALAPPDATA%\LocalProxyBridge\winhttp-state.json`, and rolls back safely if UAC is cancelled.
- **Domain & Application Exclusions**: Route specified domains (e.g. `pintia.cn`, `chaoxing.com`) and exact Windows executables (`cxstudy.exe`, etc.) `DIRECT` while proxying everything else.
- **Built-In Profile Exporters**: Export multi-location profiles directly from the Desktop **Exports** tab or CLI tools (`ios/`, `clash/`).

---

## Security & Credential Privacy

- **Zero credentials in source control**: All repository templates (`clash/templates/VPNAC-Clash.template.yaml`, `ios/templates/VPNAC-Shadowrocket.template.conf`) contain only `YOUR_VPN_USERNAME` and `YOUR_VPN_PASSWORD` placeholders. Real exported `.yaml` / `.conf` files and local state/config files are excluded via `.gitignore`.
- **Encrypted local storage**: The desktop app encrypts saved VPN credentials using Windows **DPAPI** (`safeStorage`) inside `%APPDATA%\LocalProxyBridgeDesktop\settings.json`. Passwords are never included in IPC status snapshots or cache files.
- **Loopback-only listener**: The local HTTP/HTTPS proxy binds strictly to `127.0.0.1`.
- **Safe proxy recovery**: Prior WinINet and WinHTTP states are snapshotted before activation and automatically restored on disconnect, exit, or stale recovery.

---

## Quick Start

### 1. Windows Desktop App (Recommended)

Download `Proxy-Bridge-2.4.0-Setup-x64.exe` (or the portable `.zip`) from the [GitHub Releases](https://github.com/Ahsan-Shehzad/Proxy-Bridge/releases) page and install it, **or** run from source:

```powershell
cd desktop
npm install
npm start
```

To build the NSIS installer and portable ZIP locally (`desktop/build/`):

```powershell
cd desktop
npm run build:win
```

See [desktop/README.md](desktop/README.md) for daily workflow details and [desktop/WINHTTP_TESTS_README.md](desktop/WINHTTP_TESTS_README.md) for step-by-step live WinHTTP testing.

### 2. Chrome Extension + Native Host

1. Install Node.js (verified with Node 22+).
2. Run `install.bat` (or `install.ps1`) in the repository root to register `com.localproxy.bridge` in `HKCU:\Software\Google\Chrome\NativeMessagingHosts`.
3. Open `chrome://extensions/`, enable **Developer mode**, and click **Load unpacked** → select the [`extension`](extension) folder.

### 3. Shadowrocket & Clash Verge Rev Exporters

Use either the **Exports** tab in the Desktop app or the standalone CLI scripts:

```powershell
# Shadowrocket (.conf)
cd ios
node .\export-shadowrocket.js

# Clash Verge Rev (.yaml)
cd clash
node .\export-clash.js
```

Never commit exported `.conf` or `.yaml` files containing your real credentials.

---

## Automated Tests

```powershell
# Desktop unit & WinHTTP lifecycle suite (65 tests)
cd desktop
npm test

# Clash exporter tests
cd ..\clash
npm test

# iOS Shadowrocket exporter tests
cd ..\ios
npm test
```
