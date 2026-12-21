import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import manifest from '../package.json' with { type: 'json' };
import { inventory } from '../server/update-cache.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const destination = resolve(process.argv[2] || join(root, 'artifacts'));
const stage = mkdtempSync(join(tmpdir(), 'mms-package-'));
const npm = process.env.npm_execpath;
if (!npm) throw Error('Run npm run release:cli.');
function run(args, cwd) {
  execFileSync(process.execPath, [npm, ...args], { cwd, stdio: 'inherit', windowsHide: true });
}
function copy(relative) {
  mkdirSync(dirname(join(stage, relative)), {recursive:true});
  copyFileSync(join(root, relative), join(stage, relative));
}

try {
  for (const path of ['package.json', 'package-lock.json', 'README.md', 'bin/mms.mjs', 'server/config.json',
    'server/skills/humanizer/LICENSE', 'server/skills/humanizer/SKILL.md', 'packaging/linux/mms.service']) copy(path);
  for (const dir of ['server', 'shared']) {
    for (const file of readdirSync(join(root, dir))) {
      if (file.endsWith('.js')) copy(join(dir, file));
    }
  }
  run(['run', 'build', '--', '--outDir', join(stage, 'dist'), '--emptyOutDir'], root);
  run(['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], stage);
  // Hash exactly what npm packs (including its bundled dependency file selection).
  const name = manifest.name + '-' + manifest.version + '.tgz';
  const archive = join(stage, name);
  function pack(folder) {
    run(['pack', '--ignore-scripts', '--loglevel=error'], stage);
    mkdirSync(folder);
    execFileSync('tar', ['-xzf', archive, '-C', folder, '--strip-components=1'], {windowsHide:true});
    return inventory(folder).digest;
  }
  const digest = pack(join(stage, 'first'));
  writeFileSync(join(stage, 'bundle.sha256'), digest + '\n');
  if (pack(join(stage, 'final')) !== digest) throw Error('Packaged files changed during build');
  mkdirSync(destination, {recursive:true});
  copyFileSync(archive, join(destination, name));
} finally {
  rmSync(stage, {recursive:true, force:true});
}

