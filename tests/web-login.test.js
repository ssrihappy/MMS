import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWebLogin } from '../server/web-login.js';

test('web sign-in accepts only the current callback and completes through the CLI', {skip:process.platform==='win32'}, async () => {
  const dir=await mkdtemp(join(tmpdir(),'mms-web-test-'));
  const login=createWebLogin(dir);
  const fixture=join(dir,'fixture.mjs');
  try {
    await writeFile(fixture, `#!/usr/bin/env node
import http from 'node:http';
import {execFileSync} from 'node:child_process';
import readline from 'node:readline';
if (process.argv[2]==='auth') {
  const server=http.createServer((req,res)=>{
    const ok=new URL(req.url,'http://localhost').searchParams.get('code')==='accepted';
    res.end('ok',()=>server.close(()=>process.exit(ok?0:1)));
  });
  server.listen(0,'127.0.0.1',()=>{
    const url=new URL('https://claude.com/cai/oauth/authorize');
    url.searchParams.set('redirect_uri','http://localhost:'+server.address().port+'/callback');
    url.searchParams.set('state','claude-test-state');
    execFileSync(process.env.BROWSER,[url.href]);
  });
} else {
  const url=new URL('https://accounts.google.com/o/oauth2/auth');
  url.searchParams.set('redirect_uri','https://antigravity.google/oauth-callback');
  url.searchParams.set('state','gemini-test-state');
  console.log(url.href);
  readline.createInterface({input:process.stdin}).once('line',line=>process.exit(line==='accepted'?0:1));
}`,{mode:0o700});
    const c=await login.start('claude',fixture);
    assert.equal(c.mode,'web');
    await assert.rejects(()=>login.complete('claude',c.id,'http://localhost:1234/callback?code=accepted&state=claude-test-state'));
    await assert.rejects(async()=>login.completeClaudeCallback(new URLSearchParams('code=accepted&state=wrong')));
    assert.deepEqual(await login.completeClaudeCallback(new URLSearchParams('code=accepted&state=claude-test-state')),{ok:true});
    await assert.rejects(async()=>login.completeClaudeCallback(new URLSearchParams('code=accepted&state=claude-test-state')));
    const g=await login.start('gemini',fixture);
    await assert.rejects(()=>login.complete('gemini','expired','accepted'));
    assert.deepEqual(await login.complete('gemini',g.id,'accepted'),{ok:true});
  } finally {login.close();await rm(dir,{recursive:true,force:true});}
});
