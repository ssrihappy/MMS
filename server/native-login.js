import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const programs = { claude: 'claude', gemini: 'agy' };
export const isNativeAI = provider => Object.hasOwn(programs, provider);

export function nativeExecutable(provider) {
  if (!isNativeAI(provider)) throw Error('지원하지 않는 로그인입니다.');
  const name = programs[provider] + (process.platform === 'win32' ? '.exe' : '');
  const directories = [...(process.env.PATH || '').split(delimiter), join(homedir(), '.local', 'bin')];
  if (process.env.LOCALAPPDATA) directories.push(join(process.env.LOCALAPPDATA, 'agy', 'bin'));
  return directories.filter(isAbsolute).map(directory => join(directory, name)).find(existsSync);
}

const shellWord = value => /^[a-zA-Z0-9_./:-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";
const powershellWord = value => "'" + value.replaceAll("'", "''") + "'";

export function terminalGuide(provider, directory) {
  const account = userInfo().username;
  const launcher = process.env.MMS_CLI_PATH;
  const args = launcher && isAbsolute(launcher) && existsSync(launcher)
    ? [launcher, 'login', programs[provider], '--data-dir', resolve(directory)]
    : [process.execPath, fileURLToPath(import.meta.url), programs[provider], resolve(directory)];
  if (process.platform === 'win32') {
    return { mode: 'terminal', account, command: '& ' + args.map(powershellWord).join(' ') };
  }
  const environment = ['HOME=' + shellWord(homedir())];
  for (const name of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'CLAUDE_CONFIG_DIR']) {
    const value = process.env[name];
    if (value && isAbsolute(value)) environment.push(name + '=' + shellWord(value));
  }
  // Put the same CLI and Node.js first even when the SSH user has a different PATH.
  const cli = nativeExecutable(provider);
  const paths = [dirname(process.execPath), ...(cli ? [dirname(cli)] : [])];
  environment.push('PATH=' + shellWord(paths.join(delimiter)) + ':"$PATH"');
  const invocation = [...environment, ...args.map(shellWord)].join(' ');
  const adminCommand = process.platform === 'linux' && process.getuid() !== 0
    ? 'runuser -u ' + shellWord(account) + ' -- env SSH_CONNECTION="$SSH_CONNECTION" SSH_TTY="$SSH_TTY" ' + invocation
    : null;
  return { mode: 'terminal', account, command: 'env ' + invocation, adminCommand };
}

export function runTerminalLogin(program, directory) {
  const provider = Object.keys(programs).find(key => programs[key] === program);
  if (!provider) throw Error('로그인할 CLI로 claude 또는 agy를 지정하세요.');
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('대화형 터미널이 필요합니다. SSH 접속 시 -t 옵션을 사용하세요.');
  const cli = nativeExecutable(provider);
  if (!cli) throw Error(program + ' CLI를 MMS 실행 계정에 설치한 뒤 다시 시도하세요.');
  const cwd = resolve(directory, 'ai-work');
  mkdirSync(cwd, { recursive: true });
  console.log(provider === 'claude'
    ? 'Claude에서 /login을 선택하세요. 표시된 링크를 PC에서 열고 인증 코드가 나오면 이 터미널에 붙여넣으세요.'
    : 'Antigravity에서 로그인을 선택하세요. 표시된 링크를 PC에서 열고 인증 코드를 이 SSH 터미널에 붙여넣으세요.');
  const result = spawnSync(cli, [], { cwd, stdio: 'inherit' });
  if (result.error) throw Error(program + ' CLI를 실행할 수 없습니다.');
  return result.status ?? 1;
}

if (import.meta.main) {
  try { process.exitCode = runTerminalLogin(process.argv[2], process.argv[3] || '.'); }
  catch (error) { console.error('MMS:', error.message); process.exitCode = 1; }
}
