import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkDependencies, measureBudget } from './lib/button-budget.mjs';
checkDependencies(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')));
const results = measureBudget(fileURLToPath(new URL('../dist', import.meta.url)));
console.table(results);
if (results.some((row) => !row.pass)) {
  console.error('Checkout button exceeds the v1.2.2 baseline by more than 1,000 gzip bytes.');
  process.exitCode = 1;
}
