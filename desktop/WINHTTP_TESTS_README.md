# WinHTTP Switch — Live Testing Guide (`Proxy Bridge Desktop`)

This guide covers manual live testing on Windows for the **WinHTTP system proxy switch** added to Proxy Bridge:
- **Overview tab** (`#winhttp-auto-configure` inside the Windows proxy card): main switch to route Windows `WinHTTP` (`netsh winhttp`) through the local verified bridge (`127.0.0.1:<localPort>`).
- **Settings tab** (`#winhttp-settings-card` — **WinHTTP (system & background services)**):
  - **Include Proxy exclusions domains and local addresses in WinHTTP bypass list** (`winhttpSyncExclusions`)
  - **Restore previous WinHTTP setting on disconnect or quit (recommended)** (`winhttpRestoreOnDisconnect`)
  - **Extra WinHTTP bypass hosts (optional)** (`winhttpCustomBypass`)
  - **Refresh status** (`#winhttp-refresh-btn`) & **Reset WinHTTP to Direct** (`#winhttp-reset-btn`)

> **Important note about UAC (Administrator permission):**
> `Proxy Bridge.exe` runs without elevation, and modifying `WinHTTP` writes to machine-wide `HKLM` settings (`netsh winhttp`). Reading WinHTTP status is **non-elevated** (no UAC prompt). Enabling, restoring, or resetting WinHTTP triggers a Windows **UAC prompt** via `host/winhttp_manager.ps1`.

---

## Pre-Flight Check (Before Testing)

1. Close the currently running packaged `Proxy Bridge.exe` from the system tray (so single-instance lock does not open the older installed build instead of this dev build), OR rebuild/reinstall after testing dev mode.
2. Start the updated desktop app from `c:\Chrome extension that sets local proxy\desktop`:
   ```powershell
   cd "c:\Chrome extension that sets local proxy\desktop"
   npm start
   ```
3. Verify baseline WinHTTP in a terminal (should match what the UI shows):
   ```powershell
   netsh winhttp show proxy
   ```
   Expected before enabling: `Direct access (no proxy server).`

---

## Test 1 — Non-Elevated Status Inspection (Zero UAC Prompt)

1. Open **Overview** tab and look below **Windows auto-configure** at **WinHTTP system proxy**.
   - **Expected**: Toggle is **OFF** by default; status reads `WinHTTP direct (no proxy)`. No UAC prompt appears on launch.
2. Open **Settings** tab, scroll to **WinHTTP (system & background services)**, and click **Refresh status**.
   - **Expected**: Status refreshes without any UAC prompt and reports `WinHTTP direct (no proxy)`.

---

## Test 2 — Live Toggle ON / OFF While Connected (Main Switch)

1. Connect Proxy Bridge normally (**Overview → Connect**). Wait until badge shows **Connected**.
2. Toggle **WinHTTP system proxy** **ON** on the **Overview** tab.
   - **Expected**:
     - Windows shows a UAC prompt for `powershell.exe` (`winhttp_manager.ps1`). Approve (**Yes**).
     - Status changes to `127.0.0.1:1080 · Proxy Bridge active (<N> bypass)`.
3. Verify in PowerShell:
   ```powershell
   netsh winhttp show proxy
   ```
   - **Expected**:
     - `Proxy Server(s) :  127.0.0.1:1080`
     - `Bypass List     :  <local>;localhost;127.0.0.1;pintia.cn;*.pintia.cn;chaoxing.com;*.chaoxing.com` (assuming default exclusions and synced bypass checked).
4. Verify local state recovery file exists at:
   `%LOCALAPPDATA%\LocalProxyBridge\winhttp-state.json`
   with `"RecoveryPending": true`.
5. Toggle **WinHTTP system proxy** **OFF** on **Overview**.
   - **Expected**:
     - Approve the UAC prompt.
     - UI returns to `WinHTTP direct (no proxy)` (or restores any prior non-direct WinHTTP proxy).
     - `netsh winhttp show proxy` again prints `Direct access (no proxy server).`

---

## Test 3 — UAC Cancellation Handling (Safe Rollback)

1. While **Connected**, toggle **WinHTTP system proxy** **ON**.
2. When Windows shows the UAC prompt, click **No** (Cancel).
   - **Expected**:
     - The switch automatically snaps back to **OFF**.
     - An error appears under the WinHTTP switch: `WinHTTP administrator prompt was cancelled.`
     - Your active VPN connection and WinINet proxy remain **Connected** and uninterrupted.
     - `netsh winhttp show proxy` remains `Direct access (no proxy server).`

---

## Test 4 — Additional Settings Tab Options

1. Go to **Settings → WinHTTP (system & background services)**:
   - Uncheck **Include Proxy exclusions domains and local addresses in WinHTTP bypass list**.
   - Enter `*.microsoft.com;login.live.com` in **Extra WinHTTP bypass hosts (optional)**.
   - Click **Apply changes**.
2. On **Overview**, enable **WinHTTP system proxy** while connected and approve UAC.
3. Run `netsh winhttp show proxy`:
   - **Expected**: `Bypass List : <local>;localhost;127.0.0.1;*.microsoft.com;login.live.com` (without `pintia.cn` / `chaoxing.com`).
4. Re-check **Include Proxy exclusions...**, clear the extra field (or keep what you want), and apply.

---

## Test 5 — Disconnect & Quit Auto-Restore vs Keep Active

### 5a. Auto-Restore Enabled (Default)
1. Ensure **Restore previous WinHTTP setting on disconnect or quit (recommended)** is checked.
2. Connect with **WinHTTP system proxy** ON (approve UAC). Confirm `netsh winhttp show proxy` shows `127.0.0.1:1080`.
3. Click **Disconnect** (or right-click tray → **Quit**).
   - **Expected**:
     - Approve the UAC restoration prompt.
     - `netsh winhttp show proxy` returns to `Direct access (no proxy server).` BEFORE the local listener stops.
     - If you cancel UAC during Disconnect/Quit, Proxy Bridge stays open with an error alerting you to retry Disconnect (and keeps ownership until restored or force-reset).

### 5b. Auto-Restore Disabled + Manual Reset Button
1. Uncheck **Restore previous WinHTTP setting on disconnect or quit**, click **Apply changes**.
2. Connect with **WinHTTP system proxy** ON, then click **Disconnect**.
   - **Expected**: Disconnect completes without prompting UAC; `netsh winhttp show proxy` still points to `127.0.0.1:1080`.
3. Open **Settings → WinHTTP (system & background services)** and click **Reset WinHTTP to Direct**.
   - **Expected**:
     - Approve UAC.
     - `netsh winhttp show proxy` returns to `Direct access (no proxy server).`
     - UI updates to `WinHTTP direct (no proxy)` and turns off the WinHTTP auto-configure switch so it won't re-apply unasked.

---

## Test 6 — Verify Windows System / WinHTTP Traffic Flows Through Proxy

With Proxy Bridge **Connected** and **WinHTTP system proxy** **ON**:
1. Test a WinHTTP client in PowerShell (`Invoke-WebRequest` or `curl` vs `.NET WinHttpHandler`, or BITS/Office/Edge background auth):
   ```powershell
   # Verify PowerShell/.NET sees proxy & check external IP
   (Invoke-RestMethod https://api.ipify.org?format=json).ip
   ```
   (Note: `Invoke-RestMethod` reads WinINet/IE; to specifically test WinHTTP API directly:
   `netsh winhttp show proxy` + e.g. Windows services or `bitsadmin` / `curl --noproxy ""` isn't WinHTTP, whereas native Windows `WinHttpOpen(..., WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, ...)` or Windows Update / `WAM` / `TokenBroker` / `certutil` reads `WinHttpSettings`.)
   Example safe WinHTTP test via `certutil`:
   ```powershell
   certutil -urlcache -split -f https://api.ipify.org $env:TEMP\ip.txt
   Get-Content $env:TEMP\ip.txt
   Remove-Item $env:TEMP\ip.txt -Force
   ```
   - **Expected**: The printed IP matches your Proxy Bridge exit IP (not your direct ISP IP), confirming machine-wide WinHTTP traffic routes through `127.0.0.1:1080`.
2. Toggle **WinHTTP system proxy** **OFF**, repeat the `certutil` check, and confirm it returns to your direct ISP IP.

---

## Emergency Manual Reset (If Needed Anytime)

If a test ends mid-session and leaves WinHTTP pointing at `127.0.0.1:1080`:
- Either click **Settings → Reset WinHTTP to Direct** in Proxy Bridge, OR run in an **Administrator** PowerShell/CMD:
  ```powershell
  netsh winhttp reset proxy
  ```
