#!/usr/bin/env python3
"""Extract OSM motor-road ways, address nodes, restrictions, and road POIs.

Usage: python3 scripts/geofabrik/extract.py data/geofabrik/<region>.osm.pbf data/geofabrik/<region>
Requires pyosmium. Output is source data for the compact WNG3 graph and the
verified PostgreSQL importer, NOT a complete driving-safety database.

Public motor-road candidates include motorway through tertiary, their links,
residential, unclassified and living_street. Explicitly barred access is
excluded. Conditional access, all turn relations, temporal closures and lane
legality are recorded where available but NOT enforced by the node-based graph.
Only mapped addr:housenumber + addr:street NODES are counted as address rows;
addresses attached solely to ways/relations are not included.
"""
import gzip
import hashlib
import json
import os
import sys
import time

import osmium

# Keep in sync with CLASS_TABLE in scripts/geofabrik/build-graph.mjs.
MOTOR_CLASSES = {
    "motorway", "trunk", "primary", "secondary", "tertiary",
    "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link",
    "residential", "unclassified", "living_street",
}
BLOCKED_ACCESS = {"private", "no"}


class Extractor(osmium.SimpleHandler):
    def __init__(self, out_dir):
        super().__init__()
        self.ways_fh = gzip.open(os.path.join(out_dir, "ways.jsonl.gz"), "wt", encoding="utf-8")
        self.rest_fh = gzip.open(os.path.join(out_dir, "restrictions.jsonl.gz"), "wt", encoding="utf-8")
        self.address_fh = gzip.open(os.path.join(out_dir, "addresses.jsonl.gz"), "wt", encoding="utf-8")
        self.milestones = []
        self.openings = []
        self.counts = {"ways_seen": 0, "ways_kept": 0, "ways_dropped_missing_coords": 0,
                       "relations_restriction": 0, "milestones": 0, "openings": 0,
                       "address_nodes": 0, "nodes_seen": 0}

    def node(self, n):
        self.counts["nodes_seen"] += 1
        t = n.tags
        if not n.location.valid():
            return
        lat, lon = round(n.location.lat, 7), round(n.location.lon, 7)
        number = t.get("addr:housenumber", "").strip()
        street = t.get("addr:street", "").strip()
        if number and street:
            record = {"osmNodeId": n.id, "lat": lat, "lon": lon,
                      "number": number, "street": street,
                      "city": t.get("addr:city", ""), "postcode": t.get("addr:postcode", "")}
            self.address_fh.write(json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n")
            self.counts["address_nodes"] += 1
        hw = t.get("highway")
        em = t.get("emergency")
        if hw == "milestone":
            self.milestones.append({
                "id": n.id, "lat": lat, "lon": lon,
                "ref": t.get("ref", ""), "name": t.get("name", ""),
                "distance": t.get("distance", ""), "route_ref": t.get("route_ref", ""),
            })
            self.counts["milestones"] += 1
        elif em == "turnaround" or em == "emergency_bay" or hw == "emergency_bay":
            kind = "EMERGENCY_TURNAROUND" if em == "turnaround" else "EMERGENCY_BAY"
            self.openings.append({
                "id": n.id, "lat": lat, "lon": lon,
                "kind": kind, "ref": t.get("ref", ""), "name": t.get("name", ""),
            })
            self.counts["openings"] += 1

    def way(self, w):
        self.counts["ways_seen"] += 1
        t = w.tags
        hw = t.get("highway")
        if hw not in MOTOR_CLASSES or t.get("area") == "yes":
            return
        if any(t.get(tag) in BLOCKED_ACCESS for tag in ("access", "vehicle", "motor_vehicle", "motorcar")):
            return
        ids, coords = [], []
        for nd in w.nodes:
            if not nd.location.valid():
                self.counts["ways_dropped_missing_coords"] += 1
                return
            ids.append(nd.ref)
            coords.append(nd.location.lat)
            coords.append(nd.location.lon)
        if len(ids) < 2:
            return
        rec = {
            "id": w.id, "hw": hw,
            "name": t.get("name", ""), "ref": t.get("ref", ""),
            "maxspeed": t.get("maxspeed", ""), "oneway": t.get("oneway", ""),
            "lanes": t.get("lanes", ""), "junction": t.get("junction", ""),
            "bridge": t.get("bridge", ""), "tunnel": t.get("tunnel", ""),
            "layer": t.get("layer", ""), "turn_lanes": t.get("turn:lanes", ""),
            "surface": t.get("surface", ""), "access": t.get("access", ""),
            "motor_vehicle": t.get("motor_vehicle", ""),
            "n": ids, "c": [int(round(v * 1e7)) for v in coords],
        }
        self.ways_fh.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n")
        self.counts["ways_kept"] += 1

    def relation(self, r):
        if r.tags.get("type") != "restriction":
            return
        members = [{"type": m.type, "ref": m.ref, "role": m.role} for m in r.members]
        rec = {
            "id": r.id,
            "restriction": r.tags.get("restriction", ""),
            "conditional": r.tags.get("restriction:conditional", ""),
            "except": r.tags.get("except", ""),
            "members": members,
        }
        self.rest_fh.write(json.dumps(rec, separators=(",", ":")) + "\n")
        self.counts["relations_restriction"] += 1

    def close(self):
        self.ways_fh.close()
        self.rest_fh.close()
        self.address_fh.close()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(2)
    src, out_dir = sys.argv[1], sys.argv[2]
    os.makedirs(out_dir, exist_ok=True)
    started = time.time()
    ex = Extractor(out_dir)
    ex.apply_file(src, locations=True)
    ex.close()
    with open(os.path.join(out_dir, "milestones.json"), "w", encoding="utf-8") as fh:
        json.dump(ex.milestones, fh, ensure_ascii=False)
    with open(os.path.join(out_dir, "openings.json"), "w", encoding="utf-8") as fh:
        json.dump(ex.openings, fh, ensure_ascii=False)
    file_names = ["ways.jsonl.gz", "restrictions.jsonl.gz", "addresses.jsonl.gz", "milestones.json", "openings.json"]
    stats = {
        "source": os.path.basename(src),
        "sourceSha256": sha256_file(src),
        "extractSeconds": round(time.time() - started, 1),
        "counts": ex.counts,
        "files": {name: sha256_file(os.path.join(out_dir, name)) for name in file_names},
    }
    with open(os.path.join(out_dir, "stats.json"), "w", encoding="utf-8") as fh:
        json.dump(stats, fh, indent=2)
    print(json.dumps(stats["counts"], indent=2))
    print(f"extract finished in {stats['extractSeconds']} s")


if __name__ == "__main__":
    main()
