#!/usr/bin/env python3
"""List crates.io packages in lt's dependency graph released fewer than N days ago.

Usage: crates/ligus-term/scripts/check-dep-age.py [--list] [days=7]
Covers only what `cargo tree -p ligus-term` reaches (every target, normal,
build and dev edges), not the rest of the workspace lockfile. Run it from
anywhere in the repository. --list prints the packages it would check, one
"name version" per line, and makes no network requests.
Exit 1 if any are too new. Pin them back with
  cargo update -p <name>@<version> --precise <older>
"""
import datetime, json, os, re, subprocess, sys, urllib.request

args = sys.argv[1:]
list_only = "--list" in args
args = [a for a in args if a != "--list"]
days = int(args[0]) if args else 7
root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
cutoff = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=days)

tree = subprocess.run(
    ["cargo", "tree", "--locked", "--manifest-path", os.path.join(root, "Cargo.toml"),
     "-p", "ligus-term", "--target", "all", "-e", "normal,build,dev",
     "--prefix", "none", "--format", "{p}"],
    check=True, capture_output=True, text=True,
).stdout
reached = set()
for line in tree.splitlines():
    parts = line.split()
    if len(parts) >= 2 and parts[1].startswith("v"):
        reached.add((parts[0], parts[1][1:]))
if not reached:
    sys.exit("cargo tree listed no packages for ligus-term")

# Plain parsing so it runs on any Python 3 (no tomllib before 3.11).
with open(os.path.join(root, "Cargo.lock")) as f:
    text = f.read()
registry = re.findall(r'name = "([^"]+)"\nversion = "([^"]+)"\nsource = "registry\+', text)
pkgs = sorted(p for p in set(registry) if p in reached)

if list_only:
    for name, version in pkgs:
        print(name, version)
    sys.exit(0)

bad = []
for name, version in pkgs:
    url = f"https://crates.io/api/v1/crates/{name}/{version}"
    req = urllib.request.Request(url, headers={"User-Agent": "ligus-term dep-age check"})
    with urllib.request.urlopen(req) as resp:
        v = json.load(resp)["version"]
    created = datetime.datetime.fromisoformat(v["created_at"].replace("Z", "+00:00"))
    if created > cutoff:
        bad.append((name, version, v["created_at"][:10]))
for b in bad:
    print("too new: %s %s (%s)" % b)
sys.exit(1 if bad else 0)
