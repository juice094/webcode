import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    shell: false,
    stdio: 'inherit'
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`);
  }
}

// Root `prepare` runs after pnpm links every workspace dependency, so vite and
// tsc are available even when pnpm prepares a git-hosted install of this repo.
if (existsSync(resolve(repoRoot, '.git'))) {
  const require = createRequire(import.meta.url);
  const huskyManifest = require.resolve('husky/package.json');
  const huskyBin = join(dirname(huskyManifest), JSON.parse(readFileSync(huskyManifest, 'utf8')).bin.husky);
  run(process.execPath, [huskyBin]);
}

const standaloneEntry = resolve(repoRoot, 'gateway-vscode', 'dist-headless', 'headless.js');
if (!existsSync(standaloneEntry)) {
  run(process.execPath, [resolve(repoRoot, 'gateway-vscode', 'scripts', 'build-headless.mjs')]);
}
