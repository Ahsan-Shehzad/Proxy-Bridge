'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const https = require('node:https');
const { atomicWrite } = require('./files');

const CATALOG_URLS = ['https://cachezone.net/locations-zones.json', 'https://cn.cachezone.net/locations-zones.json'];
const MAX_BYTES = 2 * 1024 * 1024;
const GROUP = 'VPNAC';

function providerUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Invalid provider configuration URL.'); }
  if (url.protocol !== 'https:' || !['cachezone.net', 'cn.cachezone.net'].includes(url.hostname) ||
      url.username || url.password || url.port || url.search || url.hash || !url.pathname.endsWith('.json')) {
    throw new Error('Untrusted provider configuration URL.');
  }
  return url.href;
}

function alternateUrls(value) {
  const url = new URL(providerUrl(value));
  const other = new URL(url);
  other.hostname = url.hostname === 'cachezone.net' ? 'cn.cachezone.net' : 'cachezone.net';
  return [url.href, other.href];
}

function fetchJson(address, { signal, timeout = 10000, get = https.get } = {}) {
  const url = providerUrl(address);
  return new Promise((resolve, reject) => {
    let request;
    let timer;
    let settled = false;
    function finish(error, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(value);
    }
    try {
      request = get(url, { signal, rejectUnauthorized: true, headers: {
        Accept: 'application/json', 'User-Agent': 'ProxyBridge-iOS-Exporter/1.0'
      } }, response => {
        // Do not follow redirects, especially to unvalidated credential hosts.
        if (response.statusCode !== 200) {
          response.resume();
          finish(new Error(`Provider returned HTTP ${response.statusCode}.`));
          request.destroy();
          return;
        }
        let size = 0;
        const chunks = [];
        response.on('data', chunk => {
          size += chunk.length;
          if (size > MAX_BYTES) {
            finish(new Error('Provider response exceeds 2 MiB.'));
            request.destroy();
          } else chunks.push(chunk);
        });
        response.on('aborted', () => finish(new Error('Provider response was interrupted.')));
        response.on('error', () => finish(new Error('Provider response failed.')));
        response.on('end', () => {
          if (settled) return;
          try { finish(null, JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
          catch { finish(new Error('Provider returned invalid JSON.')); }
        });
      });
      request.on('error', error => finish(new Error(
        signal?.aborted ? 'Export cancelled.' : `Provider HTTPS request failed (${safeCode(error.code)}).`
      )));
      timer = setTimeout(() => {
        finish(new Error('Provider request timed out.'));
        request.destroy();
      }, timeout);
    } catch {
      finish(new Error(signal?.aborted ? 'Export cancelled.' : 'Cannot start provider HTTPS request.'));
    }
  });
}

function safeCode(code) { return /^[A-Z0-9_]{1,80}$/.test(code || '') ? code : 'NETWORK_ERROR'; }

function validateLocations(data) {
  if (!Array.isArray(data) || !data.length || data.length > 1000) throw new Error('Invalid location catalogue.');
  const aliases = new Set();
  return data.map(item => {
    for (const key of ['alias', 'location', 'country', 'continent', 'pacfile']) {
      if (typeof item?.[key] !== 'string' || !item[key].trim() || item[key].length > 512 || /[\x00-\x1f\x7f]/.test(item[key])) {
        throw new Error('Invalid provider location.');
      }
    }
    const alias = item.alias.toLowerCase();
    if (!/^[a-z\d_-]{1,80}$/.test(alias) || aliases.has(alias)) throw new Error('Invalid or duplicate location identifier.');
    aliases.add(alias);
    return { alias, location: item.location.trim(), country: item.country.trim(),
      continent: item.continent.trim(), pacfile: providerUrl(item.pacfile) };
  }).sort((a, b) => `${a.continent} ${a.location} ${a.alias}`.localeCompare(`${b.continent} ${b.location} ${b.alias}`, 'en'));
}

function validateEndpoint(data) {
  const endpoint = data?.config?.mode === 'fixed_servers' ? data.config.rules?.singleProxy : null;
  const host = endpoint?.host;
  if (endpoint?.scheme !== 'https' || typeof host !== 'string' || host.length > 253 ||
      !host.toLowerCase().endsWith('.cachezone.net') ||
      !host.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label)) ||
      !Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535) {
    throw new Error('Provider did not return a trusted fixed HTTPS proxy.');
  }
  return { scheme: 'https', host: host.toLowerCase(), port: endpoint.port };
}

function endpointDocument(endpoint) {
  return { config: { mode: 'fixed_servers', rules: { singleProxy: endpoint } } };
}

function checkCancelled(signal) {
  if (signal?.aborted) throw new Error('Export cancelled.');
}

class Catalog {
  constructor(directory, { fetcher = fetchJson, now = Date.now } = {}) {
    this.filename = path.resolve(directory, 'catalog.json');
    this.fetcher = fetcher;
    this.now = now;
    this.locations = [];
    this.endpoints = Object.create(null);
    this.updatedAt = 0;
    this.warnings = [];
  }

  async load() {
    try {
      if ((await fs.stat(this.filename)).size > MAX_BYTES) throw new Error('Cache too large.');
      const saved = JSON.parse(await fs.readFile(this.filename, 'utf8'));
      if (saved.version !== 1 || !Number.isFinite(saved.updatedAt) || saved.updatedAt <= 0) throw new Error('Invalid cache.');
      const locations = validateLocations(saved.locations);
      const endpoints = Object.create(null);
      for (const location of locations) {
        const entry = saved.endpoints?.[location.alias];
        if (!entry) continue;
        try {
          if (entry.configUrl !== location.pacfile || !Number.isFinite(entry.resolvedAt) || entry.resolvedAt <= 0) throw new Error('Invalid endpoint cache.');
          endpoints[location.alias] = { ...validateEndpoint(endpointDocument(entry)), configUrl: entry.configUrl, resolvedAt: entry.resolvedAt };
        } catch { this.warnings.push(`Ignored invalid cached endpoint: ${location.alias}.`); }
      }
      this.locations = locations;
      this.endpoints = endpoints;
      this.updatedAt = saved.updatedAt;
    } catch (error) {
      if (error.code !== 'ENOENT') this.warnings.push('Ignored unreadable or invalid catalogue cache.');
    }
  }

  async refresh(signal) {
    // Every export tries the live catalogue, including when the cache is fresh.
    for (const address of CATALOG_URLS) {
      checkCancelled(signal);
      try {
        const locations = validateLocations(await this.fetcher(address, { signal }));
        checkCancelled(signal);
        this.locations = locations;
        this.updatedAt = this.now();
        return;
      } catch { checkCancelled(signal); }
    }
    if (!this.locations.length) throw new Error('Both provider catalogue addresses failed and no validated cache is available.');
    this.warnings.push(`Live catalogue unavailable; using the saved list from ${new Date(this.updatedAt).toISOString()}. It may contain retired locations.`);
  }

  async resolve(location, signal) {
    for (const address of alternateUrls(location.pacfile)) {
      checkCancelled(signal);
      try {
        const endpoint = validateEndpoint(await this.fetcher(address, { signal }));
        checkCancelled(signal);
        this.endpoints[location.alias] = { ...endpoint, configUrl: location.pacfile, resolvedAt: this.now() };
        return { ...location, ...endpoint, cached: false };
      } catch { checkCancelled(signal); }
    }
    const entry = this.endpoints[location.alias];
    if (entry?.configUrl === location.pacfile) {
      const endpoint = validateEndpoint(endpointDocument(entry));
      this.warnings.push(`Using saved endpoint for ${location.alias} from ${new Date(entry.resolvedAt).toISOString()}.`);
      return { ...location, ...endpoint, cached: true };
    }
    throw new Error(`Cannot resolve location ${location.alias}; neither provider address nor a validated cache supplied its endpoint.`);
  }

  async resolveAll({ signal, progress = () => {} } = {}) {
    const entries = new Array(this.locations.length);
    const failures = [];
    let next = 0;
    let done = 0;
    const worker = async () => {
      while (next < this.locations.length) {
        checkCancelled(signal);
        const index = next++;
        const location = this.locations[index];
        try { entries[index] = await this.resolve(location, signal); }
        catch {
          checkCancelled(signal);
          failures.push(location.alias);
        }
        progress(++done, this.locations.length);
      }
    };
    // Wait for all workers to settle before saving cache or releasing the CLI.
    const results = await Promise.allSettled(Array.from({ length: Math.min(4, this.locations.length) }, worker));
    checkCancelled(signal);
    const rejected = results.find(result => result.status === 'rejected');
    if (rejected) throw rejected.reason;
    if (failures.length) throw new Error(`Incomplete export: ${failures.length} location(s) could not be resolved (${failures.sort().join(', ')}). Previous export was preserved.`);
    if (!entries.length) throw new Error('No locations available to export.');
    return entries;
  }

  async persist() {
    if (!this.locations.length || !this.updatedAt) return;
    const endpoints = Object.create(null);
    for (const location of this.locations) {
      const entry = this.endpoints[location.alias];
      if (entry?.configUrl === location.pacfile) endpoints[location.alias] = {
        ...validateEndpoint(endpointDocument(entry)), configUrl: entry.configUrl, resolvedAt: entry.resolvedAt
      };
    }
    await atomicWrite(this.filename, JSON.stringify({ version: 1, updatedAt: this.updatedAt, locations: this.locations, endpoints }, null, 2) + '\n');
  }
}

module.exports = { Catalog, CATALOG_URLS, GROUP, MAX_BYTES, providerUrl, alternateUrls,
  fetchJson, validateLocations, validateEndpoint, checkCancelled };
