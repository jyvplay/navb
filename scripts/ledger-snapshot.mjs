#!/usr/bin/env node
// Measure the deployment through the same Drizzle and asset checks as /api/coverage.
import { mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
mkdirSync('test-results', { recursive: true });
const result = spawnSync(process.execPath, ['--env-file-if-exists=.env', '--import', 'tsx', 'scripts/measure-corpus.ts'], { stdio: 'inherit' });
if (result.status === 0) await import('./publish-feature-ledger.mjs');
process.exit(result.status ?? 1);
