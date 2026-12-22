/** Extractor POI classification rules (pure tag logic): high schools, malls, named parks, RV parks, campsites and auto repair, plus regressions. */
import assert from 'node:assert/strict';
import { isHighSchool, poiOf } from './geofabrik/extract.mjs';

const cases: Array<[Record<string, string>, string | null, string]> = [
  [{ amenity: 'school', 'isced:level': '3' }, 'school', 'ISCED 3 upper secondary'],
  [{ amenity: 'school', 'isced:level': '2;3' }, 'school', 'ISCED 2;3 combined high school'],
  [{ amenity: 'school', 'isced:level': '2' }, null, 'ISCED 2 middle school alone is not a high school'],
  [{ amenity: 'school', 'isced:level': '1' }, null, 'primary school excluded'],
  [{ amenity: 'school', grades: '9-12' }, 'school', 'grades 9-12'],
  [{ amenity: 'school', grades: '6-8' }, null, 'grades 6-8 middle school excluded'],
  [{ amenity: 'school', name: 'Riverdale High School' }, 'school', 'high-school name'],
  [{ amenity: 'school', name: 'Riverdale Elementary School' }, null, 'elementary name excluded'],
  [{ amenity: 'school', school: 'secondary_school' }, 'school', 'secondary school tag'],
  [{ shop: 'mall', name: 'Galleria' }, 'mall', 'shop=mall'],
  [{ building: 'mall', name: 'Galleria' }, 'mall', 'building=mall'],
  [{ leisure: 'park', name: 'Central Park' }, 'park', 'named park'],
  [{ leisure: 'park' }, null, 'unnamed park excluded from the places pack'],
  [{ tourism: 'caravan_site', name: 'Desert RV' }, 'rvpark', 'RV park'],
  [{ tourism: 'camp_site', name: 'Pine Camp' }, 'campsite', 'campsite'],
  [{ tourism: 'camp_pitch' }, 'campsite', 'camp pitch maps to campsite'],
  [{ shop: 'car_repair', name: 'Main Auto' }, 'autorepair', 'auto repair shop'],
  [{ craft: 'car_repair' }, 'autorepair', 'auto repair craft'],
  [{ amenity: 'vehicle_repair' }, 'autorepair', 'vehicle repair amenity'],
  [{ shop: 'car' }, null, 'car dealership is not auto repair'],
  [{ amenity: 'pharmacy', opening_hours: '24/7' }, 'pharmacy24', 'explicit 24/7 pharmacy'],
  [{ amenity: 'pharmacy', opening_hours: 'Mo-Fr 08:00-20:00' }, 'service', 'ordinary hours pharmacy stays service'],
  [{ amenity: 'pharmacy' }, 'service', 'pharmacy without hours is not promoted to 24h'],
  [{ amenity: 'university' }, 'college', 'university regression'],
  [{ amenity: 'place_of_worship' }, 'worship', 'worship regression'],
];
for (const [tags, cat, label] of cases) {
  const got = poiOf(tags as never);
  assert.equal(got?.cat ?? null, cat, label);
}
assert.equal(isHighSchool({ amenity: 'school', 'isced:level': '1-3' } as never), true, 'ISCED range 1-3 includes upper secondary');
assert.equal(poiOf({ shop: 'mall' } as never)?.sub, 'shopping_mall');
console.log(`PASS POI categories: ${cases.length} tag classifications (high school rule is ISCED 3 / grades 9-12 / explicit high-secondary tags, not every amenity=school)`);
