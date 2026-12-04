import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const expired = '로그인 요청이 끝났습니다. MMS에서 로그인을 다시 시작해 주세요.';
const failed = '승인을 완료하지 못했습니다. MMS에서 로그인을 다시 시작해 주세요.';

export function createWebLogin(cwd) {
  const pending = new Map();

  async function start(provider, file) {
    pending.get(provider)?.stop();
    const directory = mkdtempSync(join(tmpdir(), 'mms-login-'));
    const linkFile = join(directory, 'url');
    const env = { ...process.env };
    const claude = provider === 'claude';
    if (claude) {
      // Capture the exact URL the CLI would open, including its random callback port.
      env.BROWSER = join(directory, 'open');
      env.MMS_LOGIN_LINK = linkFile;
      writeFileSync(env.BROWSER, '#!/bin/sh\nprintf "%s" "$1" > "$MMS_LOGIN_LINK.tmp" && mv "$MMS_LOGIN_LINK.tmp" "$MMS_LOGIN_LINK"\n', { mode: 0o700 });
    }
    const child = spawn(file, claude ? ['auth','login','--claudeai'] : ['acp','--login'], { cwd, env, stdio: 'pipe' });
    let output = '', finished = false;
    const session = { id: randomUUID(), stop: () => child.kill() };
    pending.set(provider, session);
    const timer = setTimeout(session.stop, 600000);
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', part => { output = (output + part).slice(-32768); });
    }
    child.stdin.on('error', () => {});
    session.done = new Promise(resolve => {
      child.once('error', () => resolve(false));
      child.once('close', code => resolve(code === 0));
    }).then(ok => {
      finished = true;
      clearTimeout(timer);
      rmSync(directory, { recursive: true, force: true });
      if (pending.get(provider) === session) pending.delete(provider);
      return ok;
    });
    try {
      for (let i=0; i<100 && !finished; i++) {
        const raw = claude ? (existsSync(linkFile) && readFileSync(linkFile, 'utf8'))
          : /https:\/\/accounts\.google\.com\/[^\s\x1b]+(?=\s)/.exec(output)?.[0];
        if (raw) {
          const url = new URL(raw);
          const hosts = claude ? ['claude.com','claude.ai'] : ['accounts.google.com'];
          if (url.protocol !== 'https:' || !hosts.includes(url.hostname) || url.username || url.password || url.port) break;
          const redirect = new URL(url.searchParams.get('redirect_uri'));
          const state = url.searchParams.get('state');
          if (!state || (claude ? !(redirect.protocol === 'http:' && ['localhost','127.0.0.1'].includes(redirect.hostname) && redirect.port && redirect.pathname === '/callback')
            : redirect.href !== 'https://antigravity.google/oauth-callback')) break;
          Object.assign(session, { redirect, state, child });
          return { mode:'web', id:session.id, url:url.href };
        }
        await delay(100);
      }
      throw Error('승인 링크를 열 수 없습니다. 공식 CLI 설치와 버전을 확인한 뒤 다시 시도하세요.');
    } catch (error) { session.stop(); throw error; }
  }

  async function complete(provider, id, value) {
    const session = pending.get(provider);
    if (!session?.redirect || session.id !== id || session.submitted) throw Error(expired);
    if (typeof value !== 'string' || !value || value.length > 8192 || /[\s\x00-\x1f\x7f]/.test(value)) throw Error('승인 코드 또는 전체 주소를 다시 복사해 주세요.');
    let input = value, callback;
    if (/^https?:/i.test(value)) {
      const url = new URL(value);
      if (url.origin !== session.redirect.origin || url.pathname !== session.redirect.pathname || url.username || url.password || url.hash ||
          url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== session.state ||
          url.searchParams.getAll('code').length !== 1 || !url.searchParams.get('code')) throw Error('이 로그인에서 받은 승인 주소를 입력해 주세요.');
      if (provider === 'claude') callback = url;
    }
    session.submitted = true;
    try {
      if (callback) {
        // Only contact the listener selected by this CLI, never a user-supplied host.
        const target = new URL(session.redirect);
        target.hostname = '127.0.0.1';
        target.search = callback.search;
        const reply = await fetch(target, { redirect:'manual', signal:AbortSignal.timeout(12000) });
        await reply.body?.cancel();
        if (reply.status >= 400) throw Error(failed);
      } else {
        session.child.stdin.write(input + '\n');
      }
      const ok = await Promise.race([session.done, delay(25000, false, {ref:false})]);
      if (!ok) throw Error(failed);
      return {ok:true};
    } finally { session.stop(); }
  }

  function completeClaudeCallback(query) {
    const current = pending.get('claude');
    if (!current?.redirect || query.get('state') !== current.state) throw Error(expired);
    const url = new URL(current.redirect);
    url.search = query.toString();
    return complete('claude', current.id, url.href);
  }
  return { start, complete, completeClaudeCallback, close:()=>{for(const session of pending.values()) session.stop();} };
}
