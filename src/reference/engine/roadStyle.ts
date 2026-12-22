import type { AdvOsmRoadClass, MapTheme } from '../types/navigation';
export interface RoadStyle{fill:string;color:string;casing:string;width:number;casingWidth:number;dash?:number[];}
const COLORS:Record<AdvOsmRoadClass,string>={A:'#f97316',B:'#facc15',C:'#f8fafc',D:'#cbd5e1',E:'#94a3b8','1':'#d6b981','2':'#b6a27d','3':'#9b8b72','4':'#a1a1aa','5':'#6ee7b7','6':'#22c55e','7':'#38bdf8'};
/** Map styling only; no geometry is added for an absent road class. */
export function roadStyleFor(roadClass:AdvOsmRoadClass|string,theme:MapTheme|string='NIGHT',widthScale=1):RoadStyle{const fill=COLORS[roadClass as AdvOsmRoadClass]??'#94a3b8',day=theme==='DAY'||theme==='HIGH_CONTRAST',base=roadClass==='A'?3.1:roadClass==='B'?2.5:roadClass==='C'?1.8:1.2,width=Math.max(.4,base*(Number.isFinite(widthScale)?widthScale:1));return{fill,color:fill,casing:day?'rgba(15,23,42,.52)':'rgba(0,0,0,.76)',width,casingWidth:width+1.6};}
