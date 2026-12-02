const path = require('node:path');
const fs = require('node:fs');
const local = path.join(__dirname, '..', 'ios', 'lib', 'exclusions.js');
module.exports = require(fs.existsSync(local) ? local : path.join(process.resourcesPath, 'exporters', 'ios', 'lib', 'exclusions.js'));
