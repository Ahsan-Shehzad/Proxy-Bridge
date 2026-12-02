'use strict';

const path = require('node:path');
const os = require('node:os');
const { Catalog: PublicCatalog } = require('../../ios/lib/catalog');

class Catalog extends PublicCatalog {
  constructor(directory, options = {}) {
    super(directory, options);
    this.fallbackDirectory = options.fallbackDirectory || path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'LocalProxyBridgeIOS');
  }

  async load() {
    await super.load();
    if (path.resolve(this.fallbackDirectory, 'catalog.json').toLowerCase() === this.filename.toLowerCase()) return;
    // This file contains only public endpoints; never open either app's private
    // exports or credential stores. The inherited loader revalidates all data.
    const saved = new PublicCatalog(this.fallbackDirectory);
    await saved.load();
    if (!this.locations.length && saved.locations.length) {
      this.locations = saved.locations;
      this.updatedAt = saved.updatedAt;
    }
    for (const [alias, endpoint] of Object.entries(saved.endpoints)) {
      if (!this.endpoints[alias]) this.endpoints[alias] = { ...endpoint };
    }
    // resolve() still tries both live URLs first, checks configUrl matches, and
    // reports a dated warning before returning any of these cached endpoints.
  }
}

module.exports = { Catalog };
