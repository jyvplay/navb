/** Classification of the source excerpt's jurisdiction, not a reverse geocoder.
 * NL is ambiguous (Newfoundland & Labrador / Nuevo León): never merge on abbreviation alone.
 */
export type NorthAmericanCountry = 'US' | 'CA' | 'MX';
const US = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' '));
const CANADA = new Set('AB BC MB NB NL NS NT NU ON PE QC SK YT'.split(' '));
const MEXICO = new Set('AGU BCN BCS CAM CHP CHH COA COL CMX DUR GUA GRO HID JAL MEX MIC MOR NAY NLE NL OAX PUE QUE ROO SLP SIN SON TAB TAM TLA VER YUC ZAC'.split(' '));
export function countryForArea(area: { country?: string; abbr: string; state?: string }): NorthAmericanCountry {
  if (area.country === 'US' || area.country === 'CA' || area.country === 'MX') return area.country;
  if (US.has(area.abbr)) return 'US';
  if (area.abbr === 'NL') return /newfoundland|labrador/i.test(area.state ?? '') ? 'CA' : 'MX';
  if (CANADA.has(area.abbr)) return 'CA';
  if (MEXICO.has(area.abbr)) return 'MX';
  throw new Error(`Unknown source jurisdiction: ${area.abbr} (${area.state ?? ''})`);
}
