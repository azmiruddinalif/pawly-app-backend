// Keeps Swagger complete: fails when an operation has no summary or no documented 2xx response.
// Usage: node scripts/check-openapi.mjs openapi.json   (written by scripts/export-openapi.ts)
// Fix a finding with @ApiOperation({ summary }) and a typed return value or @ApiEnvelopedResponse.
import { readFileSync } from 'node:fs';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

function findGaps(document) {
  const gaps = [];
  for (const [path, item] of Object.entries(document.paths ?? {})) {
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) continue;
      const name = `${method.toUpperCase()} ${path}`;
      if (!operation.summary?.trim()) gaps.push(`${name}: no summary`);
      if (!Object.keys(operation.responses ?? {}).some((code) => code.startsWith('2'))) {
        gaps.push(`${name}: no success (2xx) response`);
      }
    }
  }
  return gaps;
}

const file = process.argv[2] ?? 'openapi.json';
const gaps = findGaps(JSON.parse(readFileSync(file, 'utf8')));
if (gaps.length) {
  for (const gap of gaps) console.log(`::error::${gap}`);
  console.log(`${gaps.length} Swagger gap(s) in ${file}.`);
  process.exit(1);
}
console.log(`Swagger is complete: every operation in ${file} has a summary and a 2xx response.`);
