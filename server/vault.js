import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { windowsProtect } from './account-store.js';

export function createVault(directory,store) {
  const legacy=join(directory,'credentials.dpapi');
  const persistent=process.env.MMS_EPHEMERAL_AUTH!=='1';
  const temporary=new Map();
  let locked=false;
  function clearLegacy() {
    rmSync(legacy+'.tmp',{force:true});
    rmSync(legacy,{force:true});
  }
  if (process.platform==='win32' && persistent && existsSync(legacy)) {
    let entries;
    try { entries=JSON.parse(windowsProtect(readFileSync(legacy),true).toString()); }
    catch { locked=true; }
    if (entries) {
      store.db.exec('BEGIN IMMEDIATE');
      try {
        for (const [id,value] of Object.entries(entries)) store.put('credentials',{id,value});
        store.db.exec('COMMIT');
      } catch(error) { if (store.db.isTransaction) store.db.exec('ROLLBACK'); throw error; }
      clearLegacy();
    }
  }
  // SQLite transactions must see write failures synchronously, before COMMIT.
  function setSync(key,value) {
    if (locked) throw Error('이전 자격증명을 열 수 없습니다. 저장할 때 사용한 Windows 계정에서 실행해 주세요.');
    if (!persistent) { if(value===null)temporary.delete(key); else temporary.set(key,value); }
    else if(value===null)store.remove('credentials',key);
    else store.put('credentials',{id:key,value});
  }
  return {
    persistent, get locked(){return locked;},
    get(key) { return persistent?store.get('credentials',key)?.value ?? null:temporary.get(key) ?? null; },
    setSync,
    async set(key,value) { setSync(key,value); },
    clearSession() { clearLegacy(); temporary.clear(); locked=false; }
  };
}
