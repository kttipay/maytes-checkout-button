import ts from 'typescript';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const core = 'checkout-button';
// Extra gzipped bytes any distribution path may add over its v1.2.2 baseline.
const ALLOWANCE = 1000;
// [path, gzipped bytes of the v1.2.2 baseline, files that path loads]
const entries = [
  ['script', 8531, [core + '.js']],
  ['element script', 9524, [core + '.element.js']],
  ['core ESM', 10393, [core + '.mjs']],
  ['core CJS', 10736, [core + '.cjs']],
  ['React ESM', 11752, [core + '.mjs', 'react.mjs']],
  ['React CJS', 12433, [core + '.cjs', 'react.cjs']],
  ['element ESM', 12117, [core + '.mjs', 'element.mjs']],
  ['element CJS', 12815, [core + '.cjs', 'element.cjs']],
];

export function evaluateBudget(bytes) {
  return entries.map(([name, baseline, files]) => {
    const measured = files.reduce((sum, file) => {
      const size = bytes.get(file);
      if (!Number.isSafeInteger(size) || size <= 0) throw Error('Missing or invalid artifact ' + file);
      return sum + size;
    }, 0);
    const cap = baseline + ALLOWANCE;
    return { name, baseline, measured, cap, delta: measured - baseline, pass: measured <= cap };
  });
}

export function checkDependencies(pkg) {
  for (const section of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const name of Object.keys(pkg[section] || {})) {
      if (section !== 'peerDependencies' || name !== 'react' || !pkg.peerDependenciesMeta?.react?.optional) {
        throw Error('Unbudgeted runtime dependency ' + name);
      }
    }
  }
}

export function checkExternals(file, source) {
  const expected = file.startsWith('react.')
    ? ['@maytes/checkout-button', 'react', 'react/jsx-runtime']
    : file.startsWith('element.')
      ? ['@maytes/checkout-button']
      : [];
  const imports = new Set();
  const root = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  function record(node) {
    if (!node || !ts.isStringLiteral(node)) throw Error('Unbudgeted dynamic dependency in ' + file);
    imports.add(node.text);
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier)) {
      record(node.moduleSpecifier);
    }
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        throw Error('Unbudgeted dynamic dependency in ' + file);
      }
      if (ts.isIdentifier(node.expression) && node.expression.text === 'require') record(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  }
  visit(root);
  if (imports.size !== expected.length || [...imports].some((name) => !expected.includes(name))) {
    throw Error('Unexpected imports in ' + file + ': ' + [...imports].join(', '));
  }
}

export function measureBudget(dist) {
  const seen = new Set(entries.flatMap(([, , files]) => files));
  const bytes = new Map();
  for (const file of seen) {
    const data = readFileSync(join(dist, file));
    if (!data.length) throw Error('Empty artifact ' + file);
    checkExternals(file, data.toString('utf8'));
    bytes.set(file, gzipSync(data, { level: 9 }).length);
  }
  const manifest = JSON.parse(readFileSync(join(dist, 'integrity.json'), 'utf8'));
  // The files the CDN also serves under a content-hashed name.
  for (const file of [core + '.js', core + '.element.js', core + '.mjs', core + '.cjs']) {
    const alias = manifest.files[file].hashedName;
    const canonical = readFileSync(join(dist, file));
    const hash = createHash('sha256').update(canonical).digest('hex').slice(0, 8);
    const expected = file.replace(/(\.[cm]?js)$/, '.' + hash + '$1');
    if (
      hash !== manifest.files[file].shortHash ||
      alias !== expected ||
      !canonical.equals(readFileSync(join(dist, alias)))
    ) {
      throw Error('Unexpected CDN alias for ' + file);
    }
    seen.add(alias);
  }
  for (const file of readdirSync(dist, { recursive: true })) {
    if (/\.(?:[cm]?js|wasm)$/i.test(file) && !seen.has(file)) throw Error('Unbudgeted artifact ' + file);
  }
  return evaluateBudget(bytes);
}
