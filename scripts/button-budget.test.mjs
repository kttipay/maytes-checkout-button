import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDependencies, checkExternals, evaluateBudget, measureBudget } from './lib/button-budget.mjs';
const dist = fileURLToPath(new URL('../dist', import.meta.url));
const baseline = () =>
  new Map(
    Object.entries({
      'checkout-button.js': 8531,
      'checkout-button.element.js': 9524,
      'checkout-button.mjs': 10393,
      'checkout-button.cjs': 10736,
      'react.mjs': 1359,
      'react.cjs': 1697,
      'element.mjs': 1724,
      'element.cjs': 2079,
    }),
  );
test('all eight frozen routes agree with v1.2.2', () => {
  const rows = evaluateBudget(baseline());
  assert.equal(rows.length, 8);
  assert(rows.every((row) => row.delta === 0 && row.pass));
});
for (const file of baseline().keys()) {
  test(file + ' passes at +1000 and fails at +1001', () => {
    const sizes = baseline();
    sizes.set(file, sizes.get(file) + 1000);
    assert(evaluateBudget(sizes).every((row) => row.pass));
    sizes.set(file, sizes.get(file) + 1);
    assert(evaluateBudget(sizes).some((row) => !row.pass));
    sizes.delete(file);
    assert.throws(() => evaluateBudget(sizes));
  });
}
test('each wrapper shares the core allowance', () => {
  for (const format of ['mjs', 'cjs']) {
    const sizes = baseline();
    for (const [stem, extra] of [
      ['checkout-button', 750],
      ['react', 251],
      ['element', 251],
    ]) {
      const file = stem + '.' + format;
      sizes.set(file, sizes.get(file) + extra);
    }
    assert.equal(evaluateBudget(sizes).filter((row) => !row.pass).length, 2);
  }
});
test('published files exist, aliases match and every payload is accounted for', (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'button-budget-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  cpSync(dist, tmp, { recursive: true });
  assert.equal(measureBudget(tmp).length, 8);
  mkdirSync(join(tmp, 'chunks'));
  const extra = join(tmp, 'chunks', 'telemetry.js');
  writeFileSync(extra, 'export {}');
  assert.throws(() => measureBudget(tmp), /Unbudgeted/);
  writeFileSync(join(tmp, 'chunks', 'module.wasm'), 'test');
  rmSync(extra);
  assert.throws(() => measureBudget(tmp), /Unbudgeted/);
  rmSync(join(tmp, 'chunks', 'module.wasm'));
  const manifest = JSON.parse(readFileSync(join(tmp, 'integrity.json'), 'utf8'));
  const alias = join(tmp, manifest.files['checkout-button.js'].hashedName);
  writeFileSync(alias, 'wrong');
  assert.throws(() => measureBudget(tmp), /alias/);
});

test('only the existing optional React peer can be external', () => {
  checkDependencies({
    peerDependencies: { react: '>=18' },
    peerDependenciesMeta: { react: { optional: true } },
  });
  for (const section of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.throws(() => checkDependencies({ [section]: { analytics: '1' } }), /dependency/);
  }
  assert.throws(() => checkDependencies({ peerDependencies: { react: '>=18' } }), /dependency/);
});

test('external import footprints match the released package', () => {
  checkExternals('checkout-button.mjs', 'export const value = 1');
  checkExternals('element.cjs', 'require("@maytes/checkout-button")');
  for (const code of [
    'import "analytics"',
    'export * from "other"',
    'require("other")',
    'import(path)',
    'require(path)',
    'import("https://example.invalid/remote.js")',
  ]) {
    assert.throws(() => checkExternals('checkout-button.js', code), /imports|dynamic dependency/);
  }
  assert.throws(() => checkExternals('react.mjs', 'import "react"'), /imports/);
});

test('the CLI fails the build on an oversized real entry path', (t) => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const temp = mkdtempSync(join(root, '.button-budget-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  for (const file of [
    'package.json',
    'scripts/check-button-budget.mjs',
    'scripts/lib/button-budget.mjs',
    'dist',
  ]) {
    cpSync(join(root, file), join(temp, file), { recursive: true });
  }
  const cli = () =>
    spawnSync(process.execPath, ['scripts/check-button-budget.mjs'], { cwd: temp, encoding: 'utf8' });
  assert.equal(cli().status, 0);
  const noise = Array.from({ length: 400 }, (_, i) =>
    createHash('sha256').update(String(i)).digest('hex'),
  ).join('');
  writeFileSync(join(temp, 'dist', 'react.mjs'), '\n// ' + noise, { flag: 'a' });
  const result = cli();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /exceeds/);
});
