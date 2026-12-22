/** Validate provider geometry without inventing corrections, connectors, or lanes. */
type Point = [number, number];
type Obj = Record<string, unknown>;
const record = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const coord = (v: unknown): v is Point => Array.isArray(v) && v.length >= 2 && finite(v[0]) && finite(v[1]) && Math.abs(v[0]) <= 180 && Math.abs(v[1]) <= 85.051129;
const radians = (v:number) => v*Math.PI/180;
export function separationMeters(a:Point,b:Point) {
  const dlat=radians(b[1]-a[1]),dlon=radians(b[0]-a[0]);
  const h=Math.sin(dlat/2)**2+Math.cos(radians(a[1]))*Math.cos(radians(b[1]))*Math.sin(dlon/2)**2;
  return 12742000*Math.asin(Math.sqrt(Math.min(1,Math.max(0,h))));
}
const laneIndications=new Set(['none','uturn','sharp right','right','slight right','straight','slight left','left','sharp left']);
export function validateProviderRoute(body: unknown, from: Point, to: Point, snapM: number): string | null {
  if(!record(body) || body.code!=='Ok' || !Array.isArray(body.waypoints) || body.waypoints.length!==2 || !Array.isArray(body.routes) || !body.routes.length) return 'Missing route or endpoints.';
  const snapped: Point[]=[];
  for(let i=0;i<2;i++) {
    const w=body.waypoints[i];
    if(!record(w) || !coord(w.location) || !finite(w.distance) || w.distance<0 || w.distance>snapM+2) return 'Invalid endpoint snap.';
    if(separationMeters(i===0?from:to,w.location)>snapM+2) return 'The returned road is outside the requested snap radius.';
    snapped.push(w.location);
  }
  for(const route of body.routes) {
    if(!record(route) || !finite(route.distance) || route.distance<=0 || !finite(route.duration) || route.duration<=0 || !Array.isArray(route.legs) || route.legs.length!==1) return 'Invalid route distance, duration, or legs.';
    let first:Point|null=null,last:Point|null=null,pointCount=0,stepDistance=0;
    for(const leg of route.legs) {
      if(!record(leg) || !Array.isArray(leg.steps) || leg.steps.length<2 || leg.steps.length>20000) return 'Missing turn-by-turn geometry.';
      for(const step of leg.steps) {
        if(!record(step) || !finite(step.distance) || step.distance<0 || !finite(step.duration) || step.duration<0 || !record(step.geometry) || step.geometry.type!=='LineString' || !Array.isArray(step.geometry.coordinates) || !step.geometry.coordinates.length) return 'Invalid maneuver geometry.';
        const points=step.geometry.coordinates;
        for(const p of points) if(!coord(p)) return 'A route coordinate is invalid.';
        pointCount+=points.length;
        if(pointCount>180000) return 'Route geometry exceeds the bounded point budget.';
        const start=points[0] as Point,end=points[points.length-1] as Point;
        if(last && separationMeters(last,start)>5) return 'Disconnected route geometry; no connector was substituted.';
        if(!record(step.maneuver) || !coord(step.maneuver.location) || separationMeters(step.maneuver.location,start)>10) return 'Maneuver and road geometry disagree.';
        first ??= start; last=end; stepDistance+=step.distance;
        if(step.intersections!==undefined) {
          if(!Array.isArray(step.intersections)) return 'Invalid intersection data.';
          for(const intersection of step.intersections) {
            if(!record(intersection) || !coord(intersection.location)) return 'Invalid intersection location.';
            if(intersection.lanes!==undefined) {
              if(!Array.isArray(intersection.lanes) || intersection.lanes.length>16) return 'Invalid lane evidence.';
              for(const lane of intersection.lanes) if(!record(lane) || typeof lane.valid!=='boolean' || !Array.isArray(lane.indications) || !lane.indications.length || lane.indications.some(v=>typeof v!=='string'||!laneIndications.has(v))) return 'Malformed lane evidence; guidance was rejected.';
            }
          }
        }
      }
    }
    if(!first || !last || separationMeters(first,snapped[0])>10 || separationMeters(last,snapped[1])>10) return 'Route geometry does not reach the snapped endpoints.';
    if(Math.abs(stepDistance-route.distance)>Math.max(5,route.distance*.01)) return 'Maneuver distances disagree with the route total.';
    // Drawn-length consistency: the actual polyline must measure (haversine) within 3% of the
    // claimed distance. Simplified/corner-cut geometry measures short on curves — that is the
    // line that leaves the road and crosses buildings — so it is rejected, never smoothed over.
    let drawnM = 0; let prevPt: Point | null = null;
    for(const leg of route.legs) {
      if(!record(leg) || !Array.isArray(leg.steps)) continue;
      for(const step of leg.steps) {
        if(!record(step) || !record(step.geometry) || !Array.isArray(step.geometry.coordinates)) continue;
        for(const p of step.geometry.coordinates as Point[]) {
          if(prevPt) drawnM += separationMeters(prevPt, p);
          prevPt = p;
        }
      }
    }
    if(!(drawnM>0) || Math.abs(drawnM-route.distance)>Math.max(25,route.distance*.03)) return 'Drawn geometry length disagrees with the route distance (simplified or spliced geometry).';
  }
  return null;
}
