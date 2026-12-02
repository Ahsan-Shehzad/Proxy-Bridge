'use strict';

const { GROUP, validateLocations, validateEndpoint } = require('../../ios/lib/catalog');
const { nodeName } = require('../../ios/lib/profile');
const { normalizeExclusions } = require('../../ios/lib/exclusions');

function credentialField(value, kind) {
  if (typeof value !== 'string' || !value || value.length > 4096 ||
      /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value) || kind === 'username' && value.includes(':')) {
    throw new Error(`Invalid VPN service ${kind}. Use a nonempty value without control characters${kind === 'username' ? ' or colons' : ''}.`);
  }
  return value;
}

// JSON double-quoted strings are valid YAML scalars. Never interpolate raw
// provider text or credentials into YAML syntax, keys, comments, or filenames.
function scalar(value) {
  return JSON.stringify(value).replace(/[\u0085\u2028\u2029]/g,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function yaml(value, indent = 0) {
  const pad = ' '.repeat(indent);
  if (Array.isArray(value)) return value.map(item => item !== null && typeof item === 'object'
    ? `${pad}-\n${yaml(item, indent + 2)}` : `${pad}- ${scalar(item)}`).join('\n');
  return Object.entries(value).map(([key, item]) => {
    const yamlKey = /^[a-z][a-z0-9-]*$/.test(key) ? key : scalar(key);
    if (item !== null && typeof item === 'object') {
      if (!Object.keys(item).length) return `${pad}${yamlKey}: ${Array.isArray(item) ? '[]' : '{}'}`;
      return `${pad}${yamlKey}:\n${yaml(item, indent + 2)}`;
    }
    return `${pad}${yamlKey}: ${scalar(item)}`;
  }).join('\n');
}

function buildProfile(entries, credentials, { template = false, now = new Date(), exclusions } = {}) {
  const bypass = normalizeExclusions(exclusions);
  const locations = validateLocations(entries);
  const byAlias = new Map(entries.map(entry => [entry.alias.toLowerCase(), entry]));
  const username = template ? 'YOUR_VPN_USERNAME' : credentialField(credentials?.username, 'username');
  const password = template ? 'YOUR_VPN_PASSWORD' : credentialField(credentials?.password, 'password');
  const nodes = locations.map(location => {
    const endpoint = validateEndpoint({ config: { mode: 'fixed_servers', rules: { singleProxy: byAlias.get(location.alias) } } });
    return { ...location, ...endpoint, name: nodeName(location) };
  });
  const initial = nodes.find(node => node.alias === 'in1') || nodes.find(node => /^india\b/i.test(node.location)) || nodes[0];
  const names = [initial.name, ...nodes.filter(node => node !== initial).map(node => node.name)];
  const config = {
    'mixed-port': 7897,
    'allow-lan': false,
    'bind-address': '127.0.0.1',
    mode: 'rule',
    'find-process-mode': 'always',
    'log-level': 'warning',
    ipv6: true,
    profile: { 'store-selected': true },
    tun: { enable: false },
    dns: {
      enable: true,
      ipv6: true,
      'enhanced-mode': 'fake-ip',
      'fake-ip-range': '198.18.0.1/16',
      'prefer-h3': false,
      'respect-rules': true,
      'default-nameserver': ['system'],
      'proxy-server-nameserver': ['system'],
      'direct-nameserver': ['system'],
      'direct-nameserver-follow-policy': false,
      'nameserver-policy': Object.fromEntries(bypass.domains.map(domain => [`+.${domain}`, ['system']])),
      'fake-ip-filter': bypass.domains.map(domain => `+.${domain}`),
      nameserver: ['https://1.1.1.1/dns-query#VPNAC', 'https://1.0.0.1/dns-query#VPNAC']
    },
    proxies: nodes.map(node => ({ name: node.name, type: 'http', server: node.host, port: node.port,
      username, password, tls: true, sni: node.host, 'skip-cert-verify': false })),
    'proxy-groups': [{ name: GROUP, type: 'select', 'disable-udp': true, proxies: names }],
    rules: [...bypass.domains.map(domain => `DOMAIN-SUFFIX,${domain},DIRECT`),
      ...bypass.apps.map(executable => `PROCESS-PATH,${executable},DIRECT`),
      'NETWORK,udp,REJECT', `MATCH,${GROUP}`]
  };
  const header = [
    '# Proxy Bridge / VPN.AC SecureProxy / Clash Verge Rev (Mihomo)',
    `# Generated: ${now.toISOString()}; locations: ${nodes.length}.`,
    template ? '# TEMPLATE ONLY: replace YOUR_VPN_USERNAME and YOUR_VPN_PASSWORD before use.' : '# PRIVATE: contains VPN service credentials. Keep this file private.',
    '# Import as a local profile, select Rule mode, then choose a server in VPNAC.',
    '# Exclusions require Rule mode. DIRECT rules precede the UDP block and VPN catch-all.',
    '# Excluded websites and direct destinations use system DNS; other DNS uses proxied DoH.',
    '# Windows app rules match executable paths, not Edge app IDs or command-line arguments.',
    ''
  ].join('\n');
  return { text: header + yaml(config) + '\n', count: nodes.length, selected: initial.name };
}

module.exports = { credentialField, scalar, yaml, buildProfile };
