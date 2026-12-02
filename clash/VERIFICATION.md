# Clash Verge Rev export verification

## DNS bootstrap correction — 2026-11-01

The first export required direct Cloudflare DoH for proxy-hostname lookups. Live troubleshooting found that direct `1.1.1.1` failed certificate verification on this network and `1.0.0.1` timed out. Both India and Singapore accepted the configured service credentials over verified TLS when their addresses were resolved through system DNS.

The exporter now uses system DNS only for proxy-server bootstrap and DNS-server hostname bootstrap, while ordinary DNS stays on Cloudflare DoH through VPNAC. Certificate verification remains enabled. An additional regression test ensures the bootstrap no longer depends on direct Cloudflare availability and normal DNS is still explicitly proxied.

The corrected profile passed an isolated Mihomo network check, including authenticated HTTPS through India and Singapore and a successful proxied DNS answer. The user's imported VPNAC profile was backed up and corrected, the running core was reloaded in Rule mode, and live HTTPS checks through **India, Singapore and US West** all returned successful delay measurements. A proxied DNS query also succeeded. Existing TUN enablement was preserved (off). No account credentials were printed in diagnostics.

A broader live check tested the remaining 67 locations with four concurrent requests and an eight-second per-node deadline. **42 of 70 locations passed in total**; 28 returned a delay-test error or timed out. This confirms the common DNS failure was resolved without claiming every provider location is currently reachable. Both HTTP and HTTPS versions of the usual gstatic connectivity target also passed through Singapore. A public summary without credentials is saved under `.cache/live-check-summary.json`.

All **68 combined desktop and exporter tests passed** after the correction, including the new bootstrap regression. The 2.1.1 installer payload and portable ZIP each passed all 23 packaged app diagnostics, with no Node.js on PATH and no Windows proxy setting changes during package checks. The corrected exporter in each package matches the source.

## Initial export verification

Date: **2026-11-01**, Windows, Node.js **22.19.0**.

- **28 automated tests passed**: the 22 existing Shadowrocket/catalogue/file/prompt checks plus six Clash checks for HTTPS YAML, complete manual selection and routing/DNS policy, punctuation-preserving credential quoting, provider input validation, public-cache fallback without modifying the source cache, failure preserving a previous YAML, and CLI validation.
- The live catalogue returned **70 locations**. Sixty-nine endpoints resolved live; `us1b` returned 404 on both provider domains and used its matching validated public cache entry from **2026-10-31**. A dated warning was printed. The exporter initially refused an incomplete export before this cache fallback was added; it did not invent or silently omit the missing node.
- The complete credential-free YAML template passed independent **PyYAML** parsing. Its proxy and selector counts match, the first member is India, and all nodes use TLS with certificate verification enabled.
- The installed **Mihomo Meta v1.19.32** executable at `C:\Program Files\Clash Verge\verge-mihomo.exe` accepted the full profile using **`-t` configuration-test mode** and an isolated configuration directory. This validates the syntax with the actual core used by the installed Clash Verge Rev. No new binary was downloaded or installed.
- The Windows launcher successfully ran `--help` from the project directory, whose path contains spaces.
- The full CLI was also exercised in a Windows pseudo-terminal with dummy credentials containing commas, quotes, backslashes, spaces and `#`. Password input stayed hidden. The resulting YAML was parsed independently to check credential round-trip and accepted by the installed core; the fixture was deleted afterward.

No service credentials were read from the Windows app or a private Shadowrocket export. No authenticated VPN.AC connection was attempted. No System Proxy or TUN switch was changed, and the existing Clash profile was not activated, replaced or modified.

Remaining user check: generate a private export with the service login, import and activate it in Clash Verge Rev, use Rule mode, choose a VPNAC server, enable the desired coverage, and verify HTTPS browsing plus another ordinary application. Confirm DNS behavior and IPv6 on the actual network. A successful core parse does not establish endpoint reachability, account validity, or traffic capture.

## 2.3.0 exclusions — 2026-11-01

The exporter adds normalized website and Windows executable exclusions ahead of UDP rejection and VPNAC catch-all. The default domain list is pintia.cn and chaoxing.com including subdomains. Default Windows paths cover both CXStudy executables. DNS policies and fake-IP exclusions use system DNS for these domains; direct destinations have a system resolver. Custom lists and empty lists are tested, and GUI exports consume saved settings. Certificate verification and HTTPS authentication remain enabled; no scripts/providers/controller listeners are emitted.

All 87 combined tests passed. The live 70-location placeholder template passed validation in the installed Mihomo core; one unavailable live configuration JSON used its validated cached endpoint. The isolated `desktop/scripts/check-clash-exclusions.js` exercised the actual installed core with loopback-only fixtures and confirmed DOMAIN-SUFFIX and PROCESS-PATH matched DIRECT, while clearing exclusions caused the unavailable VPN fixture to fail. No real credentials were used in this check. The user's current Clash profile, mode and TUN setting were left untouched.

The actual course session, CXStudy, Pintia account pages and TUN mode were not tested. Import the fresh export, select Rule mode, restart existing application connections, and confirm DIRECT in Connections. Other executables, domains, Global mode and unrelated tunnels are outside these rules. Process rules alone cannot give every app a separate DNS policy. See the security guidance in README; this is not a binary or dependency security audit.
