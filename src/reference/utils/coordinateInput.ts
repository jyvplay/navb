/** WGS84 decimal pairs, optionally in documented hemisphere form. Never assigns a
 * town's centroid to an unresolved address, swaps ambiguous order, or invents a fix. */
export function parseCoordinatePair(input:string): {lat:number;lon:number}|null {
  if(input.length>160)return null;
  const text=input.trim().toUpperCase();
  const decimal=/^([+-]?\d{1,2}(?:\.\d+)?)(?:\s*,\s*|\s+)([+-]?\d{1,3}(?:\.\d+)?)$/;
  const prefix=/^([NS])\s*(\d{1,2}(?:\.\d+)?)\s*°?(?:\s*,\s*|\s+)([EW])\s*(\d{1,3}(?:\.\d+)?)\s*°?$/;
  const suffix=/^(\d{1,2}(?:\.\d+)?)\s*°?\s*([NS])(?:\s*,\s*|\s+)(\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])$/;
  let lat:number,lon:number;let m:RegExpMatchArray|null;
  if((m=text.match(decimal))){lat=Number(m[1]);lon=Number(m[2]);}
  else if((m=text.match(prefix))){lat=Number(m[2])*(m[1]==='S'?-1:1);lon=Number(m[4])*(m[3]==='W'?-1:1);}
  else if((m=text.match(suffix))){lat=Number(m[1])*(m[2]==='S'?-1:1);lon=Number(m[3])*(m[4]==='W'?-1:1);}
  else return null;
  return Number.isFinite(lat)&&Number.isFinite(lon)&&Math.abs(lat)<=90&&Math.abs(lon)<=180?{lat,lon}:null;
}
