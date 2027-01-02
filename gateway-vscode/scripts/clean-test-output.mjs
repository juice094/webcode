import { existsSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Test builds live in out-test/, never in production out/ (which serves DSH out/headless.js).
// Cleaning moves the old build dir aside to the OS temp dir instead of rmSync so an in-flight
// process never sees its files vanish and no recursive force-delete is needed.
const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const packageDirectory = resolve(scriptDirectory, '..');
const outputDirectory = resolve(packageDirectory, 'out-test');

if (dirname(outputDirectory) !== packageDirectory || basename(outputDirectory) !== 'out-test') {
  throw new Error(`Refusing to clean unexpected test output path: ${outputDirectory}`);
}

if (existsSync(outputDirectory)) {
  const parked = join(tmpdir(), `webcode-out-test-${process.pid}-${Date.now()}`);
  renameSync(outputDirectory, parked);
}
