// This file also runs on its own, before a disk-constrained LXC can install the update.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

export const stable = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
export function newer(version, current) {
  if (!stable.test(version) || !stable.test(current)) return false;
  const parts = current.split('.').map(Number);
  for (const [i, part] of version.split('.').entries()) {
    if (+part !== parts[i]) return +part > parts[i];
  }
  return false;
}

// Fingerprints of the unpacked, published .tgz files predating bundle.sha256.
const legacy = {
  '0.1.7': '125bd8116749ce5ac6a035175f0812c20a89e1b9b9145c44630dcdfd6fcf2d52',
  '0.2.0': '7a7665add527180178f151154f3c71f49b4ed68556cd04b4d52ac2b9462c1bf2',
  '0.2.1': '1cb821d7d34b33ad0eee97b9d0266e749e1a213c219086926710cd4b66f5ef7d',
  '0.2.2': '3eb9b981d23c54620c2d04372e5830c0e1bbacbbd7c7937a1740f240d6d664fe',
  '0.2.3': 'c5b5ca239f5a9ca728d1cca231e10e75e8dfbce24966c3f6d22300fc9c035b0c',
  '0.2.4': '7e661365a5994f4833e59d299648d17a3f70b65a819b61060913861753b5fe90',
  '0.2.5': '61edf98e0eabd19aabd6928d8e1fda861c24779efc20d1cb61c782b2f1afdf0b',
  '0.2.6': '78249d04d0a9547ac72a98d5adb2f5582ea1ea9ea15fa02ed51bd5545b2a3e27',
};

function smallFile(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 16384) throw Error('Unexpected update metadata');
  return readFileSync(path, 'utf8').trim();
}

export function activeVersion(directory) {
  try {
    const version = smallFile(join(directory,'active'));
    if (stable.test(version)) return version;
  } catch { /* No confirmed update yet. */ }
}

function lastGood(directory, active, previous, apply) {
  const marker = join(directory, 'previous');
  if (previous && newer(active, previous)) {
    if (apply) {
      const temporary = join(directory,'.previous-'+randomUUID());
      writeFileSync(temporary, active+' '+previous, {flag:'wx',mode:0o600});
      renameSync(temporary, marker);
    }
    return previous;
  }
  if (!lstatSync(marker,{throwIfNoEntry:false})) return;
  const [version, prior] = smallFile(marker).split(' ');
  if (version === active && newer(active,prior)) return prior;
}

// Reject links, devices and unexpectedly large files. Hash paths as well as contents.
export function inventory(root, verify = true) {
  const files = [], folders = [];
  let bytes = 0;
  function visit(relative) {
    const path = join(root, relative);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const name of readdirSync(path)) visit(relative ? relative + '/' + name : name);
      folders.push(path);
    } else {
      if (!stat.isFile() || stat.size > 128 * 1024 * 1024) throw Error('Unexpected update file');
      bytes += stat.size;
      files.push(relative);
    }
  }
  visit('');
  const hash = createHash('sha256');
  if (verify) for (const name of files.sort()) {
    if (name === 'bundle.sha256') continue;
    const digest = createHash('sha256').update(readFileSync(join(root, name))).digest('hex');
    hash.update(digest + '  ' + name + '\n');
  }
  return { files, folders, bytes, digest: hash.digest('hex') };
}

function isPackage(root, version) {
  try {
    if (!lstatSync(root).isDirectory()) return false;
    const info = JSON.parse(smallFile(join(root, 'package.json')));
    return info.name === 'mms-mail-secretary' && info.version === version &&
      ['server/index.js','dist/index.html','bin/mms.mjs'].every(path => lstatSync(join(root,path)).isFile());
  } catch { return false; }
}

export function inspectUpdates(directory, { current, apply = false, previous, cleanupOnly = false } = {}) {
  const result = { bytes: 0, versions: 0, eligible: [], removed: [], skipped: [] };
  const base = lstatSync(directory, {throwIfNoEntry:false});
  if (!base?.isDirectory()) return result;
  const marker = join(directory, 'active');
  const active = activeVersion(directory);
  const versions = readdirSync(directory).filter(v => stable.test(v) && isPackage(join(directory,v),v))
    .sort((a,b) => newer(a,b) ? -1 : 1);
  const confirmed = versions.includes(active) && active === current;
  // A newer, failed download can sit between the last healthy version and this one.
  const keep = confirmed && lastGood(directory, active, previous, apply);
  const fallback = versions.find(v => newer(active, v));
  for (const version of versions) {
    const root = join(directory, version);
    const candidate = confirmed && newer(active,version) && version !== fallback && version !== keep;
    if (cleanupOnly && !candidate) continue;
    try {
      const { bytes, digest, files, folders } = inventory(root, candidate);
      if (candidate) {
        const expected = legacy[version] || smallFile(join(root, 'bundle.sha256'));
        if (digest !== expected || (legacy[version] && files.includes('bundle.sha256'))) {
          result.skipped.push(version);
        } else {
          result.eligible.push(version);
          if (apply && smallFile(marker) === active) {
            // Never issue a recursive delete. Files added after verification must survive.
            for (const name of files) unlinkSync(join(root, name));
            for (const path of folders) rmdirSync(path);
            result.removed.push(version);
            continue;
          }
        }
      }
      result.bytes += bytes;
      result.versions++;
    } catch { result.skipped.push(version); }
  }
  return result;
}

// Thousands of tiny files can take seconds to check. Keep them off the HTTP thread.
export function scanUpdates(directory, options) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { directory, options } });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => { if (code) reject(Error('업데이트 폴더 확인 실패')); });
  });
}

// Report file sizes only, ignoring symlinks and counting shared runtimes once.
export function folderBytes(directory) {
  const seen = new Set();
  function sum(path) {
    const stat = lstatSync(path,{throwIfNoEntry:false});
    if (!stat) return 0;
    if (stat.isDirectory()) return readdirSync(path).reduce((n,name) => n + sum(join(path,name)),0);
    if (!stat.isFile()) return 0;
    if (stat.nlink > 1) {
      const key = stat.dev + '/' + stat.ino;
      if (seen.has(key)) return 0;
      seen.add(key);
    }
    return stat.size;
  }
  try { return sum(directory); } catch { return null; }
}

if (!isMainThread && workerData?.directory) {
  const {directory,options} = workerData;
  const report = inspectUpdates(directory, options);
  if (options?.dataDirectory) {
    report.browserBytes = folderBytes(join(options.dataDirectory, 'mail-browser'));
    if (process.platform === 'linux' && process.execPath.startsWith('/opt/mms-lxc/'))
      report.installBytes = folderBytes('/opt/mms-lxc');
  }
  parentPort.postMessage(report);
} else if (import.meta.main) {
  const [directory, flag, extra] = process.argv.slice(2);
  if (!directory || (flag && flag !== '--apply') || extra || process.getuid?.() === 0)
    throw Error('Run as the MMS service user: node update-cache.mjs /var/lib/mms/updates [--apply]');
  const root = resolve(directory);
  const current = activeVersion(root) ?? null;
  console.log(JSON.stringify({ current, ...inspectUpdates(root, { current, apply:flag === '--apply' }) }, null, 2));
}
