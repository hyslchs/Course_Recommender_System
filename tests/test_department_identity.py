"""Ambiguous course labels in the 115-2 day-division catalog."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from fju_outline import artifacts
from fju_outline.departments import enrich_organization_department, match_official_department
from fju_outline.web import ArtifactStore, create_app
from test_artifacts import FakeEncoder, _record


DEPARTMENTS = [
    {"division_code": "D", "code": code, "label": f"{code}-{name}", "name_zh": name, "department_type": kind}
    for code, name, kind in (
        ("0E", "企業管理學系", "department"),
        ("K14", "國際企業管理學程", "program"),
        ("K36", "企業財稅管理學分學程", "credit_program"),
        ("20", "英國語文學系", "department"),
        ("V1", "全校進階英文", ""),
    )
]


def _ambiguous_record(number="D0E1302629", label="企管三甲"):
    record = _record("747702", "管理會計")
    record["course"].update(ava_no=number, joint_ava_no=number)
    org = record["organization"]
    org.update(division_code="D", department_name_zh=label)
    org["department_match"] = match_official_department(org, DEPARTMENTS)
    assert org["department_match"]["status"] == "ambiguous"
    return record


@pytest.mark.parametrize(("number", "label", "code"), [
    ("D0E1302629", "企管三甲", "0E"),
    ("D0E0324865", "企管三", "0E"),
    ("D200101820A", "英文一", "20"),
    ("D200035710", "英文系", "20"),
])
def test_new_normalization_and_preexisting_records_agree(number, label, code):
    record = _ambiguous_record(number, label)
    old = artifacts.build_catalog_course(record)
    assert old["department_identity"] == f"D:{code}:department"
    assert old["department_match"]["method"] == "course_number_and_audience"
    org = record["organization"]
    assert org["department_match"]["status"] == "ambiguous"
    enrich_organization_department(org, DEPARTMENTS, course=record["course"])
    assert artifacts.build_catalog_course(record) == old


@pytest.mark.parametrize("conflict", [
    {"ava_no": "D200301111", "raw_department": "科創學程三"},
    {"ava_no": "D0E1302629", "raw_department": "金融國企三甲"},
    {"ava_no": "D0E1302629", "audience_department": "會計"},
    {"ava_no": "D0E1302629", "joint_ava_no": "D710301111"},
    {"ava_no": "D0E2302629"},
    {"ava_no": "D0E1202629"},
    {"ava_no": "D0E1302629", "class_group": "丙班"},
    {"ava_no": "D0E1302629", "grade": 4},
    {"ava_no": "D0E1302629", "division_code": "G"},
    {"ava_no": "D0E1302629", "division": "進修部"},
    {"ava_no": "D0E1302629", "department_code": "K14"},
    {"ava_no": "D0E"},
    {"ava_no": None},
])
def test_legacy_catalog_keeps_conflicts_unresolved(conflict):
    record = _ambiguous_record()
    old = {
        "department_match": record["organization"]["department_match"],
        "raw_department": "企管三甲", "division_code": "D", **conflict,
    }
    normalized = artifacts.normalize_catalog_course_schema(old)
    assert normalized["department_match"]["status"] == "ambiguous"
    assert not normalized.get("department_identity")


def test_joint_number_veto_survives_catalog_normalization():
    record = _ambiguous_record()
    record["course"]["joint_ava_no"] = "D710301111"
    catalog = artifacts.build_catalog_course(record)
    assert artifacts.normalize_catalog_course_schema(catalog)["department_match"]["status"] == "ambiguous"


def test_old_artifact_serves_consistent_course_and_summary_without_rewriting_files(tmp_path, monkeypatch):
    # Generate a valid legacy bundle that predates the new disambiguation rule.
    with monkeypatch.context() as patch:
        patch.setattr(artifacts, "resolve_department_by_course_number", lambda *a, **kw: None)
        manifest = artifacts.build_artifacts(
            [_ambiguous_record()], tmp_path, encoder=FakeEncoder(), year=115, semester=2,
        )
    store = ArtifactStore(tmp_path)
    app = create_app(store=store, load_runtime=False)
    with TestClient(app) as client:
        course = client.get("/api/v1/catalog/data").json()[0]
        assert course["department_identity"] == "D:0E:department"
        for suffix in ("", "?include_search_index=false"):
            response = client.get("/api/v1/catalog/summary" + suffix)
            item = artifacts.deserialize_catalog_summary(response.json())["courses"][0]
            assert item["department_identity"] == course["department_identity"]
            assert item["department_display"] == "0E-企業管理學系"
            assert item["department_match"] == course["department_match"]
    assert artifacts.validate_artifacts(tmp_path)["files"] == manifest["files"]
