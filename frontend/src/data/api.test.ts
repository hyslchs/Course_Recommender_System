import { afterEach, describe, expect, it, vi } from "vitest";
import { artifactCacheKey, embedQuery, embedQueryDetailed, parseSearchPlan } from "./api";
import type { ArtifactManifest } from "@/domain/types";
import { checkedWeeklyScores } from "@/domain/weeklyScores";

const manifest: ArtifactManifest = {
  artifact_version: "fju_recommender_v3",
  catalog_schema_version: "fju_catalog_v2",
  academic_year: 115,
  semester: 1,
  generated_at: "2026-08-21T00:00:00+00:00",
  model_name: "test/model",
  model_revision: "revision-1",
  dimension: 3,
  course_count: 2,
  files: {
    "catalog.json": { sha256: "catalog-a", bytes: 10 },
    "embedding-index.json": { sha256: "index-a", bytes: 10 },
    "course-embeddings.f32": { sha256: "vectors-a", bytes: 24 },
  },
};

describe("artifact cache keys", () => {
  it("prevents mismatched or incomplete weekly score rows from reaching the ranker", () => {
    const reply = { index_sha256: "index-a", embeddings_sha256: "vectors-a", scores: [0, null] };
    expect(checkedWeeklyScores(reply, manifest, 2)).toEqual([0, null]);
    expect(checkedWeeklyScores(undefined, manifest, 2)).toBeUndefined();
    expect(() => checkedWeeklyScores(reply, manifest, 3)).toThrow();
    expect(() => checkedWeeklyScores({ ...reply, index_sha256: "other" }, manifest, 2)).toThrow();
    expect(() => checkedWeeklyScores({ ...reply, embeddings_sha256: "other" }, manifest, 2)).toThrow();
    expect(() => checkedWeeklyScores({ ...reply, scores: [NaN, 1] }, manifest, 2)).toThrow();
  });

  it("changes when the catalog file hash changes", () => {
    const changed = {
      ...manifest,
      files: { ...manifest.files, "catalog.json": { sha256: "catalog-b", bytes: 10 } },
    };
    expect(artifactCacheKey(manifest, "catalog", ["catalog.json"])).not.toBe(
      artifactCacheKey(changed, "catalog", ["catalog.json"]),
    );
  });

  it("changes when the catalog schema version changes", () => {
    const changed = { ...manifest, catalog_schema_version: "fju_catalog_v3" };
    expect(artifactCacheKey(manifest, "catalog", ["catalog.json"])).not.toBe(
      artifactCacheKey(changed, "catalog", ["catalog.json"]),
    );
  });

  it("includes both index and vector hashes for the embedding cache", () => {
    const key = artifactCacheKey(manifest, "vectors", ["embedding-index.json", "course-embeddings.f32"]);
    expect(key).toContain("embedding-index.json=index-a");
    expect(key).toContain("course-embeddings.f32=vectors-a");
  });

  it("changes the catalog cache key when course-search counts change", () => {
    const withCounts = {
      ...manifest,
      files: {
        ...manifest.files,
        "course-search-counts.json": { sha256: "counts-a", bytes: 10 },
      },
    };
    const changed = {
      ...withCounts,
      files: {
        ...withCounts.files,
        "course-search-counts.json": { sha256: "counts-b", bytes: 10 },
      },
    };
    expect(artifactCacheKey(withCounts, "catalog", ["catalog.json", "course-search-counts.json"])).not.toBe(
      artifactCacheKey(changed, "catalog", ["catalog.json", "course-search-counts.json"]),
    );
  });
});

describe("search plan API", () => {
  afterEach(() => vi.restoreAllMocks());

  it("sends only the search sentence for parsing and returns the topic for vector matching", async () => {
    const plan = {
      semanticQuery: "Python",
      filters: [{ field: "weekdays", operator: "include", values: ["5"], source: "Friday" }],
      unsupported: [],
      options: { weekdays: [{ value: "5", label: "Friday" }] },
      version: "llm-search-plan-v1",
    };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(plan));
    const text = "Python on Friday";
    await expect(parseSearchPlan(text)).resolves.toEqual(plan);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/search-plan", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ text }),
    }));
  });

  it("surfaces the server's quota message without automatically resending the search", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ detail: "Monthly limit reached" }, { status: 429 }),
    );
    await expect(parseSearchPlan("Python")).rejects.toThrow("Monthly limit reached");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("query embedding telemetry", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reads cache state from Server-Timing without changing the response contract", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify({
      vector: [1, 0, 0], model_version: "revision-1", dimension: 3,
    }), {
      status: 200,
      headers: { "Server-Timing": 'query-cache;desc="hit", query-inference;dur=0' },
    }))));
    const result = await embedQueryDetailed("資料分析");
    expect(Array.from(result.vector)).toEqual([1, 0, 0]);
    expect(result.modelVersion).toBe("revision-1");
    expect(result.dimension).toBe(3);
    expect(result.queryCacheState).toBe("hit");
    expect(result.requestMs).toBeGreaterThanOrEqual(0);
    await expect(embedQuery("資料分析")).resolves.toEqual(new Float32Array([1, 0, 0]));
  });
});
