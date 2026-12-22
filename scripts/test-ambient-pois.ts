/** Ambient (no-search) nearby places + marker drawing for every POI kind. Node-only: bundled OSM places apply;
 * saved-pack places additionally require the browser/service-worker fetch path (covered by the workspace browser suite). */
import assert from 'node:assert/strict';
import { ambientNearbyPlaces, drawNearbyMarker, osmNearbyPoi } from '../src/reference/engine/nearbyPlaces';
import type { PoiKind } from '../src/reference/types/navigation';

async function main() {
  // Golden, CO has bundled food/fuel in the generated nearby index.
  const golden = await ambientNearbyPlaces({ lat: 39.7557, lon: -105.2207 });
  assert.ok(golden.length >= 3, `ambient places near Golden: ${golden.length}`);
  assert.ok(golden.some((p) => p.kind === 'food'), 'ambient food present');
  assert.ok(golden.some((p) => p.kind === 'fuel'), 'ambient fuel present');

  const synthetic: Array<[Record<string, string>, PoiKind]> = [
    [{ amenity: 'fuel', name: 'Example Fuel' }, 'fuel'],
    [{ amenity: 'restaurant', name: 'Example Diner' }, 'food'],
    [{ amenity: 'school', 'isced:level': '3', name: 'Example High School' }, 'school'],
    [{ shop: 'mall', name: 'Example Galleria' }, 'mall'],
    [{ leisure: 'park', name: 'Example Park' }, 'park'],
    [{ amenity: 'university', name: 'Example University' }, 'college'],
    [{ amenity: 'bar', name: 'Example Bar' }, 'bar'],
  ];
  for (const [tags, kind] of synthetic) {
    const poi = osmNearbyPoi({ type: 'node', id: 42, lat: 39.75, lon: -105.22, tags });
    assert.equal(poi?.kind, kind, JSON.stringify(tags));
  }

  // Every kind must draw through the same ground-anchored marker used on the 3D ground.
  const calls: string[] = [];
  const ctx = new Proxy({}, {
    get: (_t, p) => (typeof p === 'string' ? (..._args: unknown[]) => { calls.push(p); } : undefined),
    set: () => true,
  }) as unknown as CanvasRenderingContext2D;
  const kinds: PoiKind[] = ['city','capital','peak','pass','airport','park','hazard','trek','fuel','food','emergency','service','viewpoint','trailhead','landmark','parking','college','bar','pub','nightclub','worship','school','mall'];
  for (const kind of kinds) {
    calls.length = 0;
    drawNearbyMarker(ctx, kind, 20, 30, 1, kind === 'worship' ? 'christian' : undefined);
    assert.ok(calls.includes('roundRect') && calls.includes('restore'), `${kind} marker draws a shield: ${calls.slice(0, 8).join(',')}`);
  }
  console.log(`PASS ambient POIs: ${golden.length} near Golden (food+fuel present); ${synthetic.length} live-tag classifications; ${kinds.length} marker kinds draw`);
}
main().catch((e) => { console.error(e); process.exit(1); });
