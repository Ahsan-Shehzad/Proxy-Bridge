'use strict';

const { GROUP, validateLocations, validateEndpoint } = require('./catalog');
const { countryInfo } = require('./countries');

// Native HTTPS nodes use positional comma-separated credentials. Do not invent
// percent/JSON/CSV escaping: Shadowrocket does not document a round-trip for it.
// Reject ambiguous values rather than changing a password or injecting options.
function credentialField(value, kind) {
  if (typeof value !== 'string' || !value || value.length > 4096 || value !== value.trim() ||
      /[\x00-\x20\x7f-\x9f,"'\\#;\[\]\u2028\u2029]/.test(value) ||
      kind === 'username' && value.includes(':')) {
    throw new Error(`The ${kind} cannot be represented safely in a native Shadowrocket .conf. Use a nonempty value without whitespace, commas, quotes, backslashes, #, ; or brackets${kind === 'username' ? ', or colons' : ''}. No file was changed. Enter unsupported credentials directly in Shadowrocket instead.`);
  }
  return value;
}

function nodeName(entry) {
  // Provider display text is untrusted configuration input. Keep the readable
  // text, remove syntax/control characters, and always append the unique alias.
  const label = entry.location.normalize('NFKC')
    .replace(/[^\p{L}\p{N} .()_-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Location';
  return `${countryInfo(entry.country).flag} ${label} (${entry.alias})`;
}

function buildProfile(entries, credentials, { template = false, now = new Date() } = {}) {
  const locations = validateLocations(entries);
  const byAlias = new Map(entries.map(entry => [entry.alias.toLowerCase(), entry]));
  let username = 'YOUR_VPN_USERNAME';
  let password = 'YOUR_VPN_PASSWORD';
  if (!template) {
    username = credentialField(credentials?.username, 'username');
    password = credentialField(credentials?.password, 'password');
  }
  const nodes = locations.map(location => {
    const raw = byAlias.get(location.alias);
    const endpoint = validateEndpoint({ config: { mode: 'fixed_servers', rules: { singleProxy: raw } } });
    return { ...location, ...endpoint, name: nodeName(location) };
  });
  const initial = nodes.find(node => node.alias === 'in1') || nodes.find(node => /^india\b/i.test(node.location)) || nodes[0];
  const names = [initial.name, ...nodes.filter(node => node !== initial).map(node => node.name)];
  const dnsPolicy = encodeURIComponent(GROUP);
  const lines = [
    '# Proxy Bridge / VPN.AC SecureProxy / Shadowrocket',
    `# Generated: ${now.toISOString()}`,
    `# Locations: ${nodes.length}; resolved from provider JSON, not guessed.`,
    template ? '# TEMPLATE ONLY: replace YOUR_VPN_USERNAME and YOUR_VPN_PASSWORD before connecting.' : '# PRIVATE: this file contains your VPN service username and password.',
    '# Activate this file, use Global Routing = Config, and select a server in VPNAC.',
    '# TCP only. iOS exceptions and proxy-hostname bootstrap DNS are outside this policy.',
    '', '[General]',
    `dns-server = https://1.1.1.1/dns-query#proxy=${dnsPolicy}`,
    `fallback-dns-server = https://1.0.0.1/dns-query#proxy=${dnsPolicy}`,
    'dns-fallback-system = false',
    'dns-direct-system = false',
    'dns-direct-fallback-proxy = false',
    '# Only proxy server hostnames are bootstrapped with system DNS.',
    'proxy-dns-server = system',
    'hijack-dns = *:53',
    'ipv6 = true',
    'prefer-ipv6 = false',
    'udp-policy-not-supported-behaviour = REJECT',
    'block-quic = all',
    '', '[Proxy]',
    ...nodes.map(node => `${node.name} = https, ${node.host}, ${node.port}, ${username}, ${password}, skip-common-name-verify=false`),
    '', '[Proxy Group]',
    `${GROUP} = select, ${names.join(', ')}, policy-select-name=${initial.name}`,
    '', '[Rule]',
    '# Plain DNS is intercepted above. Other UDP is rejected, not sent directly.',
    'AND,((PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP',
    `FINAL,${GROUP}`,
    '', '[MITM]', 'enable = false', ''
  ];
  return { text: lines.join('\n'), count: nodes.length, selected: initial.name };
}

module.exports = { credentialField, nodeName, buildProfile };
