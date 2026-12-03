#!/usr/bin/env node
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import manifest from '../package.json' with { type: 'json' };

const usage = `MMS ${manifest.version}
  mms start [--port 4317] [--data-dir PATH]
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
  if (values.version) return console.log(manifest.version);
  if (values.help || !positionals.length) return console.log(usage);
  if (positionals.length !== 1 || positionals[0] !== 'start') throw Error(usage);
  const dataHome = process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'MMS', 'data')
    : join(isAbsolute(process.env.XDG_DATA_HOME || '') ? process.env.XDG_DATA_HOME : join(homedir(), '.local', 'share'), 'mms');
  process.env.MMS_DATA_DIR = resolve(values['data-dir'] || process.env.MMS_DATA_DIR || dataHome);
  if (values.port !== undefined) process.env.PORT = values.port;
  if (process.platform !== 'win32') process.umask(0o077);
  process.env.NODE_ENV = 'production';
  await import('../server/index.js');
}

main().catch(error => {
  console.error('MMS:', error.message);
  process.exitCode = 1;
});

