import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildVersion } from './lib/build-version.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const target = join(root, 'src', 'version.ts');
const channel = process.env.SDK_BUILD_CHANNEL;
const commit = channel === 'dev' ? (process.env.GITHUB_SHA ?? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' })) : undefined;
const stamped = buildVersion(version, channel, commit);
const next = `export const SDK_VERSION = '${stamped}';\n`;

let current = '';
try {
  current = readFileSync(target, 'utf8');
} catch {
  current = '';
}

if (current !== next) {
  writeFileSync(target, next);
  console.log(`[gen-version] src/version.ts -> ${stamped}`);
} else {
  console.log(`[gen-version] src/version.ts already ${stamped}`);
}
