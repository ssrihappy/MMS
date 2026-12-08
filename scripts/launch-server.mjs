import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, openSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const directory = process.argv[2];
const stdout = openSync(resolve(directory, 'server.stdout.log'), 'w');
const stderr = openSync(resolve(directory, 'server.stderr.log'), 'w');
try {
  const child = spawn(process.execPath, [resolve(projectRoot, 'server/desktop.js'), '--production'], {
    cwd: projectRoot, env: { ...process.env, MMS_DATA_DIR: directory }, detached: true, windowsHide: true, stdio: ['ignore', stdout, stderr],
  });
  await once(child, 'spawn');
  child.unref();
  console.log(child.pid);
} finally {
  closeSync(stdout);
  closeSync(stderr);
}
