import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, open, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));

test('Windows launchers start once, stop only their own server and preserve occupied ports', { skip: process.platform !== 'win32' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mms-launchers-'));
  const statePath = join(directory, 'server-process.json');
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const environment = { ...process.env, PORT: String(port), MMS_DATA_DIR: directory, MMS_EPHEMERAL_AUTH: '1' };
  let sequence = 0;
  const run = async action => {
    const name = join(directory, 'control-' + sequence++);
    const stdout = await open(name + '.stdout.log', 'w');
    const stderr = await open(name + '.stderr.log', 'w');
    // Observe the launcher process exiting, independently of inherited Windows handles.
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', '& $env:MMS_TEST_LAUNCHER --no-pause; exit $LASTEXITCODE'], {
      cwd: tmpdir(), env: { ...environment, MMS_TEST_LAUNCHER: join(projectRoot, action + '-server.cmd') },
      windowsHide: true, stdio: ['ignore', stdout.fd, stderr.fd],
    });
    const timer = setTimeout(() => child.kill(), 30000);
    try {
      const [code] = await once(child, 'exit');
      const result = { stdout: await readFile(name + '.stdout.log', 'utf8'), stderr: await readFile(name + '.stderr.log', 'utf8') };
      if (code !== 0) throw Object.assign(Error('Launcher exited with code ' + code), result);
      return result;
    } finally {
      clearTimeout(timer); await stdout.close(); await stderr.close();
    }
  };
  const readState = async () => JSON.parse(await readFile(statePath, 'utf8'));
  let unrelated, occupied;
  try {
    const beforeStart = Date.now();
    const started = await run('start');
    assert.ok(Date.now() - beforeStart < 30000, 'Launcher must finish without waiting for inherited pipes to close');
    assert.match(started.stdout, new RegExp('Server started at http://127.0.0.1:' + port));
    const original = await readState();
    assert.equal(original.port, port);
    const response = await fetch(`http://127.0.0.1:${port}/api/state`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).settings.mailMode, 'pop3');
    // Concurrent repeat clicks share the existing server and keep its process record.
    for (const result of await Promise.all([run('start'), run('start')])) assert.match(result.stdout, /already running/);
    assert.equal((await readState()).pid, original.pid);
    assert.match((await run('stop')).stdout, /Server stopped/);
    assert.throws(() => process.kill(original.pid, 0), { code: 'ESRCH' });
    await assert.rejects(() => readFile(statePath), { code: 'ENOENT' });
    assert.match((await run('stop')).stdout, /already stopped/);

    // Simulate a reused PID with a matching start time but a different command.
    unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
    await once(unrelated, 'spawn');
    const time = await execute('powershell.exe', ['-NoProfile', '-Command', '(Get-Process -Id $env:MMS_TEST_PID).StartTime.ToUniversalTime().Ticks.ToString()'], {
      env: { ...process.env, MMS_TEST_PID: String(unrelated.pid) }, windowsHide: true,
    });
    await writeFile(statePath, JSON.stringify({ ...original, pid: unrelated.pid, startedAt: time.stdout.trim() }));
    assert.match((await run('stop')).stdout, /already stopped/);
    assert.equal(unrelated.exitCode, null);
    assert.doesNotThrow(() => process.kill(unrelated.pid, 0));

    occupied = createServer((req, res) => res.end('Other server'));
    await new Promise(resolve => occupied.listen(port, '127.0.0.1', resolve));
    await assert.rejects(() => run('start'), error => {
      assert.match(error.stdout, /already in use/);
      return true;
    });
    assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), 'Other server');
    await assert.rejects(() => readFile(statePath), { code: 'ENOENT' });
  } finally {
    await run('stop');
    if (occupied) await new Promise(resolve => occupied.close(resolve));
    if (unrelated && unrelated.exitCode === null) {
      const ended = once(unrelated, 'exit'); unrelated.kill(); await ended;
    }
  }
});
