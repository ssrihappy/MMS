#!/usr/bin/env node
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import manifest from '../package.json' with { type: 'json' };

const usage = `MMS ${manifest.version}
  mms start [--port 4317] [--data-dir PATH]
  mms login <claude|agy> [--data-dir PATH]
  mms --version

PORT and MMS_DATA_DIR also set the port and data directory.
Open the loopback URL printed at startup. Press Ctrl+C to stop.`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      port: { type: 'string' },
      'data-dir': { type: 'string' },
    },
  });
  if (!values.version && (values.help || !positionals.length)) return console.log(usage);
  const dataHome = process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'MMS', 'data')
    : join(isAbsolute(process.env.XDG_DATA_HOME || '') ? process.env.XDG_DATA_HOME : join(homedir(), '.local', 'share'), 'mms');
  process.env.MMS_DATA_DIR = resolve(values['data-dir'] || process.env.MMS_DATA_DIR || dataHome);
  const { selectedVersion, updateDirectory } = await import('../server/release-update.js');
  const directory = updateDirectory(process.env.MMS_DATA_DIR);
  const active = await selectedVersion(directory, manifest.version);
  if (values.version) return console.log(active);
  if (process.platform !== 'win32') process.umask(0o077);
  if (positionals[0] === 'login' && positionals.length === 2 && !values.port) {
    const { runTerminalLogin } = await import(active === manifest.version ? '../server/native-login.js' : pathToFileURL(join(directory, active, 'server', 'native-login.js')).href);
    process.exitCode = runTerminalLogin(positionals[1], process.env.MMS_DATA_DIR);
    return;
  }
  if (positionals.length !== 1 || positionals[0] !== 'start') throw Error(usage);
  if (values.port !== undefined) process.env.PORT = values.port;
  process.env.NODE_ENV = 'production';
  const { startManaged } = await import('../server/managed-start.js');
  await startManaged();
}

main().catch(error => {
  console.error('MMS:', error.message);
  process.exitCode = 1;
});

