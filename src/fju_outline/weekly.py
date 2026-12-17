"""Keep weekly vectors server-side and expose matching syllabus rows by reference."""
from __future__ import annotations

import argparse
import hashlib
import logging
import re
from dataclasses import dataclass
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import BadZipFile

import numpy as np
import orjson

from .artifacts import (
    _canonical_source_for_artifact, _document_sections, _manifest_file_entries,
    encoder_from_manifest, load_catalog_for_artifact, normalize_embedding_index,
    validate_artifacts,
)
from .io import iter_jsonl

FILENAME = "weekly-embeddings-v1.npz"
logger = logging.getLogger(__name__)

# Exclude standalone calendar entries, never a lesson that happens to mention an exam.
_ADMIN = re.compile(
    r"(?:期[中末](?:考試?|評量|測驗|報告)(?:週|周)?|(?:彈性|多元|線上)*自主學習[週周]?|"
    r"(?:國定)?(?:放假|假日|停課)|課程(?:介紹|說明)|(?:midterm|final)(?: exam(?:ination)?)?|"
    r"(?:flexible |autonomous |self[- ](?:directed )?)(?:study|learning)(?: week)?)",
    re.IGNORECASE,
)


def _identity(manifest: dict, catalog: list[dict]) -> dict:
    files = _manifest_file_entries(manifest)
    # A course ID alone doesn't identify a syllabus or the matrix row order.
    content = [(str(c["course_id"]), c["name_zh"], c["sections"]["weekly_progress"]) for c in catalog]
    return {
        "version": 1, "revision": manifest["model_revision"], "dimension": manifest["dimension"],
        "prompt": manifest.get("document_prompt_template"),
        "catalog": hashlib.sha256(orjson.dumps(content)).hexdigest(),
        "index_sha256": files["embedding-index.json"]["sha256"],
        "embeddings_sha256": files["course-embeddings.f32"]["sha256"],
    }


@dataclass(frozen=True)
class WeeklyIndex:
    identity: dict
    vectors: np.ndarray
    refs: np.ndarray
    offsets: np.ndarray
    passages: tuple[dict, ...] = ()
    passage_version: str = ""
    displayable: np.ndarray | None = None

    def validate(self, manifest: dict, catalog: list[dict]) -> None:
        if self.identity != _identity(manifest, catalog):
            raise ValueError("Weekly bundle doesn't match the active course catalog")
        if (self.vectors.ndim != 2 or self.vectors.shape[1] != manifest["dimension"]
                or self.vectors.dtype != np.float32 or not np.isfinite(self.vectors).all()
                or not np.allclose(np.linalg.norm(self.vectors,axis=1),1,atol=1e-4)):
            raise ValueError("Invalid weekly vectors")
        if (self.offsets.shape != (len(catalog)+1,) or self.offsets.dtype.kind != "i"
                or self.offsets[0] != 0 or self.offsets[-1] != len(self.refs)
                or np.any(np.diff(self.offsets)<0) or self.refs.ndim != 1
                or self.refs.dtype.kind != "i" or np.any(self.refs<0)
                or np.any(self.refs>=len(self.vectors))):
            raise ValueError("Invalid weekly row mapping")

    def scores(self, query: np.ndarray) -> dict:
        # Skip empty courses before reducing, including an empty final row.
        valid = np.diff(self.offsets)>0
        result = np.full(len(valid), np.nan, dtype=np.float32)
        matches = {}
        if valid.any():
            values = self.vectors @ np.asarray(query, dtype=np.float32)
            ordered = values[self.refs]
            starts = self.offsets[:-1][valid]
            result[valid] = np.maximum.reduceat(ordered, starts)
            if self.displayable is not None:
                # The display mask never changes ranking. Resolve ties by syllabus order.
                eligible = np.where(self.displayable, ordered, -np.inf)
                peaks = np.maximum.reduceat(eligible, starts)
                winners = np.flatnonzero(eligible == np.repeat(peaks, np.diff(self.offsets)[valid]))
                first = winners[np.searchsorted(winners, starts)]
                slots = np.full(len(valid), -1, dtype=int)
                slots[valid] = np.where(peaks > 0, first, -1)
                matches = {"passage_version": self.passage_version, "passage_slots": slots.tolist()}
        return {
            **matches,
            "index_sha256": self.identity["index_sha256"],
            "embeddings_sha256": self.identity["embeddings_sha256"],
            "scores": [float(x) if ok else None for x,ok in zip(result,valid)],
        }

    def save(self, directory: Path) -> None:
        with NamedTemporaryFile(dir=directory, delete=False, suffix=".npz") as f:
            tmp = Path(f.name)
        try:
            np.savez(tmp, identity=orjson.dumps(self.identity), vectors=self.vectors,
                     refs=self.refs, offsets=self.offsets)
            tmp.chmod(0o644)
            tmp.replace(directory/FILENAME)
        finally:
            tmp.unlink(missing_ok=True)

    @classmethod
    def load(cls, directory: Path, manifest: dict, catalog: list[dict]) -> WeeklyIndex | None:
        path = directory/FILENAME
        if not path.is_file():
            logger.warning("Weekly index missing, using whole-course ranking")
            return None
        try:
            with np.load(path, allow_pickle=False) as data:
                index = cls(orjson.loads(data["identity"].item()),data["vectors"],data["refs"],data["offsets"])
            index.validate(manifest, catalog)
        except (ValueError, KeyError, OSError, BadZipFile, EOFError, TypeError, IndexError) as exc:
            logger.warning("Weekly index rejected (%s), using whole-course ranking",type(exc).__name__)
            return None
        try:
            _, refs, offsets, passages = _weekly_layout(directory, catalog)
            if not np.array_equal(refs, index.refs) or not np.array_equal(offsets, index.offsets):
                raise ValueError("Weekly passage order does not match vectors")
            version = hashlib.sha256(orjson.dumps(passages)).hexdigest()
            displayable = np.array([
                bool(p["weeks"]) and not _ADMIN.fullmatch(p["text"].strip(" *。.,，！!"))
                for p in passages
            ], dtype=bool)
            return cls(index.identity, index.vectors, index.refs, index.offsets,
                       tuple(passages), version, displayable)
        except (OSError, ValueError, KeyError, TypeError, IndexError) as exc:
            logger.warning("Weekly excerpts unavailable (%s), keeping weekly scores", type(exc).__name__)
            return index


def _group_weeks(rows: list[dict]) -> dict[str, list[int]]:
    texts: dict[str, list[int]] = {}
    for row in rows:
        fields = (" ".join((row.get(k) or "").split()) for k in ("topic","unit"))
        text = " ".join(dict.fromkeys(filter(None,fields)))
        if text:
            weeks = texts.setdefault(text, [])
            week = row.get("week")
            if type(week) is int and week > 0 and week not in weeks:
                weeks.append(week)
    return texts


def weekly_texts(rows: list[dict]) -> list[str]:
    return list(_group_weeks(rows))


def _from_experiment(folder: Path, manifest: dict, docs: list[tuple[str,str]]) -> np.ndarray:
    """Reuse frozen vectors only for identical prompts from the pinned model."""
    texts = orjson.loads((folder/"chunks.json").read_bytes())["texts"]
    key = hashlib.sha256(orjson.dumps([texts,manifest["model_revision"]])).hexdigest()
    if key != orjson.loads((folder/"state.json").read_bytes())["key"]:
        raise ValueError("Experiment model or text mismatch")
    vectors = np.load(folder/"vectors.npy", mmap_mode="r")
    if vectors.shape != (len(texts),manifest["dimension"]):
        raise ValueError("Experiment shape mismatch")
    lookup = {text:i for i,text in enumerate(texts)}
    template = manifest["document_prompt_template"]
    return vectors[[lookup[template.format(title=title,text=text)] for title,text in docs]]


def _weekly_layout(directory: Path, catalog: list[dict]):
    # Read structured weeks: a newline inside a topic is not a week boundary.
    records = {}
    for d in iter_jsonl(_canonical_source_for_artifact(directory)):
        records[str(d["course"]["course_id"])] = (
            d["course"]["name_zh"], _document_sections(d)["weekly_progress"],
            _group_weeks(d["outline"]["weekly_progress"]),
        )
    unique: dict[tuple[str,str],int] = {}
    refs = []
    offsets = [0]
    passages = []
    for c in catalog:
        cid = str(c["course_id"])
        title,progress,texts = records[cid]
        if title != c["name_zh"] or progress != c["sections"]["weekly_progress"]:
            raise ValueError(f"Weekly source mismatch for {cid}")
        for text, weeks in texts.items():
            refs.append(unique.setdefault((title,text),len(unique)))
            passages.append({"course_id": cid, "weeks": sorted(weeks), "text": text})
        offsets.append(len(refs))
    return list(unique), np.array(refs), np.array(offsets), passages


def build(directory: Path, cache: Path | None = None, *, encoder=None) -> WeeklyIndex:
    manifest = validate_artifacts(directory)
    raw = orjson.loads((directory/"embedding-index.json").read_bytes())
    catalog = load_catalog_for_artifact(directory,manifest,raw)
    ids = normalize_embedding_index(raw,manifest)["course_ids"]
    if [str(c["course_id"]) for c in catalog] != ids:
        raise ValueError("Catalog and embeddings have different course order")
    docs, refs, offsets, _ = _weekly_layout(directory, catalog)
    if not docs:
        raise ValueError("No weekly content")
    if cache is not None:
        vectors = _from_experiment(cache,manifest,docs)
    else:
        encoder = encoder or encoder_from_manifest(manifest)
        if not hasattr(encoder, "encode_documents"):
            raise ValueError("Weekly ranking requires an encoder with document title support")
        vectors = np.empty((len(docs),manifest["dimension"]),dtype=np.float32)
        for pos in range(0,len(docs),256):
            titles,parts = zip(*docs[pos:pos+256])
            vectors[pos:pos+len(parts)] = encoder.encode_documents(list(parts),titles=list(titles))
    index = WeeklyIndex(_identity(manifest,catalog),vectors,refs,offsets)
    index.validate(manifest,catalog)
    index.save(directory)
    return index


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("artifact_dir", type=Path)
    parser.add_argument("--experiment-cache", type=Path)
    args = parser.parse_args()
    index = build(args.artifact_dir,args.experiment_cache)
    print(f"{len(index.offsets)-1} courses, {len(index.refs)} weeks, {len(index.vectors)} unique vectors")
