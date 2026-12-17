"""Manually refresh the current semester or publish a new local semester."""
from __future__ import annotations

import argparse
import asyncio
import os
import shutil
import sys
import tempfile
from datetime import datetime
from pathlib import Path
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "scripts"))

import build_embedding_bundle
from verify_artifact_bundle import sha256, verify_bundle
from fju_outline.config import DatasetPaths
from fju_outline.embedding_cache import CachedEncoder
from fju_outline.io import write_json, iter_jsonl
from fju_outline.artifacts import _canonical_source_for_artifact
from fju_outline.semester import changes, download, prepare, read, sis_dir
from fju_outline.weekly import FILENAME, WeeklyIndex, build

STORE = ROOT / "data/artifacts"
CURRENT = STORE / "current.json"


def validate(folder):
    result = verify_bundle(artifact_dir=folder/"vector", lock=folder/"bundle-lock.json",
                           canonical=next((folder/"canonical").glob("course_outlines_*.jsonl")),
                           require_app_validator=True)
    directory = folder / "vector"
    manifest = read(directory / "artifact-manifest.json")
    weekly = WeeklyIndex.load(directory, manifest, read(directory / "catalog.json"))
    if weekly is None or not weekly.passages:
        raise ValueError("Missing weekly vectors or weekly excerpts")
    print(result, "weekly passages:", len(weekly.passages), flush=True)
    return manifest


def activate(folder, current):
    if folder.parent != STORE or not folder.is_dir() or folder.resolve().parent != STORE.resolve():
        raise ValueError("Unknown local release")
    if not (folder/"snapshot.json").is_file() or not (folder/"bundle-lock.json").is_file():
        raise ValueError("This directory has no complete semester release")
    manifest = validate(folder)
    if current.get("active") == folder.name:
        return
    if (read(CURRENT) if CURRENT.exists() else {}) != current:
        raise RuntimeError("Active release changed during build. Recheck before switching.")
    state = dict(active=folder.name, previous=current.get("active"),
                 year=manifest["academic_year"], semester=manifest["semester"])
    temp = STORE / (folder.name + ".pending")
    write_json(temp, state)
    temp.replace(CURRENT)
    print("Activated locally. Restart the API and reload the browser.", state)


def history_for(catalog, current):
    """Only carry public names and codes forward, never user data or old embeddings."""
    history = {}
    if current:
        source = STORE/current["active"]/"vector"
        if (source/"history.json").is_file():
            history = read(source/"history.json")
        for row in read(source/"catalog.json"):
            history[row["course_id"]] = dict(name=row["name_zh"], code=row["ava_no"],
                term=f"{row['academic_year']}-{row['semester']}")
    else:
        legacy = ROOT/"new-vector-data/1151-embeddinggemma-768"
        if (legacy/"catalog.json").exists():
            for row in read(legacy/"catalog.json")["courses"]:
                history[row["course_id"]] = dict(name=row["title"], term="115-1")
            try:
                canonical = _canonical_source_for_artifact(legacy)
            except FileNotFoundError:
                canonical = None
            if canonical and canonical.is_file():
                for record in iter_jsonl(canonical):
                    course = record["course"]
                    if course["course_id"] in history:
                        history[course["course_id"]]["code"] = course["ava_no"]
    lookup = {}
    for course in catalog:
        history.pop(course["course_id"], None)
        key = (course["ava_no"], course["name_zh"].strip())
        lookup.setdefault(key, []).append(course["course_id"])
    for row in history.values():
        row["matches"] = lookup.get((row.get("code"), row["name"].strip()), []) if row.get("code") else []
    return history


def build_release(paths, folder, canonical, device, current):
    vector = folder / "vector"
    lock = folder / "bundle-lock.json"
    sis = sis_dir(paths)
    encoder = CachedEncoder(STORE / "documents.sqlite3", device)
    try:
        build_embedding_bundle.main([
            "--canonical", str(canonical), "--output", str(vector),
            "--lock-output", str(lock), "--bundle-id", folder.name,
            "--year", str(paths.hy), "--semester", str(paths.ht), "--batch-size", "128",
            "--course-search-basic", str(sis/"basic.jsonl"),
            "--course-search-metadata", str(sis/"metadata.json"),
        ], encoder=encoder)
        build(vector, encoder=encoder)
        print(f"Document vectors: {encoder.computed} new, {encoder.reused} reused")
    finally:
        encoder.close()
    manifest_path = vector / "artifact-manifest.json"
    manifest, ledger = read(manifest_path), read(lock)
    extra = [FILENAME, paths.department_catalog_json.name, "history.json"]
    write_json(vector/"history.json", history_for(read(vector/"catalog.json"), current))
    manifest["history_available"] = True
    shutil.copyfile(paths.department_catalog_json, vector / extra[1])
    for name in extra:
        entry = dict(bytes=(vector/name).stat().st_size, sha256=sha256(vector/name))
        manifest["files"][name] = ledger["artifact"]["files"][name] = entry
    write_json(manifest_path, manifest)
    ledger["artifact"]["manifest_sha256"] = sha256(manifest_path)
    write_json(lock, ledger)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--year", type=int, help="New academic year. Also supply --semester.")
    action.add_argument("--refresh", action="store_true", help="Refresh the active semester")
    action.add_argument("--activate", metavar="RELEASE", help="Switch to an existing verified release")
    action.add_argument("--rollback", action="store_true", help="Restore previous managed release")
    parser.add_argument("--semester", type=int, choices=[1, 2])
    parser.add_argument("--from-local", action="store_true", help="Read data/raw instead of downloading again")
    parser.add_argument("--snapshot", type=Path, help="Reuse an existing download directory containing data/raw")
    parser.add_argument("--preview", action="store_true", help="Verify without activating")
    parser.add_argument("--device", choices=["cpu","cuda"], default=None)
    parser.add_argument("--rebuild", action="store_true", help="Rebuild even when the inputs match")
    args = parser.parse_args()
    current = read(CURRENT) if CURRENT.exists() else {}
    if args.activate or args.rollback:
        if args.preview or args.from_local or args.snapshot or args.semester or args.rebuild:
            parser.error("Activation cannot be combined with build options")
        name = args.activate or current.get("previous")
        if not name or Path(name).name != name or name in (".",".."):
            parser.error("No such release. Check data/artifacts/current.json")
        activate(STORE/name, current)
        return
    if args.snapshot and args.from_local:
        parser.error("Use either --snapshot or --from-local")
    if (args.year is None) != (args.semester is None):
        parser.error("--year and --semester must be supplied together")
    year = args.year or current.get("year")
    semester = args.semester or current.get("semester")
    if not year or not semester or not 100 <= year <= 999:
        parser.error("For first setup supply --year 115 --semester 2")
    tag = f"{year}{semester}"
    name = f"{tag}-{datetime.now():%Y%m%d-%H%M%S}-{uuid4().hex[:6]}"
    folder = STORE / name
    folder.mkdir(parents=True)
    print("Preparing", folder, flush=True)
    paths = DatasetPaths(args.snapshot or (ROOT if args.from_local else folder), year, semester)
    if not args.from_local and not args.snapshot:
        asyncio.run(download(paths))
    canonical = folder / "canonical" / f"course_outlines_{tag}.jsonl"
    before = {}
    previous = {}
    if (current.get("year"), current.get("semester")) == (year, semester):
        previous = read(STORE/current["active"]/"snapshot.json")
        before = previous["hashes"]
    with tempfile.TemporaryDirectory(dir=folder) as work:
        staged = Path(work) / canonical.name
        hashes, outlines = prepare(paths, staged)
        diff = changes(before, hashes)
        write_json(folder/"changes.json", diff)
        print(f"{len(hashes)} courses, {outlines} outlines", {k:len(v) for k,v in diff.items()}, flush=True)
        if not any(diff.values()) and not args.rebuild:
            print("No changes. Active files unchanged.")
            return
        canonical.parent.mkdir()
        staged.replace(canonical)
    write_json(folder/"snapshot.json", dict(hashes=hashes, outlines=outlines))
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    build_release(paths, folder, canonical, args.device, current)
    large_drop = len(hashes) < len(before)*0.9 or outlines < previous.get("outlines",0)*0.9
    if args.preview or large_drop:
        validate(folder)
        if large_drop:
            print("Course or outline count fell by more than 10%. Review changes.json before switching.")
        print("Not activated. To activate use --activate", name)
    else:
        activate(folder, current)


if __name__ == "__main__":
    main()
