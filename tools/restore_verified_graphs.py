"""Recover original regional WNG5 graphs only when the recorded hash and size match.
Unpack locally supplied neighborhood containers into static, offline-cacheable assets.
Never invent geometries, dates, addresses, or turn restrictions.
"""
import base64, concurrent.futures, datetime, hashlib, json, os, pathlib, urllib.request
ROOT=pathlib.Path(__file__).resolve().parents[1]
os.chdir(ROOT)
refs={r['path']:r['id'] for r in json.load(open('docs/reference-origin/drive-tree.json'))}
index=json.load(open('public/routing/index.json')); rows={r['id']:r for r in index['regions']}
records=[]
def fetch(id,limit=16_000_000):
    with urllib.request.urlopen('https://drive.usercontent.google.com/download?id='+id+'&export=download',timeout=45) as response:
        b=response.read(limit+1)
        if len(b)>limit:raise ValueError('Asset exceeds budget')
        return b

def verify(b,size,digest):
    if len(b)!=size or hashlib.sha256(b).hexdigest()!=digest:raise ValueError('Source size or SHA-256 mismatch')

def save(p,b,size,digest):
    verify(b,size,digest);p=pathlib.Path(p);p.parent.mkdir(exist_ok=True,parents=True);p.write_bytes(b)
    records.append({'path':str(p),'bytes':size,'sha256':digest})

for f in sorted(pathlib.Path('data/neighborhoods').glob('*.json')):
    doc=json.loads(f.read_text());m=doc.get('meta',{});id=m.get('id')
    if not id or not doc.get('graph'):continue
    for key,field,prefix,blobDir,hashKey,sizeKey in [('graph','file','','routing','sha256','bytes'),('address','addrFile','','routing','addrSha256','addrBytes'),('scene','sceneFile','','scenes','sceneSha256','sceneBytes')]:
        if doc.get(key) and m.get(field):
            name=pathlib.Path(m[field]).name;save('public/'+blobDir+'/'+name,base64.b64decode(doc[key]),m[sizeKey],m[hashKey])
    rows[id]={**rows.get(id,{}),**m,'installed':True}

historic=json.loads(fetch(refs['public/routing/index.json']))
def restore(row):
    id=row['id'];rel='public/routing/'+row['file'];dat=rows.get(id,{})
    if rel not in refs or pathlib.Path('public/routing/'+dat.get('file','')).is_file():return
    if not row.get('sourceSha256') or row.get('version',0)<5:return
    b=fetch(refs[rel]);save(rel,b,row['bytes'],row['sha256'])
    a='public/routing/'+row.get('addrFile','')
    hasAddress=False
    if a in refs:
        save(a,fetch(refs[a]),row['addrBytes'],row['addrSha256']);hasAddress=True
    rows[id]={**row,'id':id,'country':'US','scope':'state','installed':True,'addressInstalled':hasAddress,'sourceUrl':'https://download.geofabrik.de/north-america/us/'+id+'.html','sourceNote':'Hash-verified historical reference snapshot, not current road-law verification.'}
    print('Restored',id,row['ways'],'ways;',row.get('addrCount',0),'address records',flush=True)
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as e:list(e.map(restore,historic['regions']))
index['regions']=sorted(rows.values(),key=lambda r:r['id']);pathlib.Path('public/routing/index.json').write_text(json.dumps(index,separators=(',',':'))+'\n')
pathlib.Path('docs/verified-graph-restoration.json').write_text(json.dumps({'measuredAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'source':'Reference Drive attachments and local base64 neighborhood records; byte count and SHA-256 verified before writing.','files':records},indent=2))
print('Verified',len(records),'payloads;',sum(r['bytes'] for r in records),'bytes.')
