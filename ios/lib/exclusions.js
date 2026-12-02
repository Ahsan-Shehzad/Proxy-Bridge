'use strict';

const { domainToASCII } = require('node:url');
const path = require('node:path');

function defaultExclusions() {
  const local = process.env.LOCALAPPDATA;
  return { domains: ['pintia.cn', 'chaoxing.com'], apps: local ? [
    path.win32.join(local, 'cxstudy', 'cxstudy.exe'),
    path.win32.join(local, 'cxstudy', 'latest', 'cxstudy.exe')
  ] : [] };
}

function normalizeExclusions(input = defaultExclusions()) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.domains) || !Array.isArray(input.apps) ||
      input.domains.length > 100 || input.apps.length > 50) throw new Error('Use at most 100 excluded domains and 50 executable paths.');
  const domains = input.domains.map(value => {
    if (typeof value !== 'string' || value.length > 2048 || /[\s\x00-\x1f\x7f]/.test(value)) throw new Error('Enter a domain or HTTP/HTTPS URL for each website exclusion.');
    let host = value;
    if (/^https?:\/\//i.test(host)) {
      const url = new URL(host);
      if (url.username || url.password) throw new Error('Excluded URLs must not contain credentials.');
      host = url.hostname;
    }
    host = domainToASCII(host.replace(/^\*\./, '').replace(/\.$/, '')).toLowerCase();
    if (!host || host.length > 253 || !host.includes('.') || !host.split('.').every(label =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw new Error('Enter a domain such as pintia.cn; exclusions include its subdomains.');
    return host;
  });
  const apps = input.apps.map(value => {
    if (typeof value !== 'string' || value.length > 1024 || /[\x00-\x1f\x7f,;*?"<>|]/.test(value) ||
        !/^[a-z]:[\\/]/i.test(value) || !/\.exe$/i.test(value)) throw new Error('Enter a full Windows .exe path, without arguments or wildcards.');
    return path.win32.normalize(value);
  });
  return { domains: [...new Set(domains)], apps: [...new Map(apps.map(value => [value.toLowerCase(), value])).values()] };
}

function matchesDomain(host, domains) {
  host = domainToASCII(host.replace(/\.$/, '')).toLowerCase();
  return domains.some(domain => host === domain || host.endsWith(`.${domain}`));
}

function windowsBypass(exclusions) {
  const { domains } = normalizeExclusions(exclusions);
  return { override: ['<local>', 'localhost', '127.0.0.1', ...domains.flatMap(domain => [domain, `*.${domain}`])].join(';'),
    noProxy: ['localhost', '127.0.0.1', '::1', ...domains.flatMap(domain => [domain, `.${domain}`])].join(',') };
}

module.exports = { defaultExclusions, normalizeExclusions, matchesDomain, windowsBypass };
