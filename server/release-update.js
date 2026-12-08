import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import manifest from '../package.json' with { type: 'json' };

const execute = promisify(execFile);
export const repository = 'https://github.com/ssrihappy/MMS';
const stable = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

export function newer(version, current) {
  if (!stable.test(version) || !stable.test(current)) return false;
  const parts = current.split('.').map(Number);
  for (const [i, part] of version.split('.').entries()) {
    if (+part !== parts[i]) return +part > parts[i];
  }
  return false;
}

export async function latestRelease(current, request = fetch) {
  const response = await request('https://api.github.com/repos/ssrihappy/MMS/releases/latest', {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'MMS/' + current },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw Error('GitHub 릴리스를 확인할 수 없습니다 (HTTP ' + response.status + ').');
  const release = await response.json();
  const version = String(release.tag_name).slice(1);
  if (release.draft || release.prerelease || release.tag_name !== 'v' + version || !stable.test(version)) {
    throw Error('정식 버전 정보를 확인할 수 없습니다.');
  }
  if (!newer(version, current)) return { version, available: false };
  const name = manifest.name + '-' + version + '.tgz';
  const url = repository + '/releases/download/v' + version + '/' + name;
  const asset = release.assets?.find(item => item.name === name && item.browser_download_url === url);
  if (!asset || !/^sha256:[a-f0-9]{64}$/.test(asset.digest) || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 128 * 1024 * 1024) {
    throw Error('검증할 수 있는 MMS 업데이트 패키지가 없습니다.');
  }
  return { version, available: true, url, digest: asset.digest, size: asset.size };
}

export function updateDirectory(dataDirectory) {
  // A root CLI invocation must never execute an overlay writable by the service account.
  if (process.getuid?.() === 0) {
    const key = createHash('sha256').update(resolve(dataDirectory)).digest('hex');
    return join(userInfo().homedir, '.local', 'share', 'mms-updates', key);
  }
  return resolve(dataDirectory, 'updates');
}

export async function selectedVersion(directory, base) {
  try {
    const version = (await readFile(join(directory, 'active'), 'utf8')).trim();
    if (newer(version, base)) return version;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return base;
}

export function selectVersion(directory, version) {
  const temporary = join(directory, '.active-' + randomUUID());
  writeFileSync(temporary, version, { mode: 0o600 });
  renameSync(temporary, join(directory, 'active'));
}

export async function stageRelease(directory, release, request = fetch) {
  if (!release.available || !stable.test(release.version)) throw Error('설치할 새 버전이 없습니다.');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(directory, '.download-'));
  try {
    const response = await request(release.url, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw Error('업데이트 다운로드 실패 (HTTP ' + response.status + ').');
    const chunks = [];
    let size = 0;
    const hash = createHash('sha256');
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > release.size) throw Error('업데이트 파일 크기가 다릅니다.');
      hash.update(chunk);
      chunks.push(chunk);
    }
    if (size !== release.size || 'sha256:' + hash.digest('hex') !== release.digest) throw Error('업데이트 파일 SHA-256 검증에 실패했습니다.');
    const archive = join(stage, 'release.tgz');
    const app = join(stage, 'app');
    await writeFile(archive, Buffer.concat(chunks));
    await mkdir(app);
    await execute('tar', ['-xzf', archive, '--strip-components=1', '-C', app], { windowsHide: true, timeout: 60000 });
    const info = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'));
    if (info.name !== manifest.name || info.version !== release.version) throw Error('패키지 버전이 일치하지 않습니다.');
    // Same-version downloads arrive fully verified and are published by atomic rename.
    try { await rename(app, join(directory, release.version)); }
    catch (error) {
      if (!['EEXIST','ENOTEMPTY','EPERM'].includes(error.code)) throw error;
      const existing = JSON.parse(await readFile(join(directory, release.version, 'package.json'), 'utf8'));
      if (existing.version !== info.version || existing.name !== info.name) throw error;
    }
  } finally { await rm(stage, { recursive: true, force: true, maxRetries: 3 }); }
}
