import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { Writable } from 'node:stream';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { createNativeAI } from '../server/native-ai.js';
import { runTerminalLogin } from '../server/native-login.js';

test('each remote login names the service account and starts only its own interactive CLI', async () => {
  const directory=mkdtempSync(join(tmpdir(),"mms user's data-"));
  const ai=createNativeAI(directory);
  for (const [provider,command] of [['claude','claude'],['gemini','agy']]) {
    const guide=await ai.login(provider,'terminal');
    assert.equal(guide.mode,'terminal');
    assert.ok(guide.account);
    assert.match(guide.command,/native-login\.js/);
    assert.ok(guide.command.includes(command));
    assert.ok(guide.command.includes(process.platform==='win32'?"mms user''s data-":"mms user'\\''s data-"));
    assert.equal(ai.status[provider].connected,false);
    if (process.platform==='linux' && process.getuid()!==0) {
      assert.match(guide.adminCommand,/^runuser -u /);
      assert.ok(guide.adminCommand.includes('SSH_CONNECTION="$SSH_CONNECTION"'));
    }
  }
  await assert.rejects(()=>ai.login('unknown','terminal'),/지원하지/);
  await assert.rejects(()=>ai.login('claude','invalid'),/방식/);
  assert.throws(()=>runTerminalLogin('other',directory),/claude 또는 agy/);
});

test('Gemini discovers signed-in models and extracts the final reply from the Antigravity CLI stream', async t=>{
  const directory=mkdtempSync(join(tmpdir(),'mms-native-ai-'));
  const binary=join(directory,process.platform==='win32'?'agy.exe':'agy');
  writeFileSync(binary,'');
  const originalPath=process.env.PATH;
  process.env.PATH=directory+delimiter+originalPath;
  let signedIn=false, message;
  const model='gemini-fixture-low';
  const stub=t.mock.method(childProcess,'execFile',(file,args,options,callback)=>{
    assert.equal(file,binary);
    let input='';
    const stdin=new Writable({
      write(chunk,encoding,done){input+=chunk;done();},
      final(done){
        if(args[0]==='models')callback(signedIn?null:Error('login required'),model+'    Gemini fixture (Low)\n');
        else{
          assert.equal(args[args.indexOf('--model')+1],model);
          assert.equal(args[args.indexOf('--effort')+1],'low');
          assert.equal(args[args.indexOf('--input-format')+1],'stream-json');
          assert.equal(args.includes('private fixture'),false);
          message=JSON.parse(input);
          callback(null,'{"event":"init"}\n{"event":"result","result":{"status":"SUCCESS","response":"reply"}}\n');
        }
        done();
      }
    });
    return {stdin};
  });
  syncBuiltinESMExports();
  try{
    const ai=createNativeAI(directory);
    await assert.rejects(ai.check('gemini'));
    assert.equal(ai.status.gemini.connected,false);
    signedIn=true;
    assert.deepEqual(await ai.check('gemini'),[{id:model,name:'Gemini fixture (Low)'}]);
    assert.equal(ai.status.gemini.connected,true);
    assert.equal(await ai.text('gemini',model,'Extract tasks',{body:'private fixture'},'low'),'reply');
    assert.equal(message.event,'user');
    assert.match(message.message.content,/Extract tasks\n.*private fixture/);
  }finally{
    process.env.PATH=originalPath;
    stub.mock.restore();
    syncBuiltinESMExports();
  }
});
