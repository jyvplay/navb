"""Bounded, explicit import of the user-supplied public Drive workspace.
Never downloads statewide/continental PBF, Garmin IMG, or binary map packs.
Preserves an import receipt; catalogs are not proof of local coverage.
"""
import concurrent.futures
import hashlib
import html
import json
import os
import re
import threading
import time
import urllib.request

ROOTS = {
    "src": "1Oja8NBZIwo9tvQ7LU1TK1dCc7mtb0aNa",
    "docs": "1pWYZjKrH6_hhIEYXuIO4vKZFNQSd0riu",
    "public": "1rZg0FWfp1NDyYT-6MptiQHjLk7yDnGBs",
    "data": "12N6krsbxniuMJfFlivK_fylFmiMyCbuC",
    "scripts": "1ESB19P9HBgKR720nNUwQDT7id4ZCME15",
}
MAX_FILE = 4 * 1024 * 1024
MAX_TOTAL = 65 * 1024 * 1024
lock = threading.Lock()
receipt = {"source": "https://drive.google.com/drive/folders/1kX9g4iT2oK9e2QlgOaTEYO2ovJ--cild", "imported": [], "skipped": [], "bytes": 0, "limits": {"per_file": MAX_FILE, "total": MAX_TOTAL}}

def fetch(url, limit):
    req = urllib.request.Request(url, headers={"User-Agent": "WatchNav-Reference-Import/1.0"})
    with urllib.request.urlopen(req, timeout=40) as r:
        data = r.read(limit + 1)
        if len(data) > limit:
            raise ValueError("bounded file size exceeded")
        return data

def listing(path, id):
    try:
        text = fetch("https://drive.google.com/embeddedfolderview?id=" + id, 8*1024*1024).decode()
        found = {}
        for m in re.finditer(r'class="flip-entry" id="entry-([^\"]+)"(.*?)(?=<div class="flip-entry"|$)', text, re.S):
            n = re.search(r'class="flip-entry-title">(.*?)</div>', m.group(2), re.S)
            if not n:
                continue
            name = html.unescape(re.sub('<[^>]+>', '', n.group(1)))
            isdir = '/drive/folders/' in m.group(2)
            if "/" in name or name.startswith(".") or len(name) > 150:
                continue
            found[m.group(1)] = (path + "/" + name, m.group(1), isdir)
        return list(found.values())
    except Exception as e:
        with lock:
            receipt["skipped"].append({"path": path, "id": id, "reason": str(e)})
        return []

def download(item):
    path, id, _ = item
    if path == "scripts/import-reference.py" or path.endswith((".osm.pbf", ".img", ".bin", ".zip", ".tar", ".gz", ".mbtiles")):
        with lock: receipt["skipped"].append({"path": path, "id": id, "reason": "excluded bulk/binary archive"})
        return
    try:
        with lock:
            if receipt["bytes"] >= MAX_TOTAL:
                raise ValueError("total import budget exceeded")
        if os.path.isfile(path):
            with open(path, 'rb') as f: data = f.read(MAX_FILE + 1)
        else:
            data = fetch("https://drive.usercontent.google.com/download?export=download&confirm=t&id=" + id, MAX_FILE)
        if len(data) > MAX_FILE:
            raise ValueError("bounded file size exceeded")
        if data.lstrip().startswith(b"<!DOCTYPE html") and not path.endswith(".html"):
            raise ValueError("Drive returned HTML, not the original asset")
        with lock:
            if receipt["bytes"] + len(data) > MAX_TOTAL:
                raise ValueError("total import budget exceeded")
            receipt["bytes"] += len(data)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)
        with lock:
            receipt["imported"].append({"path": path, "id": id, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})
    except Exception as e:
        with lock: receipt["skipped"].append({"path": path, "id": id, "reason": str(e)})

if __name__ == "__main__":
    import sys
    roots = {k:v for k,v in ROOTS.items() if not sys.argv[1:] or k in sys.argv[1:]}
    queue = list(roots.items())
    files = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        while queue:
            results = list(pool.map(lambda x: listing(*x), queue))
            queue = []
            for rows in results:
                for path, id, isdir in rows:
                    if isdir: queue.append((path,id))
                    else: files.append((path,id,False))
            print("Discovered",len(files),"files;",len(queue),"folders pending",flush=True)
        list(pool.map(download,files))
    os.makedirs("docs", exist_ok=True)
    out = "docs/REFERENCE_IMPORT_" + "_".join(roots) + ".json"
    with open(out,"w") as f: json.dump(receipt,f,indent=2)
    print(json.dumps({"imported":len(receipt["imported"]),"bytes":receipt["bytes"],"skipped":receipt["skipped"]},indent=2),flush=True)
