import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { windowsProtect } from './account-store.js';

export function createVault(directory,store) {
  const legacy=join(directory,'credentials.dpapi');
  const persistent=process.platform==='win32' && process.env.MMS_EPHEMERAL_AUTH!=='1';
  const persists = key => persistent || (process.env.MMS_EPHEMERAL_AUTH !== '1' && key.startsWith('mail:'));
  const temporary=new Map();
  let locked=false;
  function clearLegacy() {
    rmSync(legacy+'.tmp',{force:true});
    rmSync(legacy,{force:true});
  }
  if (persistent && existsSync(legacy)) {
    let entries;
    try { entries=JSON.parse(windowsProtect(readFileSync(legacy),true).toString()); }
    catch { locked=true; }
    if (entries) {
      store.db.exec('BEGIN IMMEDIATE');
      try {
        for (const [id,value] of Object.entries(entries)) store.put('credentials',{id,value});
        store.db.exec('COMMIT');
      } catch(error) { store.db.exec('ROLLBACK'); throw error; }
      clearLegacy();
    }
  }
  return {
    persistent, get locked(){return locked;},
    get(key) { return persists(key)?store.get('credentials',key)?.value ?? null:temporary.get(key) ?? null; },
    async set(key,value) {
      if (locked) throw Error('이전 자격증명을 열 수 없습니다. 저장할 때 사용한 Windows 계정에서 실행해 주세요.');
      if (!persists(key)) { if(value===null)temporary.delete(key); else temporary.set(key,value); }
      else if(value===null)store.remove('credentials',key);
      else store.put('credentials',{id:key,value});
    },
    clearSession() { clearLegacy(); temporary.clear(); locked=false; }
  };
}
