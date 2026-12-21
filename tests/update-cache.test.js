import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { folderBytes, inspectUpdates, inventory, scanUpdates } from '../server/update-cache.js';
import manifest from '../package.json' with {type:'json'};

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'mms-old-versions-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  const add=(version,name=manifest.name)=>{
    const root=join(dir,version);
    for(const sub of ['server','dist','bin'])mkdirSync(join(root,sub),{recursive:true});
    writeFileSync(join(root,'package.json'),JSON.stringify({name,version}));
    for(const file of ['server/index.js','dist/index.html','bin/mms.mjs'])writeFileSync(join(root,file),file);
    writeFileSync(join(root,'bundle.sha256'),inventory(root).digest+'\n');
    return root;
  };
  return {dir,add};
}

test('cache cleanup needs confirmed activation and retains previous, fallback, current and newer versions',async t=>{
  const {dir,add}=setup(t);
  const current='1.10.0';
  for(const v of ['1.0.0','1.2.0','1.3.1','1.9.0',current,'1.11.0']) add(v);
  const apply={current,apply:true,previous:'1.2.0'};
  assert.deepEqual(inspectUpdates(dir,apply).removed,[]);
  writeFileSync(join(dir,'active'),'1.9.0');
  assert.deepEqual(inspectUpdates(dir,apply).removed,[]);
  writeFileSync(join(dir,'active'),current);
  const dry=inspectUpdates(dir,{...apply,apply:false});
  assert.deepEqual(dry.eligible,['1.3.1','1.0.0']);
  assert.deepEqual(dry.removed,[]);
  const result=await scanUpdates(dir,apply);
  assert.deepEqual(result.removed,dry.eligible);
  assert.equal(result.versions,4);
  assert.ok(result.bytes<dry.bytes);
  for(const v of ['1.2.0','1.9.0',current,'1.11.0']) assert.ok(existsSync(join(dir,v,'package.json')));
  assert.deepEqual(inspectUpdates(dir,apply).removed,[]);
  assert.deepEqual(inspectUpdates(dir,{current,apply:true}).removed,[]);
  assert.ok(existsSync(join(dir,'1.2.0','package.json')));
});

test('added or changed files, unknown applications, missing receipt and links are protected',t=>{
  const {dir,add}=setup(t);
  const current='2.0.0';
  add(current);add('1.9.0');
  writeFileSync(join(dir,'active'),current);
  const custom=add('1.8.0');
  writeFileSync(join(custom,'server','extra.txt'),'extra');
  writeFileSync(join(add('1.7.0'),'server','index.js'),'edited');
  rmSync(join(add('1.6.0'),'bundle.sha256'));
  add('1.5.0','other');
  const link=process.platform==='win32'?'junction':'dir';
  symlinkSync(custom,join(add('1.4.0'),'nested'),link);
  symlinkSync(custom,join(dir,'1.3.0'),link);
  add('1.2.0-beta');add('0.2.6');
  const report=inspectUpdates(dir,{current,apply:true});
  assert.deepEqual(report.removed,[]);
  assert.equal(report.skipped.length,5);
  assert.equal(readFileSync(join(custom,'server','extra.txt'),'utf8'),'extra');
  assert.ok(existsSync(join(dir,'1.7.0','server','index.js')));
  assert.ok(existsSync(join(dir,'1.5.0','package.json')));
});

test('standalone recovery defaults to dry run and disk report does not follow links or double count hard links',t=>{
  const {dir,add}=setup(t);
  const current='2.0.0';
  add(current);add('1.9.0');add('1.8.0');
  writeFileSync(join(dir,'active'),current);
  const area=join(dir,'other');
  mkdirSync(area);
  writeFileSync(join(area,'first'),'bytes');
  linkSync(join(area,'first'),join(area,'second'));
  symlinkSync(join(dir,current),join(area,'linked'),process.platform==='win32'?'junction':'dir');
  assert.equal(folderBytes(area),5);
  const run=args=>JSON.parse(execFileSync(process.execPath,['server/update-cache.js',dir,...args],{windowsHide:true}));
  if(process.getuid?.()===0) return;
  assert.deepEqual(run([]).eligible,['1.8.0']);
  assert.ok(existsSync(join(dir,'1.8.0')));
  assert.deepEqual(run(['--apply']).removed,['1.8.0']);
});
