#!/usr/bin/env python3
"""asset_attribution_check.py — the generic credits gate.

Cross-references the asset-attribution ledger (LICENSE.ASSETS by
default) against the tracked asset files on disk:
  - every tracked asset file must be documented in the ledger
  - every documented asset path must exist on disk
Generated derivatives are excluded with --generated (repeatable).
A repo with no assets passes vacuously; the ledger itself is only
required once assets exist (conformance already binds class: game).

Usage: asset_attribution_check.py [--ledger LICENSE.ASSETS]
                                  [--generated DIR]...
"""
import argparse
import re
import subprocess
import sys
from pathlib import Path

ASSET_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".glb", ".gltf",
              ".ogg", ".mp3", ".wav", ".flac", ".ttf", ".otf", ".woff", ".woff2",
              ".kra", ".ase", ".aseprite", ".blend"}
PATH_TOKEN = re.compile(
    r"[\w./ -]+\.(?:" + "|".join(ext.lstrip(".") for ext in ASSET_EXTS) + r")",
    re.IGNORECASE)


def tracked_assets(generated):
    out = subprocess.run(["git", "ls-files"], capture_output=True, text=True, check=True)
    files = []
    for line in out.stdout.splitlines():
        p = Path(line)
        if p.suffix.lower() not in ASSET_EXTS:
            continue
        if any(str(p).startswith(gen) for gen in generated):
            continue
        files.append(line)
    return sorted(files)


def documented_paths(ledger_path):
    if not Path(ledger_path).exists():
        return set()
    text = Path(ledger_path).read_text(encoding="utf-8", errors="replace")
    return {match.strip().strip("`*()") for match in PATH_TOKEN.findall(text)}


def matches(disk_name, ledger_entry):
    """A ledger row matches a disk file by suffix containment either way."""
    a, b = disk_name.lower(), ledger_entry.lower()
    return a.endswith(b) or b.endswith(a)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--ledger", default="LICENSE.ASSETS")
    parser.add_argument("--generated", action="append", default=[])
    args = parser.parse_args()

    on_disk = tracked_assets(args.generated)
    in_ledger = documented_paths(args.ledger)

    if not on_disk and not in_ledger:
        print("asset_attribution: no assets, no ledger — vacuously satisfied")
        return 0
    if on_disk and not Path(args.ledger).exists():
        print(f"asset_attribution: FAIL — {len(on_disk)} tracked asset file(s) "
              f"but no {args.ledger}", file=sys.stderr)
        return 1

    undocumented = sorted(name for name in on_disk
                          if not any(matches(name, entry) for entry in in_ledger))
    missing = sorted(entry for entry in in_ledger
                     if not any(matches(name, entry) for name in on_disk))

    failures = 0
    for name in undocumented:
        print(f"asset_attribution: FAIL — undocumented asset: {name}", file=sys.stderr)
        failures += 1
    for name in missing:
        print(f"asset_attribution: FAIL — documented but absent: {name}", file=sys.stderr)
        failures += 1
    if failures:
        print(f"asset_attribution: {failures} failure(s)", file=sys.stderr)
        return 1
    print(f"asset_attribution: clean ({len(on_disk)} assets, all documented)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
