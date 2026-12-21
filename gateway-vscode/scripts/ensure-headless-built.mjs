import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Git-subdirectory installs (e.g. DSH plugin manager pulling gateway-vscode from
// GitHub) run `prepare` before any workspace build. Skip the build when the
// checkout already has both runtime artifacts so routine `pnpm install` stays fast.
const requiredArtifacts = [
  resolve(packageRoot, 'dist-headless', 'headless.js'),
  resolve(packageRoot, 'browser-extension', 'bridge-build.json')
];

if (!requiredArtifacts.every(candidate => existsSync(candidate))) {
  const result = spawnSync('pnpm', ['run', 'build:headless'], {
    cwd: packageRoot,
    shell: process.platform === 'win32',
    stdio: 'inherit'
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`build:headless failed with exit code ${result.status}`);
  }
}
