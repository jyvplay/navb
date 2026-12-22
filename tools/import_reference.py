"""Fetch the publicly shared WatchNav reference. Do not execute imported setup scripts.
Existing files are never overwritten. Original root configuration is kept as documentation.
The receipt reports observed files, not a claim that Drive listed all source assets.
"""
import concurrent.futures as cf
import codecs, hashlib, json, os, pathlib, re, time, urllib.request
ROOT = '1rfqStroRPjNJ--XAC2roIy9VRluvntGq'
BASE = pathlib.Path(__file__).resolve().parents[1]
previous = BASE/'docs'/'workspace-import.json'
originals = {r['id']:r for r in json.loads(previous.read_text()).get('files',[])} if previous.is_file() else {}
receipt = {'source': 'https://drive.google.com/drive/folders/'+ROOT, 'files': [], 'errors': [], 'omitted': []}

def get(url):
    last = None
    for i in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent':'WatchNav-Reference-Import/1.0'}), timeout=55) as res:
                data = res.read(160_000_001)
                if len(data)>160_000_000: raise ValueError('Individual download budget exceeded')
                return data
        except Exception as err:
            last = err; time.sleep(i+0.3)
    raise RuntimeError(str(last))

def listing(id):
    import html
    text = get('https://drive.google.com/embeddedfolderview?id='+id).decode()
    rows = []
    for m in re.finditer(r'class="flip-entry" id="entry-([^"]+)"(.*?)(?=<div class="flip-entry"|$)', text, re.S):
        n = re.search(r'class="flip-entry-title">(.*?)</div>',m[2],re.S)
        if not n: continue
        name = html.unescape(re.sub(r'<[^>]+>', '', n[1]))
        rows.append([m[1],None,name,'application/vnd.google-apps.folder' if '/drive/folders/' in m[2] else 'application/octet-stream'])
    if not rows and 'flip-' not in text: raise ValueError('Embedded folder listing unavailable')
    return rows

def download(path, id, size):
    dest = BASE/path
    if path.parts[0] not in ['src','public','data','docs','scripts','test-fixtures','test-results']:
        dest = BASE/'docs'/'origin-config'/(path.name+'.txt')
    if path.as_posix() in ['src/app/page.tsx','src/app/layout.tsx','src/app/globals.css','src/db/index.ts','src/db/schema.ts','src/instrumentation.ts','src/app/api/health/route.ts']:
        dest = BASE/'docs'/'origin-config'/(str(path).replace('/','__')+'.txt')
    if not dest.exists():
        data = get('https://drive.usercontent.google.com/download?id='+id+'&export=download&confirm=t')
        if size is not None and len(data)!=size: raise ValueError('size mismatch: '+str(len(data))+' != '+str(size))
        if data[:100].lower().startswith(b'<!doctype html') and path.suffix!='.html': raise ValueError('Unexpected HTML response')
        dest.parent.mkdir(exist_ok=True, parents=True)
        dest.write_bytes(data)
    else:
        data = dest.read_bytes()
        if id in originals:
            return {**originals[id], 'currentSha256':hashlib.sha256(data).hexdigest(), 'preservedExistingFile':True}
    return {'path':str(path),'destination':str(dest.relative_to(BASE)),'id':id,'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()}

if __name__=='__main__':
    pending = {}; dirs = 0
    with cf.ThreadPoolExecutor(max_workers=20) as executor:
        pending[executor.submit(listing,ROOT)] = ('dir',pathlib.Path(''),ROOT)
        while pending:
            done,_ = cf.wait(pending,return_when=cf.FIRST_COMPLETED)
            for task in done:
                kind,path,id = pending.pop(task)
                try:
                    result = task.result()
                    if kind=='dir':
                        dirs+=1
                        for r in result:
                            name = r[2]
                            if name in ['.runtime','.env','.git','node_modules'] or name.startswith('.env.') or '/' in name or name in ['.','..']:
                                receipt['omitted'].append(str(path/name)); continue
                            child = path/name
                            if 'google-apps.folder' in r[3]: pending[executor.submit(listing,r[0])] = ('dir',child,r[0])
                            else:
                                size=r[13] if len(r)>13 else None
                                if size and size>160_000_000:
                                    receipt['omitted'].append(str(child));continue
                                pending[executor.submit(download,child,r[0],size)]=('file',child,r[0])
                    else:
                        receipt['files'].append(result)
                        if len(receipt['files'])%100==0:print('Retrieved',len(receipt['files']),'files;',dirs,'folders inspected;',len(pending),'remaining',flush=True)
                except Exception as err:receipt['errors'].append({'path':str(path),'id':id,'error':str(err)})
    dest = BASE/'docs'/'workspace-import.json';dest.parent.mkdir(exist_ok=True,parents=True)
    dest.write_text(json.dumps(receipt,indent=2));print('COMPLETE:',len(receipt['files']),'files;',len(receipt['errors']),'errors;',sum(x['bytes'] for x in receipt['files']),'bytes',flush=True)
