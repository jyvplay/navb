export interface AdvOsmSource{id:string;name:string;url:string;onlineOnly:boolean;detail:string;license?:string;}
export const ADVOSM_SOURCES:AdvOsmSource[]=[
{id:'advosm',name:'AdvOSM Garmin maps',url:'https://rex8475.wixsite.com/advosm',onlineOnly:false,detail:'Garmin IMG downloads; not a browser routing graph.',license:'AdvOSM terms'},
{id:'osm',name:'OpenStreetMap',url:'https://www.openstreetmap.org/copyright',onlineOnly:true,detail:'Regional mapped data; completeness and freshness vary.',license:'ODbL'},
{id:'usgs',name:'USGS The National Map',url:'https://www.usgs.gov/programs/national-geospatial-program/national-map',onlineOnly:true,detail:'Public-domain US services; coverage and resolution vary.',license:'Public domain (US)'},
{id:'natural-earth',name:'Natural Earth',url:'https://www.naturalearthdata.com/',onlineOnly:false,detail:'Generalized highway overview; not street-level turn guidance.',license:'Public domain'},
];
