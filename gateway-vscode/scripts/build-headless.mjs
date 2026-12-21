import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(packageRoot, '..');
const sharedRoot = resolve(repoRoot, 'shared');
const browserRoot = resolve(repoRoot, 'bridge-browser');

const requireFrom = (dir) => createRequire(resolve(dir, 'package.json'));

function resolveBin(requireFromDir, packageName, binName) {
  const req = requireFrom(requireFromDir);
  const manifest = JSON.parse(readFileSync(req.resolve(`${packageName}/package.json`), 'utf8'));
  const binEntry = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[binName];
  if (!binEntry) {
    throw new Error(`Package ${packageName} does not declare bin ${binName}`);
  }
  return resolve(dirname(req.resolve(`${packageName}/package.json`)), binEntry);
}

function runNode(entry, args, cwd) {
  const result = spawnSync(process.execPath, [entry, ...args], {
    cwd,
    shell: false,
    stdio: 'inherit'
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${entry} ${args.join(' ')} failed with exit code ${result.status}`);
  }
}

const browserPackage = JSON.parse(readFileSync(resolve(browserRoot, 'package.json'), 'utf8'));
const browserManifest = JSON.parse(readFileSync(resolve(browserRoot, 'manifest.json'), 'utf8'));
if (browserPackage.version !== browserManifest.version) {
  throw new Error(`manifest.json version (${browserManifest.version}) does not match package.json (${browserPackage.version})`);
}

runNode(resolveBin(sharedRoot, 'typescript', 'tsc'), ['-p', resolve(sharedRoot, 'tsconfig.json')], sharedRoot);

runNode(resolveBin(browserRoot, 'vite', 'vite'), ['build', '--config', 'vite.main-world.config.ts'], browserRoot);
runNode(resolveBin(browserRoot, 'typescript', 'tsc'), ['-p', resolve(browserRoot, 'tsconfig.json')], browserRoot);
runNode(resolveBin(browserRoot, 'vite', 'vite'), ['build'], browserRoot);

runNode(resolve(packageRoot, 'scripts/copy-browser-extension.mjs'), [], packageRoot);

runNode(resolveBin(packageRoot, 'webpack', 'webpack'), ['--config', 'webpack.headless.config.js'], packageRoot);
