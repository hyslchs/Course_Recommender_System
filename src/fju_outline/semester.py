"""Build one semester from a complete pair of SIS and syllabus snapshots."""
from __future__ import annotations

import asyncio
import hashlib
import ssl
from pathlib import Path

import orjson

from .client import FjuOutlineClient
from .config import DatasetPaths
from .course_search import COURSE_SEARCH_BASE_URL, crawl_course_search
from .crawler import DETAIL_ENDPOINTS, LIST_ENDPOINT, crawl_all
from .departments import fetch_official_department_catalog
from .io import iter_jsonl, write_json, write_jsonl
from .normalize import normalize_course_record, now_iso


def read(path: Path):
    return orjson.loads(path.read_bytes())


def sis_dir(paths):
    return paths.raw_dir / f"course_search_{paths.tag}"


class SemesterClient(FjuOutlineClient):
    def __init__(self, http, gate, **kwargs):
        super().__init__(transport="httpx", **kwargs)
        self.http, self.gate = http, gate

    async def _httpx_get(self, endpoint, params):
        async with self.gate:
            response = await self.http.get(self.make_url(endpoint, params))
            if response.status_code in (429, 503):
                await asyncio.sleep(15)
            response.raise_for_status()
            body = response.json()
            if body.get("statusCode") != 200 or body.get("errorMessage"):
                raise ValueError(f"{endpoint} returned an error: {body.get('errorMessage')}")
            if endpoint == LIST_ENDPOINT:
                result = body["result"]
                if result["pageNumber"] != params["PageNumber"]:
                    raise ValueError("Unexpected outline page")
                if getattr(self, "total", result["totalItemCount"]) != result["totalItemCount"]:
                    raise ValueError("Outline count changed while fetching")
                self.total = result["totalItemCount"]
            return body, response.status_code


async def download(paths: DatasetPaths):
    import httpx
    try:
        import truststore
    except ImportError:
        # Some Windows environments ship truststore only through pip.
        try:
            from pip._vendor import truststore
        except ImportError:
            truststore = None
    context = truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT) if truststore else ssl.create_default_context()
    gate = asyncio.Semaphore(6)
    async with httpx.AsyncClient(verify=context, timeout=45, headers={"User-Agent": "FJU-Outline-Research/0.1"}) as http:
        outline = SemesterClient(http, gate)
        sis = SemesterClient(http, gate, base_url=COURSE_SEARCH_BASE_URL)
        args = dict(hy=paths.hy, ht=paths.ht, sco_typ=100, lcid=1028, concurrency=3, page_size=100)
        departments = await fetch_official_department_catalog(outline, hy=paths.hy, lcid=1028)
        if not departments["departments"]:
            raise ValueError("No departments returned")
        write_json(paths.department_catalog_json, departments)
        folder = sis_dir(paths)
        meta = dict(**args, started_at=now_iso(), course_search_base_url=COURSE_SEARCH_BASE_URL, transport="httpx")
        data = await crawl_course_search(sis, **args)
        for key, part in data.items():
            write_jsonl(folder / f"{key}.jsonl", part["rows"])
            meta[key + "_partition_counts"] = [
                {k:v for k,v in p.items() if k != "rows"} for p in part["partitions"]
            ]
        write_json(folder / "metadata.json", dict(**meta, captured_at=now_iso()))
        # Always start with a new directory. A previously seen ID can have an edited syllabus.
        result = await crawl_all(outline, paths=paths, **args)
        if result["failures"] or result["total_list_rows"] != outline.total:
            raise ValueError(f"Incomplete download: {result}")


def unique(rows, key):
    result = {}
    for row in rows:
        value = key(row)
        if not value or value in result:
            raise ValueError(f"Missing or duplicate course ID {value}")
        result[value] = row
    if not result:
        raise ValueError("Empty course list")
    return result


def combine(sis, raw, departments, meta):
    """Keep SIS-only sections in the timetable. Never create synthetic syllabus text."""
    hy, ht = meta["hy"], meta["ht"]
    if raw is None:
        division = next(d for d in departments["divisions"] if d["code"] == sis["avaDiv"])
        detail = {
            "dayNgt": sis["avaDiv"], "dayCNa": division["name_zh"],
            "dptNo": sis["dptNO"], "dptGrdCN": sis["avaDptCNa"], "groNo": sis["groNO"],
            "teaLangCNa": sis.get("teaLangCNa"), "avaNote": sis.get("avaNote"),
            "tchList": [dict(t, tchNo=t.get("tchNO")) for t in sis.get("tchList") or []
                        if t.get("tchNO") != sis.get("tchNo")],
        }
        row = dict(sis, hy=hy, ht=ht, reqSelCNa={"必":"必修","選":"選修","通":"通識","輔":"輔系"}.get(
            sis.get("reqSelAbr"), sis.get("reqSelAbr")))
        rec = normalize_course_record(dict(hy=hy, ht=ht, fetched_at=meta["captured_at"],
            list_row=row, course_details={"result":detail}), department_catalog=departments)
        rec["source"] = dict(system="fju_sis", hy=hy, ht=ht, jon_cou_sn=sis["jonCouSn"],
                             fetched_at=meta["captured_at"], source_url="https://sis.fju.edu.tw/#/couSearch/basicInfo")
    else:
        for key in DETAIL_ENDPOINTS:
            response = raw[key]
            if response.get("statusCode") != 200 or response.get("errorMessage") or response.get("result") is None:
                raise ValueError(f"Failed response {key} for {sis['jonCouSn']}")
        if (raw["course_details"]["result"].get("jonCouSn") != sis["jonCouSn"]
                or raw["list_row"]["couCNa"].strip() != sis["couCNa"].strip()):
            raise ValueError(f"Different SIS/outline course for {sis['jonCouSn']}")
        rec = normalize_course_record(raw, department_catalog=departments)
        obj = rec["outline"]["learning_objectives"]
        if not obj["objective"].strip():
            obj["objective"] = raw["info_and_book"]["result"].get("dptObj") or ""
    course = rec["course"]
    if (course["jon_cou_sn"], course["year"], course["semester"]) != (sis["jonCouSn"], hy, ht):
        raise ValueError(f"Course identity mismatch for {sis['jonCouSn']}")
    # Blank schedule placeholders do not represent meetings.
    rec["class_meetings"] = [m for m in rec["class_meetings"] if m["weekday"] and m["sections"]]
    return rec


def prepare(paths: DatasetPaths, destination: Path):
    folder = sis_dir(paths)
    meta = read(folder / "metadata.json")
    departments = read(paths.department_catalog_json)
    if (meta["hy"], meta["ht"], departments["hy"]) != (paths.hy, paths.ht, paths.hy):
        raise ValueError("Wrong semester or department reference")
    basic = unique(iter_jsonl(folder / "basic.jsonl"), lambda x:x["jonCouSn"])
    listing = unique(iter_jsonl(paths.list_jsonl), lambda x:x["jonCouSn"])
    outlines = unique(iter_jsonl(paths.raw_jsonl), lambda x:x["list_row"]["jonCouSn"])
    parts = meta["basic_partition_counts"]
    if set(outlines) != set(listing) or not set(listing) <= set(basic):
        raise ValueError("SIS, outline list and detail IDs disagree. Refresh both sources.")
    if len(basic) != sum(p["total_item_count"] for p in parts) or {p["division"] for p in parts} != set("DCGT"):
        raise ValueError("Incomplete SIS snapshot")
    hashes = {}
    def records():
        for k, sis in sorted(basic.items()):
            raw = outlines.get(k)
            if raw and (raw["list_row"] != listing[k] or (listing[k]["hy"], listing[k]["ht"]) != (paths.hy, paths.ht)):
                raise ValueError(f"Stale outline row {k}")
            if raw:
                # Joint classes may legitimately return their parent class's syllabus.
                info_id = raw["info_and_book"]["result"]["jonCouSn"]
                progress_id = raw["course_progress"]["result"]["jonCouSn"]
                if info_id != progress_id or info_id not in listing or any(
                    listing[k].get(f) != listing[info_id].get(f)
                    for f in ("avaNO", "tchNo", "credit")
                ):
                    raise ValueError(f"Unexpected syllabus reference for {k}")
            rec = combine(sis, raw, departments, meta)
            content = {key:val for key,val in rec.items() if key not in ("raw", "source")}
            content["sis"] = sis
            content["has_outline"] = bool(raw)
            hashes[str(k)] = hashlib.sha256(orjson.dumps(content, option=orjson.OPT_SORT_KEYS)).hexdigest()
            yield rec
    write_jsonl(destination, records())
    return hashes, len(outlines)


def changes(old: dict, new: dict):
    return {
        "added": sorted(new.keys() - old.keys()),
        "removed": sorted(old.keys() - new.keys()),
        "changed": sorted(k for k in old.keys() & new.keys() if old[k] != new[k]),
    }
