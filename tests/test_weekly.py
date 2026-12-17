import numpy as np
import orjson
import pytest
from fastapi.testclient import TestClient

from fju_outline import weekly
from fju_outline.artifacts import build_artifacts
from fju_outline.web import ArtifactStore, create_app
from test_artifacts import FakeEncoder, _record
from test_web import FakeQueryEncoder


def test_weekly_texts_keep_structured_weeks():
    assert weekly.weekly_texts([
        {"topic": "土壤\n肥料", "unit": "植物"},
        {"topic": "土壤 肥料", "unit": "植物"},
        {"topic": "測量", "unit": "測量"},
        {"topic": "", "unit": None},
    ]) == ["土壤 肥料 植物", "測量"]


def test_maximum_uses_only_course_rows_and_keeps_missing_and_negative():
    index = weekly.WeeklyIndex(
        {"index_sha256": "i", "embeddings_sha256": "v"},
        np.array([[-1, 0], [0, 1], [1, 0]], dtype=np.float32),
        np.array([0, 1, 0, 2, 0]),
        np.array([0, 0, 2, 3, 3, 5, 5]),
    )
    assert index.scores(np.array([1, 0]))["scores"] == [None, 0, -1, None, 1, None]


def test_offline_build_and_endpoint(tmp_path, monkeypatch):
    directory = tmp_path / "artifacts"
    records = [_record("1", "景觀植物學"), _record("2", "統計"), _record("3", "資料分析")]
    records[0]["outline"]["weekly_progress"] = [
        {"week": 1, "topic": "土壤", "unit": "植物"},
        {"week": 2, "topic": "期中考", "unit": ""},
        {"week": 3, "topic": "施肥", "unit": "營養"},
        {"week": 5, "topic": "施肥", "unit": "營養"},
    ]
    records[1]["outline"]["weekly_progress"] = []
    source = tmp_path / "courses.jsonl"
    source.write_bytes(b"\n".join(map(orjson.dumps, records)))
    monkeypatch.setenv("FJU_RECOMMENDER_CANONICAL_JSONL", str(source))
    build_artifacts(records, directory, encoder=FakeEncoder(), year=115, semester=1)

    class Encoder:
        def encode_documents(self, texts, titles):
            assert titles == ["景觀植物學"] * 3 + ["資料分析"]
            assert texts == ["土壤 植物", "期中考", "施肥 營養", "資料分析 第一單元"]
            return np.array([[0,1,0],[1,0,0],[0.8,0.6,0],[-1,0,0]], dtype=np.float32)

    monkeypatch.setattr(weekly, "encoder_from_manifest", lambda manifest: Encoder())
    assert ArtifactStore(directory).weekly is None
    weekly.build(directory)
    store = ArtifactStore(directory)
    assert store.weekly is not None
    app = create_app(store=store, query_encoder=FakeQueryEncoder(), load_runtime=False)
    with TestClient(app) as client:
        assert client.get("/health/ready").json()["weekly_scores_enabled"]
        resp = client.post("/api/v1/query-embedding", json={"text": "施肥"}).json()
        assert resp["weekly"]["scores"] == [1, None, -1]
        # The exam still sets the original maximum, but the card cites a lesson.
        assert resp["weekly"]["passage_slots"] == [2, -1, -1]
        url = "/api/v1/courses/weekly-passages"
        version = resp["weekly"]["passage_version"]
        body = {"version": version, "slots": [2, 0]}
        assert client.post(url, json=body).json()["items"] == [
            {"course_id": "1", "weeks": [3, 5], "text": "施肥 營養"},
            {"course_id": "1", "weeks": [1], "text": "土壤 植物"},
        ]
        assert client.post(url, json={**body, "version": "0"*64}).status_code == 409
        for slots in ([-1], [4], [], [False], [1]*101):
            assert client.post(url, json={**body, "slots": slots}).status_code == 422
        assert resp["vector"] == [1, 0, 0]
    assert weekly.WeeklyIndex.load(directory, store.manifest, store.catalog[::-1]) is None
    records[0]["outline"]["weekly_progress"] = []
    source.write_bytes(b"\n".join(map(orjson.dumps, records)))
    with pytest.raises(ValueError, match="source mismatch"):
        weekly.build(directory)
    fallback = ArtifactStore(directory).weekly
    assert fallback is not None
    assert "passage_slots" not in fallback.scores(np.array([1,0,0]))
    (directory / weekly.FILENAME).write_bytes(b"broken")
    assert ArtifactStore(directory).weekly is None
