import { statfsSync } from 'node:fs';

const MiB = 1024 * 1024;
// Even a DELETE needs a rollback journal beside workspace.sqlite.
export const workspaceHeadroom = 32 * MiB;

export function volumeInfo(dir) {
  try {
    const {bavail,bsize,blocks,files,ffree} = statfsSync(dir);
    // The service cannot use blocks reserved for the filesystem owner.
    return {availableBytes:bsize>0 ? Math.max(0,bavail)*bsize : null,
      totalBytes:blocks>0 ? blocks*bsize : null, freeFiles:files>0 ? ffree : null};
  } catch {
    // Some filesystems do not report capacity. Let SQLite handle the write.
    return {availableBytes:null, totalBytes:null, freeFiles:null};
  }
}

export function availableBytes(dir) { return volumeInfo(dir).availableBytes; }

export function checkUpdateSpace(dir, bytes) {
  const free = availableBytes(dir);
  if (free !== null && free < bytes + workspaceHeadroom) {
    throw Object.assign(Error('업데이트를 설치할 공간이 부족합니다. 서버 저장 공간을 확보한 뒤 다시 시도해 주세요.'), {code:'storage_low', status:507});
  }
}

export function checkMailSpace(dir, incomingBytes = 0) {
  const {availableBytes:free,freeFiles} = volumeInfo(dir);
  if (freeFiles === 0) throw Object.assign(Error('MMS 서버에 새 파일을 만들 수 없습니다. 남은 inode 수를 확인해 주세요.'), {code:'storage_low', status:507});
  // Allow some extra pages for indexes, sync metadata and the rollback journal.
  const required = incomingBytes + workspaceHeadroom + (incomingBytes ? 128 * 1024 : 0);
  if (free === null || free >= required) return;
  const message = `MMS 서버의 여유 공간이 부족해 메일 저장을 보류했습니다. 현재 ${Math.floor(free / MiB)} MiB, 필요 ${Math.ceil(required / MiB)} MiB 이상입니다. 공간을 확보한 뒤 다시 시도해 주세요.`;
  throw Object.assign(Error(message), {code:'storage_low', status:507});
}

export function isStorageFull(error) {
  return error.code === 'ENOSPC' || error.code === 'EDQUOT' ||
    (error.code === 'ERR_SQLITE_ERROR' && error.errcode === 13); // SQLITE_FULL
}

export function storageMessage(dir) {
  const free = availableBytes(dir);
  const space = free === null ? '' : ` (데이터 폴더 여유 공간 ${Math.floor(free / MiB)} MiB)`;
  return `MMS 서버의 저장 공간 또는 데이터베이스 용량 한도에 도달했습니다${space}. 서버의 여유 공간과 할당량을 확인한 뒤 다시 시도해 주세요.`;
}
