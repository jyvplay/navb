/** Physics regression for src/reference/engine/hydroplaning.ts (published-equation sanity values). */
import assert from 'node:assert/strict';
import { gallawayFilmIn, gallawaySpeedMph, horneSpeedMph, assessHydroplaningPoint, parseTireSize, loadIndexLbs, vehicleSpeedAdvice, rainVisibilityM, sightLimitedMph } from '../src/reference/engine/hydroplaning';
const pav = { texIn: 0.02, pathFt: 24, slope: 0.02, label: 't' };
const film = gallawayFilmIn(25.4, pav)!;                       // 1 in/h
assert(film > 0.022 && film < 0.027, `Gallaway film at 1 in/h ≈0.0245 in, got ${film}`);
const v = gallawaySpeedMph(film, 35, 6, 0.02)!;
assert(v > 56 && v < 62, `Gallaway onset ≈59 mph, got ${v}`);
assert.equal(gallawayFilmIn(0), 0); assert.equal(gallawaySpeedMph(0, 35, 6), null);
assert(Math.abs(horneSpeedMph(35)! - 61.2) < 0.2, 'NASA Horne 10.35√p');
// Dry now after a very wet 72 h must be Low (the old index kept Medium for days).
assert.equal(assessHydroplaningPoint({ arrivalMmH: 0, past1hMm: 0, apiMm: 60 }).risk, 'Low');
assert.equal(assessHydroplaningPoint({ arrivalMmH: 20, past1hMm: 18, apiMm: 10 }).risk, 'High');
assert.equal(assessHydroplaningPoint({ arrivalMmH: 3, past1hMm: 2, apiMm: 5 }).risk, 'Medium');
assert.equal(assessHydroplaningPoint({ arrivalMmH: 10, past1hMm: 8, apiMm: 55 }).ponding, true);
const t = parseTireSize('P225/55R17 97H')!;
assert(t.widthMm === 225 && t.aspect === 55 && t.rimIn === 17 && t.loadIndex === 97 && Math.abs(t.diameterIn - 26.74) < 0.05);
assert.equal(loadIndexLbs(100), 1764); assert.equal(loadIndexLbs(95), 1521);
assert(rainVisibilityM(25) > 1500 && rainVisibilityM(25) < 2500 && sightLimitedMph(Infinity) === Infinity);
const a = vehicleSpeedAdvice({ curbLbs: 3400, payloadLbs: 400, tire: t, psi: 35, treadIn32: 4 }, 25, false);
assert(a.recommendedMph !== null && a.recommendedMph <= 55 && a.recommendedMph >= 35, `advice ${a.recommendedMph}`);
assert.equal(vehicleSpeedAdvice({ curbLbs: 3400, payloadLbs: 0, tire: t, psi: 35, treadIn32: 6 }, 0, false).recommendedMph, null);
console.log('PASS hydroplaning physics', JSON.stringify({ film, onset: Math.round(v), advice: a.recommendedMph, far: a.footprintAspect }));
