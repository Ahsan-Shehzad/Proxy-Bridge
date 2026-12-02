# VPN.AC SecureProxy for Clash Verge Rev

Generate a local **Clash Verge Rev / Mihomo YAML profile** with all currently listed VPN.AC SecureProxy locations. Clash connects directly to VPN.AC; Proxy Bridge Desktop and Chrome do not need to run.

Server names now include **country flags** (for example `🇮🇳 India - Bangalore (in1)`). Proxy-group references use the same flagged names. Reimport a new export and reselect a location if your old remembered selection used the previous name. Proxy Bridge Desktop 2.2.0 also provides a **Servers** tab with authenticated HTTPS checks, country icons and a working-server filter before export.

## Create your private YAML

1. Double-click **`export-clash.bat`**. Node.js **22+** is required; no npm installation is needed. Keep the project's `ios` folder alongside `clash`, because the exporters share catalogue, file-writing and terminal-input code.
2. Wait for the exporter to fetch the current location list and resolve each location's actual hostname and port.
3. Enter the same **VPN service username and password** that work in Shadowrocket. Type them into the local terminal. Password input is hidden. The exporter does not open Shadowrocket's private exports or the Windows app's credential storage.
4. Open this folder with **Win+R**:

   ```text
   %LOCALAPPDATA%\LocalProxyBridgeClash\exports
   ```

   Your private file is **`VPNAC-Clash.yaml`**. It contains your service credentials; keep it private.

YAML quoting preserves commas, quotes, spaces, backslashes, `#`, brackets, Unicode and ordinary punctuation in passwords. Control characters are rejected; usernames cannot contain `:` because these servers use HTTP Basic authentication. Credentials are not trimmed or URL-encoded. Cache files and progress messages contain no password.

## Import and connect

1. Open **Clash Verge Rev → Profiles** (called **Subscriptions / 订阅** in some versions).
2. Drag **`VPNAC-Clash.yaml`** into the profiles page. Alternatively, choose **New → Local**, select the YAML file, and save. This is a **local file**, so you do not need a subscription URL.
3. Select the imported profile to activate it.
4. In **Proxies**, select **Rule / 规则** mode, open **VPNAC**, and choose a server. **India - Bangalore (in1)** is first on a fresh import. Clash may remember an earlier selection.
5. If Proxy Bridge Desktop or another proxy app is connected, disconnect it before enabling Clash's **System Proxy** switch. Let one app manage the Windows proxy at a time.
6. Enable **System Proxy** in Clash Verge Rev, then open `https://example.com/` in a browser. Check another normal website and the app's connection logs. A latency result alone does not verify authentication.

The YAML defaults to a loopback mixed HTTP/SOCKS listener on **127.0.0.1:7897**. Clash Verge Rev's own port settings and profile overrides may take precedence; use the actual port shown in the app. LAN sharing is disabled in the exported profile.

**TUN mode is optional.** It captures more applications than System Proxy, but this upstream remains TCP-only. Enable TUN through Clash Verge Rev's own controls only if you want that coverage; the exporter and validation checks do not enable it. Review Clash's TUN and DNS settings when using it. Apps that ignore System Proxy may bypass the connection while TUN is off.

## Server selection, DNS and updates

- The **VPNAC** group is a manual selector containing every exported server. It has no DIRECT or automatic fallback choice. The final rule sends supported TCP traffic to that group. Use **Rule** mode so both this rule and UDP rejection apply.
- Every server uses **`type: http` with `tls: true`**, the provider-returned hostname/port, matching SNI, and **`skip-cert-verify: false`**. This is how Mihomo represents an HTTPS proxy; do not change it to unencrypted HTTP or disable certificate checking.
- DNS handled by Mihomo uses Cloudflare DoH through **VPNAC**. The proxy servers' own hostname lookups use **system DNS**, matching the working Shadowrocket bootstrap behavior. This avoids depending on direct Cloudflare access before a proxy connection can be established. Bootstrap lookups for proxy-server hostnames may be unencrypted, depending on your system DNS settings; ordinary domain queries remain on proxied DoH. Applications doing their own DNS outside the captured traffic can behave differently.
- A rule rejects UDP and the selector disables UDP. Calls, games, QUIC and other UDP-only services may fail. Browsers commonly fall back to TCP. This setup does not add UDP transport to VPN.AC SecureProxy.
- This local file is a **snapshot**, not an auto-updating subscription. Rerun the exporter to get current addresses, then reimport or replace the local profile in Clash. Clash copies local imports into its own profiles directory, so overwriting the original export alone does not update that copy. Clash's GEO/rule database update controls do not refresh these server addresses.
- The exporter always tries the live catalogue and both provider addresses before falling back to validated cached endpoints. It may read the existing **public** `%LOCALAPPDATA%\LocalProxyBridgeIOS\catalog.json` cache to seed missing addresses, but does not modify that source cache. A cached address is used only if its alias and provider configuration URL still match, and a dated warning is shown.
- Any location with neither a working configuration response nor a matching validated cached address prevents replacing your previous YAML. No endpoint is guessed from its alias.

At verification on **2026-11-01**, VPN.AC returned **70 locations**. The configuration URL for **US East - New York 3 (`us1b`)** returned HTTP 404 on both provider domains. Its previously validated cached address was retained with a warning. That proves only that this address was previously supplied by the provider, not that the server currently accepts connections. Select another location if it is unavailable. Counts and availability can change.

## Commands

From this folder:

```powershell
node .\export-clash.js
node .\export-clash.js --output 'C:\private folder\VPNAC-Clash.yaml'
node .\export-clash.js --template --output '.\templates\VPNAC-Clash.template.yaml'
node .\export-clash.js --help
node --test test/*.test.js ../ios/test/*.test.js
```

`--template` creates a **nonworking preview with placeholders**. The included `templates/VPNAC-Clash.template.yaml` contains the resolved locations and settings, but requires replacing every `YOUR_VPN_USERNAME` and `YOUR_VPN_PASSWORD` before connection. The normal launcher handles credential quoting for you.

`--cache-dir <folder>` selects a different public catalogue cache. Default cache and private export paths live under `%LOCALAPPDATA%\LocalProxyBridgeClash`. The shared catalogue transport uses verified HTTPS, a ten-second deadline per request, a 2 MiB response limit, no redirects, and at most four concurrent location resolutions. Normal write failures preserve the previous export and remove the temporary file. Windows file permissions follow the parent directory; use a private folder. A forced process termination may leave a private temporary file beside an export.

## Verification and references

See [VERIFICATION.md](VERIFICATION.md) for completed checks and limits. Your installed Clash Verge Rev core was used in **configuration-test mode**, not started as a traffic proxy. Authenticated VPN.AC browsing still requires your local service credentials and a connection check in Clash.

The format follows the official [Mihomo HTTP proxy fields](https://wiki.metacubex.one/en/config/proxies/http/), [DNS configuration](https://wiki.metacubex.one/en/config/dns/), [manual selection groups](https://wiki.metacubex.one/en/config/proxy-groups/select/) and [routing rules](https://wiki.metacubex.one/en/config/rules/). The [Clash Verge Rev local-import guide](https://www.clashverge.dev/guide/profile.html) documents local profile import and copying. App-level overrides, scripts, remembered policy choices and custom settings can change the effective runtime configuration; review it in Clash if behavior differs.

## Direct app and website exclusions

New exports include `pintia.cn` and `chaoxing.com` with their subdomains, plus both installed CXStudy executable paths under the exporting Windows user's Local AppData. Use **Rule mode**. DIRECT rules appear before the UDP block and catch-all; excluded UDP traffic may go direct. System DNS resolves excluded domains and DIRECT destinations; other DNS remains proxied DoH. Process matching is enabled. Process-only exclusions do not associate every DNS request with an app: add relevant domains when direct DNS is required too.

In Proxy Bridge 2.3.0, edit **Settings → Proxy exclusions**, apply, and export again. Re-import the new local profile; older imports are snapshots. The standalone exporter accepts `--exclusions <file.json>` with `{"domains":["pintia.cn","chaoxing.com"],"apps":["C:\\Apps\\Example.exe"]}`. Use empty arrays to clear all defaults.

The Edge shortcut opens a shared Edge browser process. Its app ID and command-line arguments are not Clash routing keys; `msedge_proxy.exe` is only the launcher. The Chaoxing domain exclusion covers the course URL across browsers. Other Edge traffic remains proxied; third-party resources need their own exclusions. Separate app helpers need their own executable paths. Windows executable rules are platform-specific; review them when moving the file to another device.

Global mode overrides these rules. Another VPN/TUN or proxy extension can also change routing; this is not a universal guarantee that traffic can never traverse any proxy. Keep only one Windows system-proxy owner active. Verify the real apps in Clash Connections: the relevant connections should show DIRECT.

## Protecting credentials

Mihomo requires readable proxy authentication credentials; a local profile is not an encrypted password vault. Keep the exported YAML, imported/runtime copies and backups private. Do not share them in support issues or online validators. Use the official Clash Verge Rev distribution and avoid untrusted scripts, merges and converters. Open source permits review but does not certify a particular installed binary; the client must be trusted with the password it uses. Malware under the same Windows account may read files or process memory. Generated exports contain no executable script, remote rule provider or external-controller listener, and retain certificate verification. Use a separate VPN service password, and rotate it if disclosed.

Official references: [Mihomo route rules](https://wiki.metacubex.one/en/config/rules/), [DNS](https://wiki.metacubex.one/en/config/dns/), [HTTP proxy credentials/TLS](https://wiki.metacubex.one/en/config/proxies/http/), [Clash Verge Rev source/releases](https://github.com/clash-verge-rev/clash-verge-rev).
