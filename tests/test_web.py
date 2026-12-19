from __future__ import annotations

import builtins
import hashlib
import json
import sqlite3
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.requests import Request

from fju_outline.ai_usage import UsageLedger
from fju_outline.artifacts import build_artifacts, deserialize_catalog_summary
from fju_outline.course_search import build_course_search_counts_payload
import fju_outline.web as web_module
from fju_outline.web import ArtifactStore, QueryEncoder, RateLimiter, create_app, get_rate_limit_client_key

from test_artifacts import FakeEncoder, _record


class FakeQueryEncoder:
    model_name = "fake/test-model"
    model_revision = "test-revision"

    def encode(self, text: str) -> np.ndarray:
        return np.array([1.0, 0.0, 0.0], dtype=np.float32)

    def encode_many(self, texts: list[str]) -> np.ndarray:
        return np.stack([self.encode(text) for text in texts])


def _client(tmp_path: Path) -> TestClient:
    output = tmp_path / "artifacts"
    build_artifacts([_record("1", "資料科學")], output, encoder=FakeEncoder(), year=115, semester=1)
    app = create_app(store=ArtifactStore(output), query_encoder=FakeQueryEncoder(), load_runtime=False)
    return TestClient(app)


def _request(peer: str, headers: dict[str, str] | None = None) -> Request:
    return Request({
        "type": "http",
        "method": "GET",
        "path": "/",
        "query_string": b"",
        "headers": [(key.lower().encode(), value.encode()) for key, value in (headers or {}).items()],
        "client": (peer, 12345),
        "server": ("testserver", 80),
        "scheme": "http",
    })


def test_rate_limit_key_uses_trusted_cloudflare_client_ip(monkeypatch):
    monkeypatch.setenv("FJU_ENV", "production")
    monkeypatch.setenv("FJU_TRUSTED_PROXY_IPS", "172.24.0.1/32")
    first = get_rate_limit_client_key(_request("172.24.0.1", {"CF-Connecting-IP": "203.0.113.10"}))
    second = get_rate_limit_client_key(_request("172.24.0.1", {"CF-Connecting-IP": "203.0.113.11"}))
    assert first != second
    assert first == get_rate_limit_client_key(_request("172.24.0.1", {"CF-Connecting-IP": "203.0.113.10"}))
    limiter = RateLimiter(requests=1)
    assert limiter.allow(first)
    assert limiter.allow(second)
    assert not limiter.allow(first)


@pytest.mark.parametrize("method", ["GET", "POST"])
def test_public_http_redirect_preserves_path_and_query(monkeypatch, method):
    monkeypatch.setenv("FJU_TRUSTED_PROXY_IPS", "172.24.0.1/32")
    target = "/courses/a%2Fb/%E8%AA%B2?q=a+b&q=a%20b&n=&v=%23%3F"
    headers = {
        "Host": "CRS.Sixhuang.com:80",
        "X-Forwarded-Proto": "http",
        "X-Forwarded-Host": "unrelated.example",
    }
    with TestClient(create_app(load_runtime=False), client=("172.24.0.1", 1234)) as client:
        response = client.request(method, target, headers=headers, follow_redirects=False)
    assert response.status_code == 308
    assert response.headers["location"] == "https://crs.sixhuang.com" + target
    assert response.headers["cache-control"] == "no-store"
    assert "strict-transport-security" not in response.headers


@pytest.mark.parametrize("peer,protocols", [
    ("172.24.0.1", []),
    ("172.24.0.1", ["https", "http"]),
    ("172.24.0.1", ["https,http"]),
    ("198.51.100.9", ["https"]),
])
def test_public_https_requires_unambiguous_protocol_from_trusted_peer(monkeypatch, peer, protocols):
    monkeypatch.setenv("FJU_TRUSTED_PROXY_IPS", "172.24.0.1/32")
    headers = [("Host", "crs.sixhuang.com")] + [("X-Forwarded-Proto", value) for value in protocols]
    with TestClient(create_app(load_runtime=False), client=(peer, 1234)) as client:
        response = client.get("/health/live", headers=headers, follow_redirects=False)
    assert response.status_code == 308
    assert response.headers["location"] == "https://crs.sixhuang.com/health/live"


def test_hsts_only_applies_to_public_https_without_changing_local_http(monkeypatch):
    monkeypatch.setenv("FJU_TRUSTED_PROXY_IPS", "172.24.0.1/32")
    headers = {"Host": "crs.sixhuang.com:443", "X-Forwarded-Proto": "https"}
    with TestClient(create_app(load_runtime=False), client=("172.24.0.1", 1234)) as client:
        response = client.get("/health/live", headers=headers, follow_redirects=False)
        assert response.status_code == 200
        assert response.headers["strict-transport-security"] == "max-age=3600"
        for host in ("127.0.0.1:8080", "localhost:8080", "crs.sixhuang.com.example", "other.sixhuang.com"):
            local = client.get("/health/live", headers={"Host": host}, follow_redirects=False)
            assert local.status_code == 200
            assert "strict-transport-security" not in local.headers


def test_development_missing_trusted_proxy_uses_local_peers(monkeypatch):
    monkeypatch.setenv("FJU_ENV", "development")
    monkeypatch.delenv("FJU_TRUSTED_PROXY_IPS", raising=False)
    assert get_rate_limit_client_key(
        _request("127.0.0.1", {"CF-Connecting-IP": "203.0.113.10"})
    ) == "cf:203.0.113.10"


def test_production_missing_trusted_proxy_fails_closed(monkeypatch):
    monkeypatch.setenv("FJU_ENV", "production")
    monkeypatch.delenv("FJU_TRUSTED_PROXY_IPS", raising=False)
    assert get_rate_limit_client_key(
        _request("172.23.0.1", {"CF-Connecting-IP": "203.0.113.10"})
    ) == "peer:172.23.0.1"


def test_production_proxy_allowlist_rejects_broad_default_and_invalid_entries(monkeypatch):
    monkeypatch.setenv("FJU_ENV", "production")
    monkeypatch.delenv("FJU_TRUSTED_PROXY_IPS", raising=False)
    assert get_rate_limit_client_key(
        _request("172.16.12.4", {"CF-Connecting-IP": "203.0.113.10"})
    ) == "peer:172.16.12.4"

    monkeypatch.setenv("FJU_TRUSTED_PROXY_IPS", "172.24.0.1/32,not-an-ip")
    assert get_rate_limit_client_key(
        _request("172.24.0.1", {"CF-Connecting-IP": "203.0.113.10"})
    ) == "peer:172.24.0.1"


def test_rate_limit_key_rejects_spoofed_or_missing_proxy_headers(monkeypatch):
    monkeypatch.setenv("FJU_ENV", "production")
    monkeypatch.setenv("FJU_TRUSTED_PROXY_IPS", "172.24.0.1/32")
    spoofed = get_rate_limit_client_key(
        _request("198.51.100.9", {"CF-Connecting-IP": "203.0.113.99", "X-Forwarded-For": "203.0.113.99"})
    )
    unchanged = get_rate_limit_client_key(_request("198.51.100.9", {"CF-Connecting-IP": "198.0.2.1"}))
    fallback = get_rate_limit_client_key(_request("198.51.100.9"))
    assert spoofed == unchanged == fallback == "peer:198.51.100.9"


def test_public_assets_match_legacy_data_and_reject_wrong_versions(tmp_path):
    with _client(tmp_path) as client:
        manifest = client.get("/api/v1/catalog/manifest")
        assert manifest.headers["cache-control"] == "no-store"
        assets = manifest.json()["public_assets"]
        assert set(assets) == {"catalog.json.gz", "summary.json.gz", "index.json.gz", "vectors.bin"}
        for name, digest in assets.items():
            path = f"/api/v1/public-assets/{digest}/{name}"
            result = client.get(path, headers={"Accept-Encoding": "gzip"})
            assert result.status_code == 200
            assert result.headers["content-encoding"] == "gzip"
            assert result.headers["cache-control"] == "public, max-age=31536000, immutable"
            assert hashlib.sha256(result.content).hexdigest() == digest
            identity = client.get(path, headers={"Accept-Encoding": "identity"})
            assert identity.content == result.content
            assert "content-encoding" not in identity.headers
            if name == "summary.json.gz":
                legacy = client.get("/api/v1/catalog/summary?include_search_index=false")
                assert result.json() == deserialize_catalog_summary(legacy.json())
            elif name == "catalog.json.gz":
                assert result.json() == client.get("/api/v1/catalog/data").json()
            elif name == "index.json.gz":
                assert result.json() == client.get("/api/v1/embeddings/index").json()
            else:
                assert result.content == client.get("/api/v1/embeddings/data").content
            stale = client.get(f"/api/v1/public-assets/{'0' * 64}/{name}")
            assert stale.status_code == 404
            assert stale.headers["cache-control"] == "no-store"
        assert client.get(f"/api/v1/public-assets/{digest}/other.bin").status_code == 404


def test_health_catalog_and_embedding_api(tmp_path):
    with _client(tmp_path) as client:
        assert client.get("/health/ready").status_code == 200
        assert client.get("/api/v1/catalog/manifest").json()["course_count"] == 1
        summary = client.get("/api/v1/catalog/summary")
        assert summary.status_code == 200
        assert summary.headers["cache-control"] == "public, max-age=86400"
        assert summary.json()["encoding"] == "deflate-base64-v1"
        decoded_summary = deserialize_catalog_summary(summary.json())
        assert decoded_summary["courses"][0]["course_id"] == "1"
        assert "sections" not in decoded_summary["courses"][0]
        assert decoded_summary["search_index"]["document_count"] == 1
        compact = client.get("/api/v1/catalog/summary?include_search_index=false")
        assert deserialize_catalog_summary(compact.json()) == {
            key: value for key, value in decoded_summary.items() if key != "search_index"
        }
        departments = client.get("/api/v1/departments")
        assert departments.status_code == 200
        assert departments.json()["schema_version"].startswith("fju_department_catalog_")
        assert client.get("/api/v1/courses?q=資料").json()["total"] == 1
        assert client.get("/api/v1/class-groups?division=日間部&grade=3").json()["items"] == ["甲班"]
        response = client.post("/api/v1/query-embedding", json={"text": "我想學資料分析"})
        assert response.status_code == 200
        assert response.json()["dimension"] == 3


def test_course_search_counts_are_exposed_without_other_search_fields(tmp_path):
    output = tmp_path / "artifacts"
    build_artifacts([_record("1", "資料科學")], output, encoder=FakeEncoder(), year=115, semester=1)
    sidecar_path = output / "course-search-counts.json"
    sidecar_path.write_text(
        json.dumps(build_course_search_counts_payload(
            [{"jonCouSn": 1, "totNum": 55, "outNum": 0, "authCodeTag": "否"}],
            ["1"],
            metadata={"hy": 115, "ht": 1, "lcid": 1028, "sco_typ": 100},
        )),
        encoding="utf-8",
    )
    manifest_path = output / "artifact-manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["files"][sidecar_path.name] = {
        "sha256": hashlib.sha256(sidecar_path.read_bytes()).hexdigest(),
        "bytes": sidecar_path.stat().st_size,
    }
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    app = create_app(store=ArtifactStore(output), query_encoder=FakeQueryEncoder(), load_runtime=False)

    with TestClient(app) as client:
        item = client.get("/api/v1/courses?page=1&page_size=5").json()["items"][0]
        assert item["course_search_counts"] == {"selectable_count": 55, "external_count": 0}
        assert "totNum" not in item
        assert "outNum" not in item
        summary = deserialize_catalog_summary(client.get("/api/v1/catalog/summary").json())
        assert summary["courses"][0]["course_search_counts"] == item["course_search_counts"]


def test_missing_catalog_summary_is_serialized_once_at_store_start(tmp_path, monkeypatch):
    output = tmp_path / "artifacts"
    build_artifacts([_record("1", "資料科學")], output, encoder=FakeEncoder(), year=115, semester=1)
    summary_path = output / "catalog-summary.json"
    summary_path.unlink()
    manifest_path = output / "artifact-manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["files"].pop("catalog-summary.json", None)
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    original = web_module.serialize_catalog_summary
    calls = 0

    def counted(summary):
        nonlocal calls
        calls += 1
        return original(summary)

    monkeypatch.setattr(web_module, "serialize_catalog_summary", counted)
    store = ArtifactStore(output)
    assert calls == 1
    app = create_app(store=store, query_encoder=FakeQueryEncoder(), load_runtime=False)
    with TestClient(app) as client:
        assert client.get("/api/v1/catalog/summary").json()["encoding"] == "deflate-base64-v1"
        assert client.get("/api/v1/catalog/summary").status_code == 200
    assert calls == 1


def test_query_encoder_singleflight_and_cache_metrics(monkeypatch):
    class SlowEncoder:
        model_name = "fake/test-model"
        model_revision = "test-revision"
        dimension = 3

        def __init__(self):
            self.calls = 0
            self.lock = threading.Lock()

        def encode_query(self, text: str) -> np.ndarray:
            with self.lock:
                self.calls += 1
            time.sleep(0.03)
            return np.array([1.0, 2.0, 3.0], dtype=np.float32)

    fake = SlowEncoder()
    monkeypatch.setattr("fju_outline.web.encoder_from_manifest", lambda manifest: fake)
    encoder = QueryEncoder(manifest={
        "model_name": fake.model_name,
        "model_revision": fake.model_revision,
        "dimension": fake.dimension,
        "query_prompt_version": "test-query-v1",
    })

    with ThreadPoolExecutor(max_workers=10) as pool:
        results = list(pool.map(lambda _: encoder.encode_with_metrics("  資料　分析 "), range(10)))

    assert fake.calls == 1
    assert all(np.array_equal(vector, results[0][0]) for vector, _ in results)
    assert {metrics["cache_state"] for _, metrics in results} == {"miss"}
    assert {metrics["singleflight"] for _, metrics in results} <= {"owner", "waiter"}
    assert encoder.encode_with_metrics("資料 分析")[1]["cache_state"] == "hit"
    assert encoder.cache_stats() == {"entries": 1, "hits": 1, "misses": 1}


def test_query_encoder_failed_singleflight_can_retry(monkeypatch):
    class FlakyEncoder:
        model_name = "fake/test-model"
        model_revision = "test-revision"
        dimension = 3

        def __init__(self):
            self.calls = 0

        def encode_query(self, text: str) -> np.ndarray:
            self.calls += 1
            if self.calls == 1:
                raise RuntimeError("temporary model failure")
            return np.array([1.0, 0.0, 0.0], dtype=np.float32)

    fake = FlakyEncoder()
    monkeypatch.setattr("fju_outline.web.encoder_from_manifest", lambda manifest: fake)
    encoder = QueryEncoder(manifest={
        "model_name": fake.model_name,
        "model_revision": fake.model_revision,
        "dimension": fake.dimension,
    })
    with pytest.raises(RuntimeError, match="temporary model failure"):
        encoder.encode("資料分析")
    vector, metrics = encoder.encode_with_metrics("資料分析")
    assert vector.tolist() == [1.0, 0.0, 0.0]
    assert metrics["cache_state"] == "miss"
    assert fake.calls == 2


def test_query_embedding_exposes_timing_header_without_changing_json_shape(tmp_path):
    output = tmp_path / "artifacts"
    build_artifacts([_record("1", "資料科學")], output, encoder=FakeEncoder(), year=115, semester=1)

    class InstrumentedQueryEncoder:
        model_name = "fake/test-model"
        model_revision = "test-revision"

        def encode_with_metrics(self, text: str):
            return np.array([1.0, 0.0, 0.0], dtype=np.float32), {
                "cache_state": "hit",
                "singleflight": "none",
                "lock_wait_ms": 0.25,
                "inference_ms": 0.0,
                "total_ms": 0.5,
            }

    app = create_app(store=ArtifactStore(output), query_encoder=InstrumentedQueryEncoder(), load_runtime=False)
    with TestClient(app) as client:
        response = client.post("/api/v1/query-embedding", json={"text": "資料分析"})
    assert response.status_code == 200
    assert set(response.json()) == {"vector", "model_version", "dimension"}
    assert 'query-cache;desc="hit"' in response.headers["server-timing"]
    assert "query-inference;dur=0.000" in response.headers["server-timing"]


def test_production_hardening_headers_are_present_and_api_docs_are_hidden(tmp_path, monkeypatch):
    monkeypatch.delenv("FJU_ENV", raising=False)
    monkeypatch.delenv("FJU_ENABLE_API_DOCS", raising=False)
    with _client(tmp_path) as client:
        response = client.get("/health/live")
        assert response.status_code == 200
        assert response.headers["X-Content-Type-Options"] == "nosniff"
        assert response.headers["X-Frame-Options"] == "DENY"
        assert response.headers["Referrer-Policy"] == "strict-origin-when-cross-origin"
        assert "camera=()" in response.headers["Permissions-Policy"]
        assert "frame-ancestors 'none'" in response.headers["Content-Security-Policy"]
        for path in ("/docs", "/redoc", "/openapi.json"):
            assert client.get(path).status_code == 404


def test_development_can_keep_api_docs_enabled(tmp_path, monkeypatch):
    monkeypatch.setenv("FJU_ENV", "development")
    monkeypatch.delenv("FJU_ENABLE_API_DOCS", raising=False)
    with _client(tmp_path) as client:
        assert client.get("/docs").status_code == 200
        assert client.get("/redoc").status_code == 200
        assert client.get("/openapi.json").status_code == 200


def test_batch_and_lookup_course_api(tmp_path):
    with _client(tmp_path) as client:
        batch = client.post("/api/v1/courses/batch", json={"course_ids": ["1", "missing"]})
        assert batch.status_code == 200
        assert [item["course_id"] for item in batch.json()["items"]] == ["1"]
        assert batch.json()["missing_course_ids"] == ["missing"]

        lookup = client.post("/api/v1/courses/lookup", json={"values": ["資料科學", "不存在"]})
        assert lookup.status_code == 200
        assert [item["course_id"] for item in lookup.json()["items"]] == ["1"]
        assert lookup.json()["matched_values"] == ["資料科學"]
        assert lookup.json()["unmatched_values"] == ["不存在"]

        assert client.post("/api/v1/courses/batch", json={"course_ids": []}).status_code == 422
        assert client.post("/api/v1/courses/lookup", json={"values": []}).status_code == 422


def test_large_json_responses_are_compressed(tmp_path):
    records = [_record(str(index), f"資料科學 {index}") for index in range(20)]
    output = tmp_path / "artifacts"
    build_artifacts(records, output, encoder=FakeEncoder(), year=115, semester=1)
    app = create_app(store=ArtifactStore(output), query_encoder=FakeQueryEncoder(), load_runtime=False)
    with TestClient(app) as client:
        response = client.get("/api/v1/courses?page_size=20", headers={"Accept-Encoding": "gzip"})
        assert response.status_code == 200
        assert response.headers["content-encoding"] == "gzip"


def test_embedding_api_rejects_profile_fields_and_blank_text(tmp_path):
    with _client(tmp_path) as client:
        assert client.post("/api/v1/query-embedding", json={"text": " "}).status_code == 422
        response = client.post(
            "/api/v1/query-embedding",
            json={"text": "人工智慧", "completedCourses": ["1"]},
        )
        assert response.status_code == 422


def test_search_plan_is_disabled_without_api_key(tmp_path, monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    original_import = builtins.__import__

    def reject_openai_import(name, *args, **kwargs):
        if name == "openai":
            raise AssertionError("OpenAI provider must not be imported without an API key")
        return original_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", reject_openai_import)
    assert web_module._build_search_plan_service({}) is None
    with _client(tmp_path) as client:
        assert client.post("/api/v1/search-plan", json={"text": "資料科學"}).status_code == 503
        assert client.post("/api/v1/query-embedding", json={"text": "資料科學"}).status_code == 200


def test_missing_api_key_blocks_even_an_injected_planner(monkeypatch):
    class Provider:
        def parse(self, text):
            pytest.fail("An unconfigured planner must not send a request")

    monkeypatch.setenv("OPENAI_API_KEY", "")
    with TestClient(create_app(search_plan_service=Provider(), load_runtime=False)) as client:
        assert client.post("/api/v1/search-plan", json={"text": "Python"}).status_code == 503
        assert client.get("/api/v1/features").json()["search_plan_enabled"] is False


@pytest.mark.parametrize("flag,enabled", [("1", True), ("0", False), ("invalid", False)])
def test_search_plan_switch_preserves_vector_search(tmp_path, monkeypatch, flag, enabled):
    monkeypatch.setenv("OPENAI_API_KEY", "test-only")
    monkeypatch.setenv("FJU_SEARCH_PLAN_ENABLED", flag)

    def build(_):
        assert enabled
        return SimpleNamespace(parse=lambda text: {"semanticQuery": text})

    monkeypatch.setattr(web_module, "_build_search_plan_service", build)
    with _client(tmp_path) as client:
        features = client.get("/api/v1/features").json()
        ready = client.get("/health/ready").json()
        assert features["search_plan_enabled"] is enabled
        assert ready["query_planner_mode"] == ("llm" if enabled else "disabled")
        assert "ai_assistant_enabled" not in ready
        assert "/api/v1/ai/ask" not in client.app.openapi()["paths"]
        assert client.post("/api/v1/ai/ask", json={}).status_code in {404, 405}
        plan = client.post("/api/v1/search-plan", json={"text": "Python"})
        assert plan.status_code == (200 if enabled else 503)
        assert client.post("/api/v1/query-embedding", json={"text": "Python"}).status_code == 200


def test_search_plan_quota_survives_restart_and_does_not_block_embeddings(tmp_path, monkeypatch):
    db = tmp_path / "ai-usage.sqlite3"
    monkeypatch.setenv("OPENAI_API_KEY", "test-only")
    monkeypatch.setenv("FJU_SEARCH_PLAN_ENABLED", "1")
    monkeypatch.setenv("FJU_SEARCH_MODEL", "test-search")
    monkeypatch.setenv("FJU_AI_USAGE_DB", str(db))
    monkeypatch.setenv("FJU_AI_MONTHLY_REQUEST_LIMIT", "2")
    calls = []

    def parse(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(
            output_parsed={
                "semanticQuery": "Python",
                "filters": [{"field": "weekdays", "operator": "exclude", "values": ["5"], "source": "不要星期五"}],
                "unsupported": [],
            },
            usage=SimpleNamespace(input_tokens=20, output_tokens=5),
        )

    provider = SimpleNamespace(responses=SimpleNamespace(parse=parse))
    monkeypatch.setattr(web_module, "_build_ai_client", lambda: provider)
    # Seed the current month with usage from a previous deployment.
    ledger = UsageLedger(db, monthly_limit=2)
    ledger.reserve_call("previous-model")
    ledger.record_result(input_tokens=12, output_tokens=3, success=True)
    with _client(tmp_path / "first") as client:
        response = client.post("/api/v1/search-plan", json={"text": "Ｐｙｔｈｏｎ\u200b，不要星期五"})
        assert response.status_code == 200
        plan = response.json()
        assert plan["filters"][0]["values"] == ["5"]
        assert plan["semanticQuery"] == "Python"
        assert calls[0]["input"][1]["content"] == "Python,不要星期五"
        assert calls[0]["model"] == "test-search"
        assert client.post("/api/v1/query-embedding", json={"text": plan["semanticQuery"]}).json()["vector"] == [1, 0, 0]

    with _client(tmp_path / "second") as client:
        assert client.post("/api/v1/search-plan", json={"text": "資料科學"}).status_code == 429
        assert client.post("/api/v1/query-embedding", json={"text": "資料科學"}).status_code == 200
    assert len(calls) == 1
    with sqlite3.connect(db) as connection:
        assert connection.execute(
            "SELECT calls, completed, failed, input_tokens, output_tokens, model FROM ai_usage WHERE month = ?",
            (ledger.current_month(),),
        ).fetchone() == (2, 2, 0, 32, 8, "test-search")


def test_search_plan_request_body_limit_is_preserved(tmp_path):
    with _client(tmp_path) as client:
        response = client.post(
            "/api/v1/search-plan",
            content=b"{" + b"x" * (16 * 1024) + b"}",
            headers={"content-type": "application/json"},
        )
        assert response.status_code == 413
        assert response.headers["X-Content-Type-Options"] == "nosniff"


def test_batch_embedding_features_and_route_artifacts(tmp_path, monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setenv("FJU_COMPOUND_QUERY_ENABLED", "0")
    with _client(tmp_path) as client:
        response = client.post("/api/v1/query-embeddings", json={"texts": ["資料庫", "後端"]})
        assert response.status_code == 200
        assert len(response.json()["vectors"]) == 2
        assert client.post("/api/v1/query-embeddings", json={"texts": []}).status_code == 422
        assert client.post("/api/v1/query-embeddings", json={"texts": [" "]}).status_code == 422
        assert client.post("/api/v1/query-embeddings", json={"texts": ["x"] * 9}).status_code == 422
        assert client.post("/api/v1/query-embeddings", json={"texts": ["x" * 501]}).status_code == 422
        assert client.post("/api/v1/query-embeddings", json={"texts": ["資料庫"], "profile": {}}).status_code == 422
        assert client.get("/api/v1/features").json() == {
            "search_plan_enabled": False,
            "search_plan_version": "llm-search-plan-v1",
            "compound_query_enabled": False,
            "query_analysis_version": "deterministic-v1",
            "analytics_enabled": False,
            "analytics_instrumentation_v3": False,
        }
        assert client.get("/api/v1/query-routes/index").status_code == 200
        assert client.get("/api/v1/query-routes/data").status_code == 200
        monkeypatch.setenv("FJU_COMPOUND_QUERY_ENABLED", "1")
        assert client.get("/api/v1/features").json()["compound_query_enabled"] is True


def test_department_facets_use_official_identity(tmp_path):
    first = _record("1", "企業管理課程")
    first["organization"].update(
        {
            "division_code": "D",
            "department_name_zh": "企管",
            "official_department_code": "0E",
            "official_department_name_zh": "企業管理學系",
            "official_department_label": "0E-企業管理學系",
            "official_department_type": "department",
        }
    )
    second = _record("2", "企業管理學程課程")
    second["organization"].update(
        {
            "division_code": "D",
            "department_name_zh": "企管",
            "official_department_code": "K14",
            "official_department_name_zh": "國際企業管理學程",
            "official_department_label": "K14-國際企業管理學程",
            "official_department_type": "program",
        }
    )
    output = tmp_path / "artifacts"
    build_artifacts([first, second], output, encoder=FakeEncoder(), year=115, semester=1)
    store = ArtifactStore(output)
    options = store.facets()["departments"]
    assert {item["value"] for item in options} == {"D:0E:department", "D:K14:program"}
    assert {item["label"] for item in options} == {"0E-企業管理學系", "K14-國際企業管理學程"}
    assert store.list_courses(department="D:0E:department")["total"] == 1
    assert store.list_courses(department="企管")["total"] == 0


def test_course_tag_facets_and_filtering(tmp_path):
    first = _record("1", "全英專業課")
    first["course_tags"] = [{
        "code": "302",
        "label_zh": "全英-專業學科類",
        "display_order": 2,
    }]
    second = _record("2", "程式設計課")
    second["course_tags"] = [{
        "code": "100",
        "label_zh": "程式設計類",
        "display_order": 4,
    }]
    output = tmp_path / "artifacts"
    build_artifacts([first, second], output, encoder=FakeEncoder(), year=115, semester=1)
    store = ArtifactStore(output)

    assert store.facets()["course_tags"] == [
        {"value": "302", "label": "全英-專業學科類"},
        {"value": "100", "label": "程式設計類"},
    ]
    assert store.list_courses(course_tag=["302"])["total"] == 1

    app = create_app(store=store, query_encoder=FakeQueryEncoder(), load_runtime=False)
    with TestClient(app) as client:
        response = client.get("/api/v1/courses?course_tag=302&course_tag=100")
        assert response.status_code == 200
        assert response.json()["total"] == 2
