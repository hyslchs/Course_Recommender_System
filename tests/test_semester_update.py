from pathlib import Path

import numpy as np
import pytest

from fju_outline.embedding_cache import CachedEncoder
from fju_outline.semester import changes, combine, unique
from fju_outline.io import write_json
from fju_outline.web import runtime_artifacts


def test_sis_only_has_no_fabricated_outline():
    sis = dict(avaDiv="D", dptNO="01", groNO="CG", jonCouSn=12, avaNO="D01",
               couCNa="導師時間", reqSelAbr="必", avaDptCNa="中文一甲", credit=0,
               seqList=[dict(couWek="3", section="D5,D6"), dict(couWek=" ", section=" ")])
    rec = combine(sis, None, {"divisions":[dict(code="D", name_zh="日間部")], "departments":[]},
                  dict(hy=115, ht=2, captured_at="2026-12-16"))
    assert rec["course"]["semester"] == 2
    assert rec["course"]["credits"] == 0
    assert rec["course"]["required_elective_name"] == "必修"
    assert len(rec["class_meetings"]) == 1
    assert rec["source"]["system"] == "fju_sis"
    assert not rec["outline"]["weekly_progress"]


def test_update_delta_and_duplicate_guard():
    assert changes({"1":"A","2":"B","3":"C"}, {"1":"A","2":"X","4":"D"}) == {
        "added":["4"],"changed":["2"],"removed":["3"]}
    with pytest.raises(ValueError, match="duplicate"):
        unique([1, 1], lambda x:x)


def test_same_input_reuses_cache_across_builds(tmp_path):
    class Fake:
        def encode_documents(self, texts, *, titles):
            return np.eye(len(texts), 768, dtype=np.float32)
    path = tmp_path / "db"
    first = CachedEncoder(path)
    first.encoder = Fake()
    first.encode_documents(["經濟","會計","會計"], titles=["甲","乙","乙"])
    assert first.computed == 2
    first.close()
    second = CachedEncoder(path)
    second.encoder = Fake()
    second.encode_documents(["經濟","會計","行銷"], titles=["甲","丙","乙"])
    assert (second.reused, second.computed) == (1, 2)
    second.close()


def test_explicit_directory_and_managed_pointer(tmp_path, monkeypatch):
    target = tmp_path/"current.json"
    write_json(target, {"active":"1152-a"})
    monkeypatch.setenv("FJU_RECOMMENDER_ARTIFACTS_DIR", str(target))
    assert runtime_artifacts() == tmp_path/"1152-a"/"vector"
    write_json(target, {"active":"../bad"})
    with pytest.raises(ValueError):
        runtime_artifacts()
    monkeypatch.setenv("FJU_RECOMMENDER_ARTIFACTS_DIR", "other")
    assert runtime_artifacts() == Path("other")
