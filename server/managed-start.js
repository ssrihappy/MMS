import { fork } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import manifest from '../package.json' with { type: 'json' };
import config from './config.json' with { type: 'json' };
import { latestRelease, newer, selectedVersion, selectVersion, stageRelease, updateDirectory } from './release-update.js';

export async function startManaged({ desktop = false } = {}) {
  const directory = updateDirectory(process.env.MMS_DATA_DIR || 'data');
  const base = manifest.version;
  let active = await selectedVersion(directory, base);
  let next = active;
  let notice = '';
  if (desktop) {
    try {
      const release = await latestRelease(active);
      if (release.available) {
        console.log('MMS ' + release.version + ' 업데이트를 설치합니다.');
        await stageRelease(directory, release);
        next = release.version;
      }
    } catch (error) {
      notice = '시작 시 업데이트 확인 또는 설치 실패: ' + error.message;
      console.warn(notice);
    }
  }

  let child;
  let stopping = false;
  const stop = () => {
    stopping = true;
    if (child?.connected) child.send({ type: 'stop' });
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  try {
    while (!stopping) {
      const version = next;
      const entry = version === base ? fileURLToPath(new URL('./index.js', import.meta.url))
        : join(directory, version, 'server', 'index.js');
      let ready = false;
      let requested;
      child = fork(entry, ['--production'], {
        env: { ...process.env, PORT: process.env.PORT || String(config.port), MMS_MANAGED: '1', MMS_UPDATE_NOTICE: notice },
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true,
      });
      const startup = setTimeout(() => child.kill('SIGKILL'), 30000);
      let code;
      try {
        code = await new Promise((resolve, reject) => {
          child.once('error', reject);
          child.once('exit', resolve);
          child.on('message', message => {
            if (message?.type === 'ready' && message.version === version) {
              try {
                const previous = active;
                if (version !== active) {
                  selectVersion(directory, version);
                  active = version;
                }
                ready = true;
                clearTimeout(startup);
                if (child.connected) child.send({ type: 'active', previous });
              } catch (error) {
                console.error(error.message);
                child.kill('SIGKILL');
              }
            }
            if (ready && message?.type === 'restart' && newer(message.version, version)) requested = message.version;
          });
        });
      } finally { clearTimeout(startup); }
      if (stopping) break;
      if (ready && requested && code === 0) {
        next = requested;
        notice = '';
        continue;
      }
      if (!ready && version !== base) {
        next = version === active ? base : active;
        notice = 'MMS ' + version + ' 시작에 실패해 ' + next + ' 버전으로 복구했습니다.';
        console.warn(notice);
        if (next === base && active !== base) { selectVersion(directory, base); active = base; }
        continue;
      }
      process.exitCode = code ?? 1;
      break;
    }
  } finally {
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
  }
}
