"""Bounded GET transport for the reference's museum and pharmacy source builders.
Only complete count-sentinel-verified tile responses are saved. Public OSM service,
small fixed inventory, two requests at a time; a 429 is never retried immediately.
"""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import gzip,json,urllib.parse,urllib.request,time,sys
root=Path(__file__).resolve().parents[1]
tiles={'mx-caribbean':[14,-118.5,24,-65],'na-sw':[24,-125.5,38,-100],'na-tx-ok':[24,-100,38,-92],'na-se-west':[24,-92,38,-84],'na-se-east':[24,-84,38,-65],'na-nw':[38,-125.5,55,-100],'na-nc':[38,-100,55,-84],'na-ne-west':[38,-84,55,-75],'na-ne-east':[38,-75,55,-52],'ak-ca-north':[55,-172,72,-52],'hawaii':[18.8,-160.5,22.4,-154.5]}
endpoint='https://maps.mail.ru/osm/tools/overpass/api/interpreter'
def run(item):
    group,tile=item;box=','.join(map(str,tiles[tile]));p=root/'data/civic'/(group+'-tiles')/(tile+'.json.gz')
    src='nwr["amenity"="pharmacy"]["opening_hours"~"24/7|00:00-24:00|24h",i]('+box+');' if group=='pharmacy24' else '('+''.join('nwr'+tags+'('+box+');' for tags in ['["tourism"="museum"]','["amenity"="museum"]','["tourism"="gallery"]','["museum"~"^(art|history|science)$",i]'])+');'
    q='[out:json][timeout:45];'+src+'out center meta;out count;'
    try:
        if p.is_file():data=gzip.decompress(p.read_bytes())
        else:
            u=endpoint+'?'+urllib.parse.urlencode({'data':q});req=urllib.request.Request(u,headers={'User-Agent':'WatchNavStudio/26 bounded place directory','Accept':'application/json'})
            with urllib.request.urlopen(req,timeout=46) as r:data=r.read(24*1048576+1)
        if len(data)>24*1048576:raise ValueError('Tile exceeds bounded source budget')
        doc=json.loads(data);rows=doc['elements'];count=[r for r in rows if r['type']=='count'];features=[r for r in rows if r['type'] in ('node','way','relation')]
        if doc.get('remark') or len(count)!=1 or len(features)!=int(count[0]['tags']['total']):raise ValueError('Incomplete source response')
        p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(gzip.compress(data,compresslevel=6));print(group,tile,len(features),'verified',flush=True)
        return {'kind':group,'tile':tile,'source':endpoint,'bbox':tiles[tile],'sourceDataAt':doc.get('osm3s',{}).get('timestamp_osm_base'),'records':len(features)}
    except Exception as e:print(group,tile,'pending:',e,flush=True);return {'kind':group,'tile':tile,'error':str(e)}
with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(run,[(g,t) for g in (sys.argv[1:] or ['pharmacy24','museum']) for t in tiles]))
(root/'docs'/'current-place-import.json').write_text(json.dumps(results,indent=2))
