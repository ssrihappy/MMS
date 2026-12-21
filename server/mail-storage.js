import { promisify } from 'node:util';
import { deflate, deflateSync, inflateSync } from 'node:zlib';
import { availableBytes, workspaceHeadroom } from './storage.js';

const compress = promisify(deflate);
const minBytes = 1024;
const maxBytes = 64 * 1024 * 1024;
const canCompress = size => size >= minBytes && size <= maxBytes;
const worthwhile = (original, packed) => packed.length + 128 < original.length;

// Keep the original table readable and writable by existing installations. A separate
// table gives unambiguous encoding and size information even for arbitrary binary mail.
function hasPacked(db) {
  return !!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='mail_originals_deflate'").get();
}
function ensurePacked(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS main.mail_originals_deflate (
    mailbox TEXT NOT NULL, thread_id TEXT NOT NULL, bytes INTEGER NOT NULL, source BLOB NOT NULL,
    PRIMARY KEY(mailbox, thread_id))`);
}

// Do the expensive part of imports before acquiring the SQLite write lock.
export async function prepareOriginal(source) {
  if (!canCompress(source.length)) return {source};
  const packed = await compress(source);
  return worthwhile(source, packed) ? {source:packed, bytes:source.length} : {source};
}

function decode(source, bytes) {
  try {
    if (!Number.isSafeInteger(bytes) || !canCompress(bytes)) throw Error();
    const result = inflateSync(source, {maxOutputLength:bytes});
    if (result.length === bytes) return result;
  } catch { /* Do not expose data or zlib internals in an HTTP error. */ }
  throw Error('저장된 메일 원문의 무결성을 확인할 수 없습니다.');
}

export function originalIds(db, mailbox) {
  const sql = table => "SELECT thread_id FROM " + table + " WHERE mailbox=? AND thread_id NOT LIKE 'sent:%'";
  const query = sql('mail_originals');
  const rows = hasPacked(db)
    ? db.prepare(query + ' UNION ' + sql('mail_originals_deflate')).all(mailbox, mailbox)
    : db.prepare(query).all(mailbox);
  return rows.map(row => row.thread_id);
}

export function readOriginal(db, mailbox, id) {
  const row = db.prepare('SELECT source FROM mail_originals WHERE mailbox=? AND thread_id=?').get(mailbox,id);
  if (row) return Buffer.from(row.source.buffer, row.source.byteOffset, row.source.byteLength);
  if (!hasPacked(db)) return null;
  const packed = db.prepare('SELECT bytes,source FROM mail_originals_deflate WHERE mailbox=? AND thread_id=?').get(mailbox,id);
  return packed ? decode(packed.source, packed.bytes) : null;
}

export function writeOriginal(db, mailbox, id, {source, bytes}) {
  if (bytes) {
    ensurePacked(db);
    db.prepare('INSERT OR REPLACE INTO mail_originals_deflate VALUES (?,?,?,?)').run(mailbox,id,bytes,source);
    db.prepare('DELETE FROM mail_originals WHERE mailbox=? AND thread_id=?').run(mailbox,id);
  } else {
    db.prepare('INSERT OR REPLACE INTO mail_originals VALUES (?,?,?)').run(mailbox,id,source);
    if (hasPacked(db)) db.prepare('DELETE FROM mail_originals_deflate WHERE mailbox=? AND thread_id=?').run(mailbox,id);
  }
}

export function clearOriginals(db) {
  db.exec('DELETE FROM mail_originals');
  if (hasPacked(db)) db.exec('DELETE FROM mail_originals_deflate');
}

export function mailStorage(db) {
  const {page_size:page} = db.prepare('PRAGMA main.page_size').get();
  const mailBytes = page * db.prepare('PRAGMA main.page_count').get().page_count;
  const reusableBytes = page * db.prepare('PRAGMA main.freelist_count').get().freelist_count;
  const raw = db.prepare(`SELECT coalesce(sum(length(source)),0) AS bytes,
    count(*) FILTER (WHERE length(source) BETWEEN ? AND ?) AS candidates FROM mail_originals`).get(minBytes,maxBytes);
  const packed = hasPacked(db) ? db.prepare(`SELECT count(*) AS count, coalesce(sum(bytes-length(source)),0) AS saved,
    coalesce(sum(length(source)),0) AS bytes FROM mail_originals_deflate`).get() : {count:0,saved:0,bytes:0};
  return {mailBytes,reusableBytes,originalBytes:raw.bytes+packed.bytes,savedBytes:packed.saved,
    packedCount:packed.count,candidates:raw.candidates};
}

// Invoked explicitly, in a worker with a dedicated connection. Each original commits
// independently. Recheck the exact BLOB under the write lock before replacing it.
export function optimizeMail(db, dir) {
  const before = mailStorage(db);
  const last = db.prepare('SELECT max(rowid) AS id FROM mail_originals').get().id;
  const next = db.prepare(`SELECT rowid, mailbox, thread_id, length(source) AS size FROM mail_originals
    WHERE rowid>? AND rowid<=? AND length(source) BETWEEN ? AND ? ORDER BY rowid LIMIT 1`);
  const read = db.prepare('SELECT source FROM mail_originals WHERE rowid=? AND mailbox=? AND thread_id=?');
  let cursor = 0, compressed = 0, deferred = 0;
  while (cursor < last) {
    const row = next.get(cursor,last,minBytes,maxBytes);
    if (!row) break;
    const {rowid,mailbox,thread_id:id,size} = row;
    cursor = rowid;
    // Budget for both a replacement and its rollback journal. Never count root-only space.
    if ((availableBytes(dir) ?? 0) < workspaceHeadroom + 2 * size + 256 * 1024) { deferred++; continue; }
    const raw = read.get(rowid,mailbox,id)?.source;
    if (!raw || raw.length !== size) continue;
    const source = deflateSync(raw);
    if (!worthwhile(raw,source)) continue;
    if (!decode(source,size).equals(raw)) throw Error('메일 원문 압축 검증에 실패했습니다.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = read.get(rowid,mailbox,id)?.source;
      if (current && Buffer.compare(raw,current) === 0) {
        writeOriginal(db,mailbox,id,{source,bytes:size});
        compressed++;
      }
      db.exec('COMMIT');
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
  const {reusableBytes,mailBytes} = mailStorage(db);
  let needsSpace = false;
  if (reusableBytes) {
    if (db.prepare('PRAGMA main.auto_vacuum').get().auto_vacuum === 2) {
      while (db.prepare('PRAGMA main.freelist_count').get().freelist_count) {
        if ((availableBytes(dir) ?? 0) < workspaceHeadroom + 4 * 1024 * 1024) { needsSpace = true; break; }
        db.exec('PRAGMA main.incremental_vacuum(128)');
      }
    } else if ((availableBytes(dir) ?? 0) >= workspaceHeadroom + 2 * mailBytes) {
      // Converting older databases needs a full rebuild once. Never do it at startup.
      db.exec('PRAGMA main.auto_vacuum=INCREMENTAL; VACUUM main');
    } else needsSpace = true;
  }
  const after = mailStorage(db);
  return {compressed, deferred, needsSpace, savedBytes:after.savedBytes-before.savedBytes,
    releasedBytes:Math.max(0,before.mailBytes-after.mailBytes)};
}
