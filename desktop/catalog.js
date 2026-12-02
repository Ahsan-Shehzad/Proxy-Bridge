const fs = require('node:fs/promises');
const path = require('node:path');
const https = require('node:https');
const net = require('node:net');
const { atomicJson } = require('./store');

const CATALOG_URLS = ['https://cachezone.net/locations-zones.json', 'https://cn.cachezone.net/locations-zones.json'];

function providerUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !['cachezone.net', 'cn.cachezone.net'].includes(url.hostname) ||
    url.username || url.password || url.port || !url.pathname.endsWith('.json')) throw new Error('Untrusted provider configuration URL.');
  return url.href;
}

function fetchJson(address, signal) {
  return new Promise((resolve, reject) => {
    const request = https.get(providerUrl(address), { signal, rejectUnauthorized: true, timeout: 10000,
      headers: { Accept: 'application/json', 'User-Agent': 'LocalProxyBridge/2.0' } }, response => {
      if (response.statusCode !== 200) { response.resume(); reject(new Error(`Provider returned HTTP ${response.statusCode}.`)); return; }
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) request.destroy(new Error('Provider response is too large.'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(new Error('Provider returned invalid JSON.')); }
      });
    });
    const deadline = setTimeout(() => request.destroy(new Error('Provider request timed out.')), 10000);
    request.once('close', () => clearTimeout(deadline));
    request.on('timeout', () => request.destroy(new Error('Provider request timed out.')));
    request.on('error', reject);
  });
}

function validateLocations(data) {
  if (!Array.isArray(data) || !data.length || data.length > 1000) throw new Error('Invalid location catalogue.');
  const aliases = new Set();
  return data.map(item => {
    for (const key of ['alias', 'location', 'country', 'continent', 'pacfile']) {
      if (typeof item[key] !== 'string' || !item[key] || item[key].length > 512) throw new Error('Invalid provider location.');
    }
    if (!/^[a-z\d_-]+$/i.test(item.alias) || aliases.has(item.alias)) throw new Error('Invalid or duplicate location identifier.');
    aliases.add(item.alias);
    return { alias: item.alias, location: item.location, country: item.country, continent: item.continent, pacfile: providerUrl(item.pacfile) };
  }).sort((first, second) => `${first.continent} ${first.location}`.localeCompare(`${second.continent} ${second.location}`));
}

function validateEndpoint(data, provider = true) {
  const proxy = data?.config?.mode === 'fixed_servers' ? data.config.rules?.singleProxy : null;
  if (!proxy || proxy.scheme !== 'https' || typeof proxy.host !== 'string' ||
    !/^(?=.{1,253}$)[a-z\d](?:[a-z\d.-]*[a-z\d])?$/i.test(proxy.host) ||
    !Number.isInteger(proxy.port) || proxy.port < 1 || proxy.port > 65535) throw new Error('Provider did not return a valid fixed HTTPS proxy.');
  if (provider && !/^[a-z\d.-]+\.cachezone\.net$/i.test(proxy.host)) throw new Error('Provider returned a proxy outside cachezone.net.');
  if (proxy.host.toLowerCase().replace(/\.$/, '') === 'localhost' || net.isIP(proxy.host) && proxy.host.startsWith('127.')) {
    throw new Error('A remote upstream server is required.');
  }
  return { host: proxy.host, port: proxy.port, scheme: 'https' };
}

class Catalog {
  constructor(directory, fetcher = fetchJson) {
    this.filename = path.join(directory, 'catalog.json');
    this.fetcher = fetcher;
    this.locations = [];
    this.endpoints = {};
    this.endpointUrls = {};
    this.updatedAt = 0;
    this.warning = null;
    this.refreshing = null;
    this.writing = Promise.resolve();
  }

  async load() {
    try {
      const saved = JSON.parse(await fs.readFile(this.filename, 'utf8'));
      this.locations = validateLocations(saved.locations);
      this.updatedAt = Number(saved.updatedAt) || 0;
      for (const [alias, endpoint] of Object.entries(saved.endpoints || {})) {
        const location = this.locations.find(item => item.alias === alias);
        if (!location) continue;
        this.endpoints[alias] = validateEndpoint({ config: { mode: 'fixed_servers', rules: { singleProxy: endpoint } } });
        this.endpointUrls[alias] = saved.endpointUrls?.[alias] || location.pacfile;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') this.warning = 'The cached catalogue could not be read. Refresh locations or use a manual endpoint.';
    }
    return this.view();
  }

  view() {
    return { locations: this.locations.map(({ pacfile, ...location }) => location), updatedAt: this.updatedAt,
      stale: Date.now() - this.updatedAt > 86400000, warning: this.warning };
  }

  async persist() {
    const result = this.writing.then(() => atomicJson(this.filename,
      { locations: this.locations, updatedAt: this.updatedAt, endpoints: this.endpoints, endpointUrls: this.endpointUrls }));
    this.writing = result.catch(() => {});
    return result;
  }

  async refresh(force = false) {
    if (!force && this.locations.length && Date.now() - this.updatedAt < 86400000) return this.view();
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      let failure;
      for (const address of CATALOG_URLS) {
        try {
          const locations = validateLocations(await this.fetcher(address));
          this.locations = locations;
          this.updatedAt = Date.now();
          this.warning = null;
          await this.persist();
          return this.view();
        } catch (error) { failure = error; }
      }
      this.warning = `Could not refresh locations. ${this.locations.length ? 'Using the saved catalogue.' : 'Try again or enter a manual HTTPS endpoint.'} ${failure.message}`;
      return this.view();
    })();
    try { return await this.refreshing; }
    finally { this.refreshing = null; }
  }

  async resolve(settings, signal, includeSource = false) {
    if (settings.manual) {
      return validateEndpoint({ config: { mode: 'fixed_servers', rules: { singleProxy:
        { host: settings.manualHost, port: settings.manualPort, scheme: 'https' } } } }, false);
    }
    const location = this.locations.find(item => item.alias === settings.location);
    if (!location) throw new Error('Select a server location and apply settings first.');
    const original = new URL(location.pacfile);
    const alternate = new URL(original);
    alternate.hostname = original.hostname === 'cachezone.net' ? 'cn.cachezone.net' : 'cachezone.net';
    const addresses = [original.href, alternate.href];
    let failure;
    for (const address of [...new Set(addresses)]) {
      try {
        const endpoint = validateEndpoint(await this.fetcher(address, signal));
        if (signal?.aborted) throw new Error('Connection cancelled.');
        this.endpoints[location.alias] = endpoint;
        this.endpointUrls[location.alias] = location.pacfile;
        await this.persist();
        return includeSource ? { ...endpoint, cached: false } : endpoint;
      } catch (error) {
        if (signal?.aborted) throw new Error('Connection cancelled.');
        failure = error;
      }
    }
    if (signal?.aborted) throw new Error('Connection cancelled.');
    if (this.endpoints[location.alias] && this.endpointUrls[location.alias] === location.pacfile) {
      return includeSource ? { ...this.endpoints[location.alias], cached: true } : { ...this.endpoints[location.alias] };
    }
    throw new Error(`Cannot load this server configuration: ${failure.message}`);
  }
}

module.exports = { Catalog, validateLocations, validateEndpoint, fetchJson, providerUrl };
