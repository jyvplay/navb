import assert from 'node:assert/strict';
import { AERIAL720_OUTPUT_PIXELS, AERIAL_MAX_COMPACT_PIXELS, AERIAL_MAX_OUTPUT_PIXELS, aerial720Output } from '../src/reference/engine/aerialBase720';

const desktop = aerial720Output(1302, 612, 2, false, false);
assert.ok(desktop.outputPixels <= AERIAL_MAX_OUTPUT_PIXELS && desktop.outputPixels >= AERIAL720_OUTPUT_PIXELS);
const high = aerial720Output(3840, 2160, 2, false, false);
assert.ok(high.outputPixels <= AERIAL_MAX_OUTPUT_PIXELS && high.atLeast720pOutput);
const watch = aerial720Output(205, 235, 2, true, false);
assert.equal(watch.dpr, 2);
assert.ok(watch.outputPixels <= AERIAL_MAX_COMPACT_PIXELS && !watch.atLeast720pOutput);
const saveData = aerial720Output(1920, 1080, 2, false, false, true);
assert.ok(saveData.outputPixels <= AERIAL_MAX_COMPACT_PIXELS);
const smallPreview = aerial720Output(360, 360, 2, false, false);
assert.ok(smallPreview.outputPixels >= AERIAL720_OUTPUT_PIXELS);
for (const o of [desktop, high, watch, saveData, smallPreview]) assert.equal(o.sourceResolutionProven, false);
console.log('PASS fixed backing-store caps for compact, desktop, 4K and data-saving views, with no source resolution claim.');
