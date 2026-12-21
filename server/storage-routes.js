import { statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { isStorageFull, storageMessage, volumeInfo, workspaceHeadroom } from './storage.js';
import { mailStorage, optimizeMail } from './mail-storage.js';

if (!isMainThread && workerData?.optimizeDirectory) {
  const dir = workerData.optimizeDirectory;
  const db = new DatabaseSync(join(dir,'mms.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON');
    parentPort.postMessage({result:optimizeMail(db,dir)});
  } catch (error) {
    parentPort.postMessage({error:isStorageFull(error) ? storageMessage(dir) :
      '저장 공간 최적화를 중단했습니다. 서버의 여유 공간과 데이터베이스 상태를 확인해 주세요.'});
  } finally { db.close(); }
}

export function registerStorage(app, dir, db, inspectUpdates, busy) {
  let job = {running:false};
  app.get('/api/storage', async (req,res) => {
    res.set('Cache-Control','no-store');
    if (job.running) return res.json({job});
    const updates = await inspectUpdates().catch(() => null);
    const workBytes = statSync(join(dir,'workspace.sqlite')).size;
    const accountBytes = statSync(join(dir,'accounts.sqlite')).size;
    res.json({job, ...volumeInfo(dir), ...mailStorage(db), workBytes, accountBytes,
      reserveBytes:workspaceHeadroom, updateBytes:updates?.bytes ?? null,
      updateCount:updates?.versions ?? null, skippedUpdates:updates?.skipped.length ?? null,
      browserBytes:updates?.browserBytes ?? null, installBytes:updates?.installBytes});
  });
  app.post('/api/storage/optimize', (req,res) => {
    if (!req.is('application/json') || req.body?.confirm !== 'optimize')
      return res.status(400).json({error:'저장 공간 최적화를 확인해 주세요.'});
    if (job.running || busy()) return res.status(409).json({error:'진행 중인 작업이 끝난 뒤 다시 시도해 주세요.'});
    const worker = new Worker(new URL(import.meta.url), {workerData:{optimizeDirectory:dir}});
    job = {running:true};
    let outcome;
    worker.once('message', message => { outcome = message; });
    worker.once('error', () => { outcome = null; });
    worker.once('exit', () => {
      job = {running:false, ...outcome};
      if (!outcome) job.error = '최적화를 완료하지 못했습니다. 서버 상태를 확인해 주세요.';
    });
    res.status(202).json({job});
  });
  return () => job.running;
}
