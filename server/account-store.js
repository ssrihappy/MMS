import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function windowsProtect(bytes, decrypt=false) {
  const method=decrypt?'Unprotect':'Protect';
  const script=`$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${method}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))`;
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
    input:Buffer.from(bytes).toString('base64'),encoding:'utf8',windowsHide:true,timeout:15000
  });
  if (result.status!==0 || !result.stdout) throw Error('암호화된 계정 설정을 열 수 없습니다. 저장한 Windows 사용자로 실행해 주세요.');
  return Buffer.from(result.stdout.trim(),'base64');
}

function readKey(db,dir) {
  if (process.platform==='win32') {
    const existing=db.prepare('SELECT wrapped FROM accounts.keyring WHERE id=1').get();
    return existing ? windowsProtect(existing.wrapped,true) : null;
  }
  try { return readFileSync(join(dir,'accounts.key')); }
  catch(error) { if(error.code!=='ENOENT')throw error; return null; }
}

function encryptionKey(db,dir) {
  // Even an empty IMMEDIATE transaction across attached databases can require
  // a super-journal at COMMIT. Do not lock for writing just to read an existing key.
  const existing=readKey(db,dir);
  if (existing?.length===32) return existing;
  db.exec('BEGIN IMMEDIATE');
  try {
    let key=readKey(db,dir);
    if (key && key.length!==32) throw Error('계정 설정 암호화 키를 확인할 수 없습니다.');
    if (!key) {
      if (db.prepare('SELECT 1 FROM accounts.entries LIMIT 1').get()) throw Error('계정 설정 암호화 키가 없습니다.');
      key=randomBytes(32);
      if (process.platform==='win32') db.prepare('INSERT INTO accounts.keyring VALUES (1,?)').run(windowsProtect(key));
      else writeFileSync(join(dir,'accounts.key'),key,{flag:'wx',mode:0o600});
    }
    db.exec('COMMIT');
    return key;
  } catch(error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error; }
}

export function accountRecord(kind,id) {
  return kind==='settings' || kind==='credentials' ||
    (kind==='meta' && (['mail-accounts','pop3-account','browser-oauth-v1'].includes(id) || /^(oauth-|ai-models-)/.test(id))) ||
    (kind.endsWith('/meta') && id==='profile');
}

export function openAccountStore(db,dir) {
  db.prepare('ATTACH DATABASE ? AS accounts').run(join(dir,'accounts.sqlite'));
  db.exec(`PRAGMA accounts.secure_delete=ON;
    CREATE TABLE IF NOT EXISTS accounts.keyring(id INTEGER PRIMARY KEY, wrapped BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS accounts.entries(bucket BLOB, lookup BLOB, payload BLOB NOT NULL, PRIMARY KEY(bucket,lookup));`);
  const key=encryptionKey(db,dir);
  const hash=(...parts)=>createHmac('sha256',key).update(JSON.stringify(parts)).digest();
  const get=db.prepare('SELECT lookup,payload FROM accounts.entries WHERE bucket=? AND lookup=?');
  const list=db.prepare('SELECT lookup,payload FROM accounts.entries WHERE bucket=?');
  const put=db.prepare('INSERT OR REPLACE INTO accounts.entries VALUES (?,?,?)');
  const remove=db.prepare('DELETE FROM accounts.entries WHERE bucket=? AND lookup=?');
  function decode({lookup,payload}) {
    const decipher=createDecipheriv('aes-256-gcm',key,payload.subarray(0,12));
    decipher.setAAD(lookup);
    decipher.setAuthTag(payload.subarray(12,28));
    return JSON.parse(Buffer.concat([decipher.update(payload.subarray(28)),decipher.final()]).toString());
  }
  return {
    get(kind,id) { const row=get.get(hash(kind),hash(kind,id)); return row?decode(row):null; },
    list(kind) { return list.all(hash(kind)).map(decode); },
    put(kind,item) {
      const iv=randomBytes(12), lookup=hash(kind,item.id);
      const cipher=createCipheriv('aes-256-gcm',key,iv);
      cipher.setAAD(lookup);
      const data=Buffer.concat([cipher.update(JSON.stringify(item),'utf8'),cipher.final()]);
      put.run(hash(kind),lookup,Buffer.concat([iv,cipher.getAuthTag(),data]));
      return item;
    },
    remove(kind,id) { return remove.run(hash(kind),hash(kind,id)); }
  };
}
