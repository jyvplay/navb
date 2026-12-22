import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FramePacer } from '../src/reference/engine/framePacing';
import { lateralGAtSpeed } from '../src/reference/engine/watchTelemetryLab';
import { get3dRefreshHz } from '../src/reference/engine/powerGovernor';
import { seedCivicPlaces, verifiedCivicManifest } from '../src/db/civic';

async function main() {
  let checks = 0;
  const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
  check(lateralGAtSpeed(0, 50) === 0, 'Stationary lateral g is zero');
  for (const [speed, radius] of [[null, 50], [10, null], [10, 0], [-1, 50], [NaN, 50]] as const) {
    check(lateralGAtSpeed(speed, radius) === null, 'Invalid telemetry remains unknown');
  }
  check(Math.abs(lateralGAtSpeed(10, 50)! - 100 / (50 * 9.80665)) < 1e-12, 'Lateral g equation');
  const cadence = [];
  for (const cap of [60, 30, 15, 5, 1] as const) {
    const pacer = new FramePacer(); let frames = 0;
    for (let i = 0; i < 600; i++) if (pacer.ready(i * 1000 / 60, cap)) frames++;
    check(Math.abs(frames - cap * 10) <= 1, `${cap} FPS phase-locked scheduling`);
    check(get3dRefreshHz('BALANCED', true, cap) === cap, 'Motion does not override the requested cap');
    cadence.push({ cap, scheduledFps: frames / 10 });
  }
  check(get3dRefreshHz('ULTRATRAC', false, 60) === 1, 'UltraTrac idle budget');
  const civic = await verifiedCivicManifest();
  if (!civic) {
    let queries = 0;
    const result = await seedCivicPlaces({ query: async () => { queries++; throw Error('Missing optional data must not issue SQL'); } });
    check(result === 0 && queries === 0, 'Missing civic payload does not poison the road transaction');
  }
  const shell = fs.readFileSync('src/app/wrist/WristShell.tsx', 'utf8');
  check(!shell.includes('FieldConsole') && !shell.includes('qrcode') && !shell.includes('@/reference/App'), 'Wrist entry excludes desktop console import');
  const report = { testedAt: new Date().toISOString(), passed: true, checks, cadence, civic: civic ? 'Verified source present' : 'Unavailable; failure-isolation verified', physicalWatchTest: false };
  fs.mkdirSync('test-results', { recursive: true });
  fs.writeFileSync('test-results/release-watch.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
