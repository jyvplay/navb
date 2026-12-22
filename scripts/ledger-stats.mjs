#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/collect-coverage-ledger.ts', ...process.argv.slice(2)], { encoding: 'utf8' });
if (result.status !== 0 || !result.stdout) { console.error(result.stderr || result.error); process.exit(1); }
mkdirSync('test-results', { recursive: true });
writeFileSync('test-results/ledger-stats.json', result.stdout);
process.stdout.write(result.stdout);
