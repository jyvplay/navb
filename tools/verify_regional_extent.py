"""Narrow mapped point records to their recorded local graph clip, preserving exact node IDs.
Reusable postcondition for point packs; run the original pack builders after this.
"""
import json,gzip,hashlib,pathlib,sys
root=pathlib.Path(__file__).resolve().parents[1];id=sys.argv[1] if len(sys.argv)>1 else 'golden-front-range-local'
if not all(c.isalnum() or c=='-' for c in id):raise ValueError('Invalid region ID')
idx=json.loads((root/'public/routing/index.json').read_text());r=next(row for row in idx['regions'] if row['id']==id);s,w,n,e=r['clipBounds'];dir=root/'data/geofabrik'/id
inside=lambda p:s<=p['lat']<=n and w<=p['lon']<=e
stats=json.loads((dir/'stats.json').read_text());p=dir/'addresses.jsonl.gz';before=0;kept=0
with gzip.open(p,'rt') as a,gzip.open(str(p)+'.tmp','wt',compresslevel=9) as b:
    for line in a:
        before+=1
        if inside(json.loads(line)):b.write(line);kept+=1
pathlib.Path(str(p)+'.tmp').replace(p)
stats['counts']['address_nodes']=kept;stats['files'][p.name]=hashlib.sha256(p.read_bytes()).hexdigest()
for key in ['milestones','openings']:
    p=dir/(key+'.json');data=[v for v in json.loads(p.read_text()) if inside(v)];p.write_text(json.dumps(data,separators=(',',':')));stats['counts'][key]=len(data);r[key]=len(data);stats['files'][p.name]=hashlib.sha256(p.read_bytes()).hexdigest()
stats['clipBounds']=[s,w,n,e];(dir/'stats.json').write_text(json.dumps(stats,indent=2));(root/'public/routing/index.json').write_text(json.dumps(idx,separators=(',',':'))+'\n')
with gzip.open(dir/'addresses.jsonl.gz','rt') as f:assert all(inside(json.loads(line)) for line in f)
assert kept>0
report={'id':id,'clipBounds':[s,w,n,e],'inputRecords':before,'retainedMappedAddresses':kept,'discardedOutsideClip':before-kept,'sourceSha256':r['sourceSha256'],'allPointsInside':True,'note':'Only supplied point records are retained. No invented address, interpolation or road-access link.'}
(root/'docs'/'golden-address-extent.json').write_text(json.dumps(report,indent=2));print(report)
