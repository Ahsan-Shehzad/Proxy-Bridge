# VPN.AC SecureProxy on iPhone with Shadowrocket

Use your installed **Shadowrocket** app to connect directly to VPN.AC. This folder exports the provider's server locations into one configuration file. Once imported, your iPhone works over Wi-Fi or cellular without the Windows PC running.

For Clash Verge Rev on Windows, use the separate [Clash YAML exporter](../clash/README.md). It shares this folder's public catalogue and terminal-input utilities.

Both exporters now include Unicode country flags in server names. Reimport the new file to see them; server aliases remain in parentheses and all selection-group references are updated consistently. Proxy Bridge Desktop 2.2.0 adds a Servers tab with country icons and authenticated HTTPS checks.

## 1. Create your private configuration on Windows

1. Double-click **`export-shadowrocket.bat`** in this folder. Node.js **22 or newer** must be installed; no npm installation is needed.
2. Wait while the exporter downloads the current catalogue and resolves every location. It always tries the live list, so retired locations are not carried forward from an older cache when a live list is available.
3. Enter your **VPN service username and password** at the local prompts. These are the credentials used by Proxy Bridge Desktop, not your VPN.AC billing login. The password is invisible while you type. Press Enter to submit; Backspace works. Ctrl+C cancels.
4. Open this folder using **Win+R**:

   ```text
   %LOCALAPPDATA%\LocalProxyBridgeIOS\exports
   ```

   Your file is **`VPNAC-Shadowrocket.conf`**. A successful run prints its exact path and location count.

The private `.conf` contains your credentials in plaintext. Keep it private. The exporter does not read the desktop app's credentials, upload the export, or publish a subscription URL. A stale validated cache may be used if provider requests fail; warnings identify this. Any unresolved location prevents replacement of the previous export.

**Credential delimiters:** Native Shadowrocket HTTPS entries use comma-separated credentials. The exporter preserves supported characters exactly, including `$`, `%`, `&`, `@`, `!`, `+` and `:` in passwords. It rejects whitespace, commas, quotes, backslashes, `#`, `;`, brackets and control characters; usernames also cannot contain `:`. There is no verified universal escaping convention for this native format. Values are never silently trimmed, URL-encoded, or changed. If your service credentials contain unsupported characters, enter those credentials manually in Shadowrocket's server editor, or use a provider-supported service-password change before exporting. Do not change your billing password for this purpose.

## 2. Transfer and import on your iPhone

![Illustrated export, import and connection workflow. Schematic, not screenshots.](docs/import-guide.png)

*These drawings illustrate the workflow; exact buttons vary with your Shadowrocket version.*

1. Copy the **private** `VPNAC-Shadowrocket.conf` to a private folder in your **iCloud Drive**, using iCloud for Windows or your own iCloud account. You can instead use another private transfer method that makes the file available in the iPhone **Files** app. Do not post the file or its contents in chat or on a public URL.
2. In **Files** on the iPhone, wait for the file to finish downloading. Long-press it, choose **Share**, and select **Shadowrocket** (look under **More** if necessary).
3. If Shadowrocket is not offered in the share sheet, open Shadowrocket's **Config** tab and use its local file **Import** option to choose the file from Files. If your version does not expose local Import, place the file in **iCloud Drive → Shadowrocket**, then open Shadowrocket's **Data → iCloud Files**, locate the file and import it.
4. In **Config → Local Files**, tap `VPNAC-Shadowrocket.conf` and choose **Use Config**. Confirm that it has the checkmark. Do not choose **Subscribe** for this local `.conf` file.
5. Delete unnecessary transfer copies from iCloud/Files once the app has its local copy. Shadowrocket's own iCloud synchronization, if enabled, may separately sync its stored configuration. Your imported configuration itself must remain in the app.

## 3. Activate the configuration and choose a location

1. On **Home**, set **Global Routing → Config**. This is required for the exported routing rules and selector to apply. Do not switch to Direct; Proxy mode can bypass the selector/rule behavior described here.
2. Open **Proxy Groups** (the policy/group control on Home, or pull down on Home in versions that use that gesture). Open **VPNAC** and choose a location. **India - Bangalore (in1)** is selected initially when available; otherwise the first location is selected.
3. Turn the main connection switch on. Allow the iOS **Add VPN Configuration** prompt if it appears, and authenticate on the phone as requested.
4. In **Settings → Test Method**, select **CONNECT** if available. Use the app's connectivity test and open **`https://example.com/`** in Safari. A VPN badge or successful TCP ping alone does not establish that credentials and HTTPS browsing work.
5. Open another ordinary app and verify it can reach its service. Review **Data → Proxy/DNS** logs when diagnosing routing. A node's TCP latency test alone does not verify that every site or app is reachable.

To change servers, select another location **inside VPNAC**, reconnect if necessary, and test again. The group has no DIRECT or automatic failover entry. A failed server should fail traffic governed by that group rather than switch it to direct access. The local profile is a snapshot: run the exporter and reimport to refresh locations or credentials. Existing selections in Shadowrocket may persist when replacing a profile; check VPNAC after an update.

## Network behavior

- Every node is an **HTTPS proxy**: TLS encrypts the connection to the VPN.AC server, with hostname verification enabled. Use the returned hostname and port; do not substitute the PC's `127.0.0.1:1080` listener or change the type to HTTP, SOCKS, or HTTP2.
- The final rule directs supported TCP traffic to **VPNAC**. There are no country, LAN, Apple-domain, or DIRECT rules in this profile. It does not add remote rule sets, scripts, or automatic subscriptions.
- DNS is configured for Cloudflare DoH (`1.1.1.1`, with `1.0.0.1` as fallback), through **VPNAC**. Plain system-DNS fallback is disabled for ordinary queries. **Proxy-server hostnames are explicitly bootstrapped using system DNS** so the proxy can be reached before proxied DNS is available. VPN.AC can also resolve destination names sent in CONNECT requests. This is not a promise that every DNS operation on iOS is captured.
- UDP/443 (QUIC) is rejected, and unsupported UDP is configured to reject rather than fall back to DIRECT. Browsers commonly retry with TCP. Some games, calls, and other UDP-dependent apps will fail. ICMP/ping is not a supported service through SecureProxy.
- IPv6 support is requested in Shadowrocket. Actual reachability depends on the phone network, app version, and upstream endpoint. iOS system/companion traffic, existing connections, other VPNs, manually changed app settings, and OS routing exceptions can differ from ordinary app traffic. This is not a universal kill switch. Disconnecting Shadowrocket restores ordinary iPhone networking.
- HTTPS decryption/MITM is disabled in the exported profile. This setup requires no custom CA certificate. Existing globally enabled modules/settings in Shadowrocket can override a profile; review them if observed behavior differs.

## Commands and storage

From this folder:

```powershell
node .\export-shadowrocket.js
node .\export-shadowrocket.js --output 'C:\private folder\VPNAC-Shadowrocket.conf'
node .\export-shadowrocket.js --template --output '.\templates\VPNAC-Shadowrocket.template.conf'
node .\export-shadowrocket.js --help
node --test test/*.test.js
```

`--template` creates a **nonworking preview with placeholders**, without requesting credentials. A live-generated example is included in `templates`; it is not an authenticated export. You can replace every `YOUR_VPN_USERNAME` and `YOUR_VPN_PASSWORD` locally, using credentials that meet the format restrictions, then save under a private filename. The normal launcher is easier and avoids manual replacement mistakes.

Default state lives under `%LOCALAPPDATA%\LocalProxyBridgeIOS`: `catalog.json` contains only validated public catalogue/endpoints and timestamps; `exports` holds private files. `--cache-dir <folder>` changes only the cache location. Cache entries are bound to both their location alias and configuration URL. Provider responses have a 10-second deadline and 2 MiB limit, and redirects are rejected. Up to four locations resolve concurrently. Every export attempts current data, then the alternate provider domain, then a validated cached endpoint with a warning. Configuration JSON is parsed as data; PAC JavaScript is never executed.

The existing Windows app, its saved settings, and system proxy are untouched. File replacement uses a flushed temporary file in the same directory and an atomic rename. Normal errors clean up the temporary file. Forced termination or a power failure can leave a hidden `.tmp` file beside a private export; treat it as private too. File mode `0600` is requested, but Windows permissions follow the parent folder's ACL: choose a private folder.

## Troubleshooting and phone verification

See [VERIFICATION.md](VERIFICATION.md) for completed desktop checks and the phone checks still to perform. Important checks on your actual phone:

- **Authentication:** use the VPN service login; check HTTPS browsing, not only a latency result. Authentication/certificate failures must not be worked around by disabling TLS verification.
- **Selection:** verify the active Config checkmark, Global Routing = Config, and the selected **VPNAC** policy. Embedded nodes may be visible in Proxy Groups rather than Home's standalone server list.
- **DNS:** inspect DNS logs to confirm Cloudflare DoH through the selected policy; ordinary DNS failures should not invoke plaintext system fallback. Upstream-hostname bootstrap queries are expected exceptions.
- **Failure:** try an unreachable endpoint in a *temporary duplicate* profile and confirm ordinary traffic fails instead of going direct, then restore the original. Do not use the system VPN badge as proof of no bypass.
- **Networks:** test Wi-Fi, cellular, a Wi-Fi/cellular transition, IPv4/IPv6 availability, two different locations, and an ordinary app. Disconnect and restore your previous configuration if needed.

## Sources and compatibility

Shadowrocket's [developer App Store listing](https://apps.apple.com/us/app/shadowrocket/id932747118) describes traffic routing, statistics and configuration import. The [provider-authored HTTPS setup example](https://www.lumiproxy.com/user-guide/residential-shadowrocket-config/) illustrates the HTTPS type and user/password fields; its server examples are not used here. The local-node and DNS/policy syntax follows the original [LOWERTOP community configuration and manual](https://github.com/LOWERTOP/Shadowrocket) and its [authored sample](https://github.com/LOWERTOP/Shadowrocket/blob/main/lazy.conf); this is a community reference, not developer API documentation. No third-party configuration is downloaded or executed by the exporter.

The catalogue URLs are the observed VPN.AC extension endpoints already used by the desktop app, not a guaranteed public API. The exporter validates data instead of assuming those endpoints or the Shadowrocket format will remain unchanged. Actual import, TLS authentication, policy-group DNS handling, and routing behavior need confirmation on your installed Shadowrocket version; automated desktop tests cannot exercise that proprietary iOS parser.
