"""Catalog Census 2024 ROADS sources, not installed maps. Read only the directory listing
and small 1:20M cartographic boundary metadata. Never download county road archives here."""
import urllib.request as u,re,struct,io,zipfile,json
from pathlib import Path
R=Path(__file__).resolve().parent.parent
states=dict(x.split(':') for x in '01:AL 02:AK 04:AZ 05:AR 06:CA 08:CO 09:CT 10:DE 11:DC 12:FL 13:GA 15:HI 16:ID 17:IL 18:IN 19:IA 20:KS 21:KY 22:LA 23:ME 24:MD 25:MA 26:MI 27:MN 28:MS 29:MO 30:MT 31:NE 32:NV 33:NH 34:NJ 35:NM 36:NY 37:NC 38:ND 39:OH 40:OK 41:OR 42:PA 44:RI 45:SC 46:SD 47:TN 48:TX 49:UT 50:VT 51:VA 53:WA 54:WV 55:WI 56:WY 72:PR'.split())
base='https://www2.census.gov/geo/tiger/';ids=set(re.findall(r'tl_2024_(\d{5})_roads.zip',u.urlopen(base+'TIGER2024/ROADS/',timeout=30).read().decode()));z=zipfile.ZipFile(io.BytesIO(u.urlopen(base+'GENZ2024/shp/cb_2024_us_county_20m.zip',timeout=50).read(4000000)))
b=z.read(next(f for f in z.namelist() if f.endswith('.dbf')));g=z.read(next(f for f in z.namelist() if f.endswith('.shp')));n=struct.unpack_from('<I',b,4)[0];h,d=struct.unpack_from('<HH',b,8);fields=[];p=32;off=1
while b[p]!=13:
 name=b[p:p+11].split(b'\0')[0].decode();ln=b[p+16];fields.append((name,off,ln));p+=32;off+=ln
idx=R/'public/tiger/index.json';catalog=json.loads(idx.read_bytes());old={str(c['fips']):c for c in catalog['counties']};p=100
for i in range(n):
 size=8+2*struct.unpack_from('>i',g,p+4)[0];x,y,X,Y=struct.unpack_from('<dddd',g,p+12);p+=size
 vals={name:b[h+i*d+k:h+i*d+k+l].decode('latin1').strip() for name,k,l in fields};fips=vals['GEOID'];st=states.get(fips[:2],'');
 if fips not in ids:continue
 label=vals.get('NAMELSAD',vals.get('NAME',fips));row=old.get(fips,dict(fips=fips,county=label+', '+st,metro=label,roads=0,points=0,bytes=0,country='US',bbox=[round(y,6),round(x,6),round(Y,6),round(X,6)]));row.update(dict(state=st,availability='census-source',sourceYear=2024,liveFile='/tiger/'+fips+'.live.tgr.bin',installed=False));row.setdefault('file',row['liveFile']);old[fips]=row
# Small independent cities can be absent from the generalized 1:20M cartographic layer.
# Resolve them against matching FIPS in the Census county feature service; never invent a bounding box.
missing=sorted(ids-{c['fips'] for c in old.values() if c.get('availability')=='census-source'})
if missing:
 import urllib.parse
 cond='GEOID IN ('+','.join("'"+v+"'" for v in missing)+')'
 params=urllib.parse.urlencode(dict(where=cond,outFields='GEOID,NAME,STATE',returnGeometry='true',outSR=4326,maxAllowableOffset=.001,f='json'))
 try:
  src=json.load(u.urlopen('https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1/query?'+params,timeout=35))
  for v in src.get('features',[]):
   a=v['attributes'];f=a['GEOID'];xy=[pt for ring in v['geometry'].get('rings',[]) for pt in ring]
   if f not in ids or not xy:continue
   X,Y=zip(*[(p[0],p[1]) for p in xy]);st=states.get(f[:2],'');label=a['NAME']
   old[f]=dict(fips=f,county=label+', '+st,metro=label,state=st,country='US',roads=0,points=0,bytes=0,installed=False,sourceYear=2024,availability='census-source',file='/tiger/'+f+'.live.tgr.bin',liveFile='/tiger/'+f+'.live.tgr.bin',bbox=[min(Y),min(X),max(Y),max(X)])
 except Exception as error:print('Unresolved source IDs:',missing,error)
catalog['counties']=list(old.values());catalog['sourceDirectory']=base+'TIGER2024/ROADS/';catalog['directoryCount']=len(ids);catalog['note']='Source entries are not installed or downloaded files. Unknown sizes and counts are not measured until read.';idx.write_text(json.dumps(catalog,separators=(',',':'))+'\n');print(len(ids),'Census directory files;',sum(c.get('availability')=='census-source' for c in old.values()),'named county sources; no ZIP road packs downloaded.')
