/**
 * tigerPolicy.ts — road-policy classes for US Census TIGER/Line ROADS features (TGR1/TGR2 county files).
 *
 * TGR files keep each feature's MTFCC class and primary FULLNAME. Census RTTYP (route type) is not stored, so the
 * designation is read from the primary name (`I- 70`, `US Hwy 6`, `State Rte 4`, `FM 1960`, `Co Rd 12`, …).
 * Classification is deliberately conservative for the exclusion policies: ambiguous numbered highways (`Hwy 9`)
 * are treated as state routes, unnamed primary roads are treated as possible Interstates, and service drives /
 * private roads (MTFCC S1640/S1740/S1780 share one TGR class) are excluded from every car policy. Concurrent
 * designations held only in TIGER alternate names are not visible here.
 */
export type TigerRouteType = 'INTERSTATE' | 'US' | 'STATE' | 'FRONTAGE' | 'COUNTY' | 'LOCAL';
export const TIGER_POLICIES = ['all', 'noInterstate', 'noInterstateNoState', 'localOnly'] as const;
export type TigerPolicy = (typeof TIGER_POLICIES)[number];
export const TIGER_POLICY_LABELS: Record<TigerPolicy, string> = {
  all: 'All public car roads (primary, secondary, local, ramps)',
  noInterstate: 'No Interstates',
  noInterstateNoState: 'No Interstates and no state routes (US routes, county and local roads allowed)',
  localOnly: 'Local and county roads only (no Interstate, US or state route; no limited-access roads or ramps)',
};

const DIR = String.raw`(?:(?:N|S|E|W|NE|NW|SE|SW|North|South|East|West)\s+)?`;
// "CO" is omitted on purpose: "Co Rd"/"Co Hwy" is a county road.
const ABBR = 'AL|AK|AZ|AR|CA|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|PR';
const NAMES = 'Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming|Puerto Rico';
const RX_INTERSTATE = new RegExp(String.raw`^${DIR}(?:I\s*-\s*\d|I\s+\d|IH\s*-?\s*\d|Interstate\s+(?:\d|Hwy|Highway|Route|Rte))`, 'i');
const RX_US = new RegExp(String.raw`^${DIR}(?:US\s*-?\s*(?:Hwy|Highway|Rte|Route|Rt)?\s*\d|U\s*S\s+(?:Hwy|Highway|Rte|Route)\b|United\s+States\s+(?:Hwy|Highway|Rte|Route)\b)`, 'i');
const RX_COUNTY = new RegExp(String.raw`^${DIR}(?:(?:Co|County|Cnty|Parish|Par|Township|Twp|Town|Borough)\s+(?:Rd|Road|Hwy|Highway|Rte|Route|Trunk|Ln|Line)\b|CR\s*-?\s*\d|C\s+R\s+\d|Forest\s+(?:Service\s+)?(?:Rd|Road|Rte|Route)\b|FS\s*(?:Rd|Road)?\s*-?\s*\d|National\s+Forest)`, 'i');
const RX_STATE = new RegExp(String.raw`^${DIR}(?:(?:State|St)\s+(?:Hwy|Highway|Rte|Route|Rd|Road|Spur|Loop|Trunkline|Trunk)\b|(?:SR|SH|STH)\s*-?\s*\d|(?:${ABBR})\s*-\s*\d|(?:${ABBR})\s+(?:Hwy|Highway|Rte|Route|Rt)\s*-?\s*\d|(?:${NAMES})\s+(?:State\s+)?(?:Hwy|Highway|Rte|Route|Rd|Road)\b|(?:FM|RM)\s*-?\s*\d|(?:Farm|Ranch)[\s-]+(?:to[\s-]+Market|Rd|Road)\b|(?:Loop|Spur|Park\s+Rd|Recreational\s+Rd|Beltway)\s+\d|(?:Hwy|Highway)\s*-?\s*\d|Carr(?:etera)?\.?\s*\d|Trunk\s*Hwy|M\s*-\s*\d)`, 'i');
const RX_FRONTAGE = /\b(?:Frontage|Service|Svc|Access)\s+(?:Rd|Road|Dr|Drive)\b|\bFrtg\b/i;

export function tigerRouteType(name: string): TigerRouteType {
  const s = (name || '').trim();
  if (!s) return 'LOCAL';
  const route: TigerRouteType = RX_INTERSTATE.test(s) ? 'INTERSTATE' : RX_US.test(s) ? 'US' : RX_COUNTY.test(s) ? 'COUNTY' : RX_STATE.test(s) ? 'STATE' : 'LOCAL';
  return route !== 'LOCAL' && route !== 'COUNTY' && RX_FRONTAGE.test(s) ? 'FRONTAGE' : route;
}

/**
 * Bit mask of TIGER_POLICIES that may use this feature: bit0 all · bit1 noInterstate · bit2 noInterstateNoState ·
 * bit3 localOnly. Nested by construction (localOnly ⊆ noInterstateNoState ⊆ noInterstate ⊆ all).
 * cls: 0 primary S1100 · 1 secondary S1200 · 2 local S1400 · 3 ramp S1630 · 4 service/private · 5 trail · 6 walkway · 7 other.
 */
export function tigerPolicyMask(cls: number, name: string): number {
  if (cls > 3) return 0;
  const t = tigerRouteType(name), unnamed = !(name || '').trim();
  let m = 1;
  if (t !== 'INTERSTATE' && !(cls === 0 && unnamed)) m |= 2;
  if ((m & 2) && t !== 'STATE' && t !== 'FRONTAGE' && !(cls === 0 && t !== 'US') && !(cls === 1 && unnamed)) m |= 4;
  if ((m & 4) && (cls === 1 || cls === 2) && (t === 'COUNTY' || t === 'LOCAL')) m |= 8;
  return m;
}
