import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import manifest from '../package.json' with { type: 'json' };
import { latestRelease, newer, selectedVersion, stageRelease, updateDirectory } from '../server/release-update.js';

test('only newer stable releases from the official repository with a digest can be installed', async () => {
  assert.equal(newer('0.10.0','0.9.9'), true);
  for (const value of ['0.9.9','0.9.8','0.10.0-beta.1','../0.10.0']) assert.equal(newer(value,'0.9.9'),false);
  const lookup = data => latestRelease('0.9.9', async () => Response.json(data));
  assert.deepEqual(await lookup({tag_name:'v0.9.8'}), {version:'0.9.8',available:false});
  await assert.rejects(lookup({tag_name:'v0.10.0',prerelease:true}));
  await assert.rejects(lookup({tag_name:'v0.10.0',assets:[]}));
  const dir = await mkdtemp(join(tmpdir(),'mms-checksum-'));
  try {
    await assert.rejects(stageRelease(dir,{available:true,version:'0.10.0',size:3,digest:'sha256:'+'0'.repeat(64)},
      async () => new Response('bad')), /SHA-256/);
    assert.equal(await selectedVersion(dir,'0.9.9'),'0.9.9');
  } finally { await rm(dir,{recursive:true,force:true}); }
});

for (const scenario of ['cli','desktop','rollback']) {
  test('managed update: ' + scenario, {timeout:45000}, async () => {
    const dir = await mkdtemp(join(tmpdir(),'mms-update-test-'));
    const data = join(dir,'data');
    const directory = updateDirectory(data);
    const pkg = join(dir,'package');
    const archive = join(dir,'release.tgz');
    const version = '900.0.1';
    let child;
    try {
      await mkdir(pkg);
      await writeFile(join(pkg,'package.json'),JSON.stringify({...manifest,version}));
      await cp('server', join(pkg,'server'),{recursive:true});
      await cp('shared', join(pkg,'shared'),{recursive:true});
      if (scenario === 'rollback') await writeFile(join(pkg,'server/index.js'), 'process.exit(42);');
      await promisify(execFile)('tar',['-czf',archive,'-C',dir,'package']);
      // Production packages bundle dependencies. Keep the fixture small.
      await mkdir(directory,{recursive:true});
      await symlink(resolve('node_modules'),join(directory,'node_modules'),process.platform === 'win32' ? 'junction' : 'dir');
      const probe = createServer().listen(0,'127.0.0.1');
      await once(probe,'listening');
      const port = probe.address().port;
      await new Promise(resolve => probe.close(resolve));
      const env = {...process.env, PORT:String(port), MMS_DATA_DIR:data, MMS_EPHEMERAL_AUTH:'1',
        MMS_FIXTURE_VERSION:version,MMS_FIXTURE_PACKAGE:archive};
      child = spawn(process.execPath,['--import','./tests/fixtures/release-feed.js',...(scenario === 'desktop' ? ['server/desktop.js'] : ['bin/mms.mjs','start'])],
        {env,windowsHide:true,stdio:'ignore'});
      const base = 'http://127.0.0.1:' + port + '/api/updates';
      async function statusWhen(accept) {
        for (let i = 0; i < 150; i++) {
          if (child.exitCode !== null) throw Error('MMS exited: ' + child.exitCode);
          let status;
          try { status = await (await fetch(base)).json(); } catch { }
          if (status?.active && accept(status)) return status;
          await delay(100);
        }
        assert.fail('Timed out waiting for the running version');
      }
      if (scenario !== 'desktop') {
        await statusWhen(s => s.current === manifest.version);
        const check = await fetch(base+'/check',{method:'POST'});
        assert.deepEqual(await check.json(),{version,available:true});
        const apply = v => fetch(base+'/apply',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({version:v})});
        assert.equal((await apply('900.0.0')).status,409);
        assert.equal((await apply(version)).status,202);
      }
      await statusWhen(s => scenario === 'rollback' ? s.current === manifest.version && s.notice.includes(version) : s.current === version);
      const expected = scenario === 'rollback' ? manifest.version : version;
      assert.equal(await selectedVersion(directory,manifest.version),expected);
      assert.equal((await promisify(execFile)(process.execPath,['bin/mms.mjs','--version'],{env})).stdout.trim(),expected);
    } finally {
      if (child && child.exitCode === null) { const exit = once(child,'exit'); child.kill(); await exit; }
      await rm(directory,{recursive:true,force:true,maxRetries:3,retryDelay:200});
      await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:200});
    }
  });
}
