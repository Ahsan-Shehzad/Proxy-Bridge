#!/usr/bin/env node
'use strict';

const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { normalizeExclusions } = require('../ios/lib/exclusions');
const { Catalog } = require('./lib/catalog');
const { readTerminalLine } = require('../ios/lib/prompt');
const { exportProfile } = require('../ios/export-shadowrocket');
const { buildProfile, credentialField } = require('./lib/profile');

function defaultDirectory() {
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'LocalProxyBridgeClash');
}

function parseArguments(args) {
  const root = defaultDirectory();
  const options = { template: false, help: false, cacheDirectory: root, output: null };
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === '--template') options.template = true;
    else if (flag === '--help' || flag === '-h') options.help = true;
    else if (flag === '--output' || flag === '--cache-dir' || flag === '--exclusions') {
      if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Missing path after --output or --cache-dir.');
      options[flag === '--output' ? 'output' : flag === '--exclusions' ? 'exclusionsFile' : 'cacheDirectory'] = path.resolve(args[++index]);
    } else throw new Error('Unknown option. Use --help. Credentials are accepted only at the interactive prompts.');
  }
  options.output ||= path.join(root, 'exports', options.template ? 'VPNAC-Clash.template.yaml' : 'VPNAC-Clash.yaml');
  if (!['.yaml', '.yml'].includes(path.extname(options.output).toLowerCase())) throw new Error('The output filename must end in .yaml or .yml.');
  return options;
}

async function main(args = process.argv.slice(2)) {
  const options = parseArguments(args);
  if (options.help) {
    console.log('VPN.AC -> Clash Verge Rev exporter (Node.js 22+)\n\n' +
      '  node export-clash.js [--output <file.yaml>] [--cache-dir <folder>] [--exclusions <file.json>]\n' +
      '  node export-clash.js --template [--output <file.yaml>]\n\n' +
      'Prompts locally for VPN service credentials; password input is hidden.\n' +
      'The private YAML contains credentials. Template mode uses placeholders.\n' +
      'Import the private YAML as a local profile in Clash Verge Rev, then select Rule mode.');
    return;
  }
  let exclusions;
  if (options.exclusionsFile) {
    if ((await fs.stat(options.exclusionsFile)).size > 16000) throw new Error('Exclusions file is too large.');
    exclusions = normalizeExclusions(JSON.parse(await fs.readFile(options.exclusionsFile, 'utf8')));
  }
  if (!options.template && (!process.stdin.isTTY || !process.stdout.isTTY)) {
    throw new Error('Open an interactive terminal or double-click export-clash.bat. Use --template for a credential-free preview.');
  }
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    console.log('Resolving all current VPN.AC locations over verified HTTPS...');
    const result = await exportProfile({ catalog: new Catalog(options.cacheDirectory), output: options.output,
      template: options.template, signal: abort.signal,
      profileBuilder: (entries, credentials, settings) => buildProfile(entries, credentials, { ...settings, exclusions }),
      progress: (done, total) => { if (done === total || done % 10 === 0) console.log(`Processed ${done}/${total} location requests.`); },
      getCredentials: async () => {
        console.log('\nThe export contains your credentials in plaintext. Keep it private.\nUse your VPN SERVICE login, not your billing login.');
        const username = await readTerminalLine('VPN service username: ', { signal: abort.signal });
        credentialField(username, 'username');
        const password = await readTerminalLine('VPN service password (hidden): ', { secret: true, signal: abort.signal });
        credentialField(password, 'password');
        return { username, password };
      }
    });
    for (const warning of result.warnings) console.log(`Warning: ${warning}`);
    console.log(`\n${result.template ? 'TEMPLATE' : 'PRIVATE EXPORT'}: ${result.count} HTTPS locations. Initial selection: ${result.selected}.`);
    console.log(`Saved to: ${result.output}`);
    console.log('Clash Verge Rev: import as a local profile, activate it, use Rule mode, and choose a server in VPNAC.');
    console.log(`Guide: ${path.join(__dirname, 'README.md')}`);
  } finally {
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
}

if (require.main === module) main().catch(error => {
  console.error(`\nExport failed: ${error.message}`);
  process.exitCode = 1;
});

module.exports = { defaultDirectory, parseArguments, main };
