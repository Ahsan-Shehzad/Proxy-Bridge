# Proxy Bridge Desktop 2.3.0

A compact Windows x64 Electron tray application that connects directly to SecureProxy without Chrome, a browser extension, or a separately installed Node.js. The Exports section also creates Shadowrocket and Clash Verge Rev configurations using your saved service credentials. This is an HTTP/HTTPS proxy, not a full-device VPN.

## Retained package and source

Version 2.3.0 installer and portable ZIP packages are generated in `build`. Earlier installers are retained alongside the new build. Version 2.3.0 adds editable app and website exclusions, Windows/CLI bypass integration, and matching Clash export rules. Servers, flags and the DNS bootstrap correction are retained. The installer installs for the current Windows user without administrator access and does not launch or connect automatically. It is unsigned; Windows may identify it as an unrecognized publisher.

The source started from the restored 2.0.1 installer payload and now includes Servers, Exports, packaged export libraries and the DNS bootstrap correction. Build configuration, the pinned lockfile, tests, icon-generation script, and package smoke-check script are included. Use the build commands below to regenerate dependencies and packages.

Preferences and encrypted credentials remain in %APPDATA%\LocalProxyBridgeDesktop. Folder cleanup does not remove the installed app, saved settings, or Chrome extension sources.

## First connection

1. Open **Settings**, choose a location, and enter your VPN service username and password. These differ from your VPN.AC billing login.
2. Click **Apply changes**. A blank password on later saves keeps the encrypted password already stored.
3. Open **Overview**, then click **Connect**.
4. The app starts the local HTTP proxy and checks `https://example.com/` through the selected server with certificate verification enabled. Only after that succeeds does it enable the Windows proxy, if **Windows auto-configure** is on.

The location list comes from the HTTPS configuration endpoints used by the installed provider extension, currently `cachezone.net/locations-zones.json` with `cn.cachezone.net` as fallback. These are observed provider endpoints, not a promised stable public API. The app validates their data rather than executing scripts. It caches the catalogue for 24 hours and stores validated endpoints for offline use. Use **Refresh locations** or an advanced manual HTTPS hostname and port if the catalogue is unavailable.

Manual endpoints receive your VPN service credentials when connecting. Enter only an endpoint you intend to trust. Hostnames and IPv4 addresses are supported; URL paths and embedded credentials are rejected.

## Migration from the Chrome bridge

1. In the old Local Proxy Bridge extension, turn Windows auto-configure off to restore its previous settings.
2. Disable **Local Proxy Bridge** in `chrome://extensions`. Its native host otherwise remains active and may own the local port even when the popup is closed.
3. Open the desktop app and enter credentials in its own Settings. It does not read browser credential storage.
4. If Chrome should follow the desktop Windows proxy, switch the provider's **VPN.AC SecureProxy** extension off in Chrome too. Otherwise Chrome can continue using its separately selected browser proxy.

The Chrome native host and desktop app share a per-user named-pipe ownership lock. An ownership conflict produces an error without overwriting existing Windows settings. If retaining the Chrome version, reload it and restart its native host so it includes the matching ownership support.

## Controls and daily behavior

- **Connect / Cancel / Disconnect:** connection attempts can be cancelled. Disconnect restores prior Windows proxy settings before stopping the local listener.
- **Windows auto-configure:** applies immediately using the active, verified connection. When disconnected it saves the preference for the next verified connection. Turning it on does not submit other form edits.
- **Apply changes:** saves credentials, server selection, local port, and startup preferences. It does not change an active connection. The UI labels these as saved for the next connection; disconnect and connect to use them. Explicit Retry uses the newly saved settings.
- **Compact window:** a fixed 440 × 740 logical-pixel dashboard, reduced automatically for smaller work areas. Settings scroll inside the window; the header and footer remain available. There is no maximize button or full-screen mode.
- **Minimize / Close / Hide to tray:** hides the window and removes its taskbar entry, while keeping the connection and health checks running. Click the tray icon or choose Open to restore it. The taskbar entry returns only while the window is shown. `Ctrl+Q` or Quit performs cleanup and exits.
- **Startup:** launch at sign-in and automatic connection are independently opt-in and default off. A login launch starts in the tray; a manual launch opens the window. Keep the portable folder in place if enabling startup.
- **Quit:** restores settings before exiting. If restoration fails, the app stays open with the error so Disconnect can be retried.

## Check server availability

Open **Servers**, between Settings and Exports, and choose **Check all servers**. The app refreshes the location catalogue, resolves each current HTTPS address through system DNS, authenticates to that endpoint, and makes a certificate-verified HTTPS request to `https://example.com/` through it. Four checks run concurrently, with a ten-second network deadline per endpoint check. No proxy listener or Windows proxy change is needed for checking, and an established desktop connection remains running.

Each row shows a bundled country flag image, English country name, provider location, endpoint, check time, and either a successful elapsed time or a distinct **DNS**, **certificate**, **login**, **timeout**, **address configuration**, or **connection** failure. **Working now** filters to checks passed in the last fifteen minutes. Search by country, city or alias; use **Check** to retest one location, or **Cancel** to stop the scan. A rejected service login stops further checks so an incorrect password is not tried against every location.

Results are retained in memory during this app session, survive a renderer reload, and are discarded when saved credentials change or the app exits. Old results or results for a changed address are marked for rechecking. They describe the HTTPS test and its deadline; they are not a guarantee that every application, URL or UDP service will work. Unavailable or invalid-certificate servers are never made usable by disabling certificate verification.

**Select** saves a location for the next desktop connection. It does not submit other form drafts or interrupt a current connection. Open Overview to Connect, or Disconnect and Connect to apply a newly selected location. The existing Settings location selector remains available.

The desktop bridge already used operating-system DNS for upstream TLS connections and does not depend on direct Cloudflare DoH. It now refreshes an expired catalogue before connecting and resolves the same selected location again on automatic reconnect. If the provider changes its hostname or port, the active worker is reconfigured with that new endpoint while keeping the connection's original credentials and Windows proxy ownership. Unchanged endpoints do not restart the worker. Cached endpoint fallback is tied to its original provider configuration URL, and either provider domain can serve as fallback.

Country images are bundled from **flag-icons 7.6.0**, under its MIT license; see `assets/flags/LICENSE` and `SOURCE.txt`. No remote flag requests are made. Both exported client formats also prefix server names with Unicode country flags, retaining the unique alias and matching every selector reference.

## Export to Shadowrocket or Clash Verge Rev

1. Save your VPN service login in **Settings → Apply changes**.
2. Open **Exports**, then choose **Export Shadowrocket** (`.conf`) or **Export Clash Verge** (`.yaml`).
3. Choose the destination in the Windows **Save As** dialog. The app refreshes the provider catalogue and resolves every currently listed location before generating the private file.
4. Progress, cancellation, errors and cached-address warnings appear in Exports. A successful export shows its location count and a **Show in folder** control.

Both formats include all provider locations and initially select India when available. The exported clients connect directly to VPN.AC; a running Windows bridge is not required. Exports use the credentials saved in Settings at generation time. Unsaved form edits are not submitted, and the Exports page identifies when such drafts exist. A desktop proxy connection is not required for exporting.

The main process decrypts the saved password only after all addresses have resolved. Passwords and file contents never return to the renderer through IPC. **The saved files contain plaintext service credentials** and should be kept private. Files are replaced atomically, and a failed or cancelled operation preserves a previous export. Shadowrocket's native format rejects credential delimiters it cannot safely represent; Clash YAML preserves quoted punctuation. The app displays actionable errors for missing credentials, unsupported characters, unresolved locations and filesystem failures.

Generated files are snapshots: export again and reimport them to update server addresses. Current provider addresses are attempted first; the export cache and validated public cache from the command-line tools can supply a matching saved endpoint with a dated warning. A location without either source prevents completing the export. Exporting runs independently of the desktop connection, health checks and Windows proxy ownership.

Import the `.conf` into **Shadowrocket**, activate it and use **Config** routing with the **VPNAC** group. Import the `.yaml` as a **local profile** into **Clash Verge Rev**, activate **Rule** mode and choose a server in **VPNAC**. Both configure TCP routing, proxied Cloudflare DoH and rejection of unsupported UDP. Proxy-hostname DNS bootstrap remains a documented exception. For detailed client instructions, see [Shadowrocket](../ios/README.md) and [Clash Verge Rev](../clash/README.md).

The installer bundles both export libraries; users do not need Node.js, batch launchers or a source checkout. Developers building the installer must keep `ios` and `clash` alongside `desktop` so `extraResources` can include the shared libraries.

## Network failure behavior

An established connection that fails a health check enters **Reconnecting**. Proxy-aware traffic stays directed at the local listener; it is not forwarded directly. The app retries the same selected endpoint after 5, 10, then 30 seconds. A successful retry returns to Connected. Authentication and certificate errors stop automatic retries and require correction plus explicit Retry.

Health checks continue every 30 seconds while connected, including when hidden to the tray. Each HTTPS probe has a five-second network deadline. Public catalogue requests have a ten-second deadline per endpoint. **Connected** describes the successful HTTPS probe, not reachability of every website.

If the network worker stops, the main process restarts it using the active connection settings. A renderer reload or crash does not stop the backend. Abruptly killing every app process, a power loss, or an OS crash cannot guarantee immediate Windows restoration. The next launch checks the persisted restoration record and restores it only when no previous bridge listener is active.

## Traffic and coverage

The graph uses the proxy's socket byte counters, sampled once per second while the dashboard window is visible. Health checks stay independent of graph visibility. It keeps 60 samples, shows missing-sample gaps, and explicitly resets totals after a network process restart. Counts include local proxy protocol overhead and small health probes, but exclude traffic bypassing the bridge and upstream TLS framing.

This is an HTTP/HTTPS proxy, not a device VPN, SOCKS proxy, UDP tunnel, or system-wide kill switch. Applications that ignore Windows proxy settings and proxy environment variables can bypass it.

Windows auto-configure manages the current user's Internet Settings plus `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, and `NO_PROXY`. Existing terminals and IDEs may need restarting to inherit environment changes. A system notification does not replace the environment of an already running process.

## Storage and recovery

Passwords are encrypted using Electron's asynchronous safeStorage API and Windows DPAPI. Stored passwords are never returned to the renderer, included in status snapshots, or logged. Windows encryption protects them from other Windows users, not from every application running as the same user. Encryption or decryption failures are shown instead of falling back to plaintext storage.

The shared Windows restoration record remains at `%LOCALAPPDATA%\LocalProxyBridge\proxy-state.json`. Do not delete it before recovery. Normal restoration preserves unrelated proxy/environment changes made outside the app.

If every bridge process is stopped and manual restoration is necessary, the source checkout provides:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ..\host\proxy_manager.ps1 -Action disable
```

For packaged builds the same script is in `resources/backend/proxy_manager.ps1` beside the app. The `status` action is read-only.

## Development and builds

From this `desktop` folder, with Node.js 22.19 or newer:

```powershell
npm ci
npm test
npm start
npm run build:win
```

Build output is in `build`. Quit any running development or unpacked build before rebuilding its files.

Electron 45.0.0 and electron-builder 26.15.3 are pinned in the package and lockfile. `npm run runtime` downloads the Electron runtime when needed; builds reuse that installed runtime. `build:win` produces the per-user NSIS installer and portable ZIP. Backend scripts are copied outside ASAR so the bundled Node runtime and Windows PowerShell can load them without a separate Node installation.

The renderer uses a sandboxed, isolated preload interface with no Node integration, generic execution API, or renderer network access. External navigation and permission requests are denied. The shared engine remains under `../host`; the native messaging adapter and desktop utility process use the same forwarding implementation.

### Read-only packaged diagnostics

```powershell
& '.\build\win-unpacked\Proxy Bridge.exe' '--diagnostics=C:\path\to\diagnostics.json'
```

This uses a temporary app profile, checks the real Windows read-only status action, exercises a DPAPI encryption round trip, verifies the sandbox/preload, starts a network-only worker, checks telemetry, then exits. It never applies Windows proxy settings or uses VPN credentials. Diagnostics are separate from a live provider connection test.

The source checkout also includes `node scripts/smoke.js <installer-payload-exe> <portable-exe>` to run those checks against extracted packages with Node.js removed from their `PATH` and verify Windows settings remain unchanged.

See `VERIFICATION.md` for the results from this build.

## App and website exclusions (2.3.0)

Open **Settings → Proxy exclusions**. Defaults include `pintia.cn` and `chaoxing.com` (including every subdomain), plus the CXStudy launcher and `latest\cxstudy.exe` under the current user's Local AppData. These defaults also populate existing 2.x settings on upgrade. Remove any entry you do not want. Paste one domain or HTTP/HTTPS URL per line; URLs become whole-host exclusions, not path-specific exceptions. Use **Add app…** or enter one full Windows executable path per line. Save and reconnect; reopen affected applications so existing connections close.

For the Edge course shortcut, the `chaoxing.com` domain exclusion covers `fycourse.fanya.chaoxing.com`. An Edge PWA's `--app-id`, launch URL and `msedge_proxy.exe` launcher do not identify its actual network processes reliably. Excluding `msedge.exe` would affect all Edge browsing; this is deliberately not a default. If a course uses third-party domains, add those domains separately. For CXStudy, add separate helper executables if needed; executable exclusions are exact paths, not automatic process trees.

The Windows bridge routes matching destinations or identified executable paths directly using system DNS. Website exclusions also populate Windows ProxyOverride and NO_PROXY for applications that honor those settings. A persistent hidden helper reads the owner of each accepted IPv4 loopback TCP socket using Windows APIs, without elevation or collecting process command lines. If app identification is unavailable while executable rules are configured, the bridge rejects the unidentified request rather than sending it through VPN.AC. A failed direct connection never falls back to the VPN. Remove app rules and reconnect if process access restrictions prevent normal use.

Saved exclusions are included in **new Clash exports**. Import the new YAML and use **Rule** mode; Global mode bypasses the rules. Exclusions precede UDP rejection, so excluded apps/sites can use direct UDP where the client supports it. DNS for excluded domains and DIRECT destinations uses system DNS, while other DNS uses the VPN's proxied DoH. Process-only rules do not assign individual DNS requests to applications; add an app's domains when its DNS must also stay direct. Shadowrocket export behavior is unchanged.

These are routing rules for this bridge/profile, not a firewall guarantee against unrelated VPNs, other proxy extensions, helper executables or later configuration changes. Avoid running both tools' Windows proxy controls simultaneously. Another VPN/TUN may capture an otherwise direct connection.

## Credentials in exported configurations

Our desktop settings encrypt the saved password with Windows safeStorage/DPAPI. Exporting to Clash or Shadowrocket necessarily produces a readable credential in the client's native configuration. Encoding or YAML quoting is not encryption. Both the export and the client's imported/runtime copies must remain private; protect backups too. Any installed client that authenticates must be trusted with the decrypted password, and malware running as your Windows account can potentially access it. DPAPI does not prevent a malicious program running under that account from stealing a usable secret.

Use VPN service credentials rather than billing credentials, do not reuse the password elsewhere, and obtain Clash Verge Rev from its official repository. Avoid untrusted scripts, merges, plugins and subscription converters; never upload private YAML to online validators or support issues. Remove surplus transfer copies. Open source enables review but is not a security certification. We have not audited every Clash release, dependency, or the installed binary. Our generated YAML contains no executable scripts, remote rule providers or external-controller listener; HTTPS proxy TLS verification remains enabled. If credentials have already been shared publicly, rotate them with VPN.AC.
