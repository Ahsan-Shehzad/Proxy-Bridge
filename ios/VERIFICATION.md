# Shadowrocket exporter verification

Checked on **2026-10-31**, Windows, Node.js **22.19.0**.

## Completed on Windows

- **22 automated tests passed** with `node --test test/*.test.js`. These exercise catalogue and endpoint validation; alternate-domain fallback; live refresh despite a fresh cache; removal of retired locations; offline cache warnings and URL binding; invalid and oversized cache handling; duplicate display names and configuration injection; credential preservation/rejection; selection-group references, initial India selection, HTTPS transport and certificate-verification settings; proxied DoH, UDP rejection and MITM settings; incomplete export preservation; credential isolation; cancellation; atomic replacement/temporary-file cleanup; HTTPS request options, redirects, malformed/oversized/interrupted responses, deadlines and certificate errors; hidden input/backspace/cancellation; CLI help and non-terminal guards.
- The live exporter fetched **78 locations** and resolved **all 78** actual HTTPS endpoints, without using cached endpoint fallback. This differs from an earlier planning-time response containing 70 locations; neither number is hardcoded. Provider responses and availability can change.
- A complete credential-free template was generated at `templates/VPNAC-Shadowrocket.template.conf`. It contains only the explicit placeholders `YOUR_VPN_USERNAME` and `YOUR_VPN_PASSWORD`, and starts with India selected.
- The real Windows launcher ran `--help` successfully from this directory, whose absolute path contains spaces. Normal batch invocation requires an interactive terminal for credentials.
- A real Windows pseudo-terminal exercised the complete CLI with **dummy fixture credentials**: live catalogue resolution, visible username entry, hidden password entry, file generation, and successful process exit. No password characters appeared in the terminal output. An initially idle stdin cleanup issue discovered by this check was fixed and regression-tested. The temporary fixture export was inspected and deleted afterward.
- Generated proxy names, endpoints/ports, all selector members, initial selection, routing/DNS settings and template placeholders were checked on the complete live artifact. Catalogue cache and generated diagnostics contain no fixture credentials.
- The illustrated SVG was rendered to PNG and visually inspected. It is labeled as a schematic, not a screenshot of a tested iPhone session.

Provider requests contain no VPN credentials. No authenticated VPN.AC connection was attempted. The exporter does not use the Windows proxy manager, desktop credential store, browser credential storage, registry, startup settings or system proxy APIs.

## Still requires your iPhone

No iPhone or live Shadowrocket session is connected to this workspace. Desktop tests check generated text and exporter behavior; they do **not** validate Shadowrocket's proprietary parser, account authentication, iOS routing, or real network failure behavior.

After generating your private export, use the [illustrated guide](README.md) and complete these checks:

| Check | Expected result |
| --- | --- |
| Import and activation | The `.conf` imports without errors, is checked in Config, and Global Routing is Config. |
| Policy group | VPNAC lists all exported locations. India is initially selected on a fresh import; selecting a different member changes the active policy. |
| Authentication and TLS | Safari loads `https://example.com/` through the selected HTTPS server using the service credentials, without disabling certificate verification. A VPN badge or TCP ping alone is insufficient. |
| Ordinary apps | A second normal TCP-based app can reach its service. Inspect proxy logs for the selected policy. |
| DNS | DNS logs identify the configured Cloudflare DoH policy; ordinary DNS failure does not trigger plaintext system fallback. Proxy-hostname bootstrap DNS is a documented exception. Confirm that your version accepts the VPNAC group in the DoH `#proxy` parameter. |
| UDP/QUIC | Unsupported UDP is rejected, with no direct fallback. Supported browser traffic retries using TCP when appropriate. |
| Location changes | At least two different locations work. Reconnect if the app version requires it after a selection change. |
| Network transitions | Wi-Fi and cellular each work, including switching between them and waking/unlocking the phone. |
| IPv6 | IPv6-capable networks and sites either work through the policy or fail visibly; do not infer IPv6 coverage from a successful IPv4 request. |
| Unavailable server | In a temporary duplicate profile, point a selected server at an unreachable port. Ordinary policy-governed traffic fails rather than going direct. Restore the original profile afterward. |
| Independence | With the PC off, the iPhone still connects directly. |

Do not describe this setup as iPhone-verified until these checks have actually been completed. Existing Shadowrocket modules or global preferences can affect profile behavior. It is not a universal iOS kill switch.
