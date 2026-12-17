import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dbMocks = vi.hoisted(() => ({
  getRecord: vi.fn(),
  putRecord: vi.fn(),
}));
const trackMock = vi.hoisted(() => vi.fn());

vi.mock("./db", () => dbMocks);
vi.mock("@/analytics/client", () => ({
  setAnalyticsInstrumentationV3: vi.fn(),
  setAnalyticsProvenance: vi.fn(),
  track: trackMock,
}));

const manifest = {
  artifact_version: "fju_recommender_v3",
  catalog_schema_version: "fju_catalog_v2",
  model_revision: "revision-1",
  dimension: 2,
  files: {
    "catalog-summary.json": { sha256: "summary-a", bytes: 10 },
    "embedding-index.json": { sha256: "index-a", bytes: 10 },
    "course-embeddings.f32": { sha256: "vectors-a", bytes: 8 },
  },
};
const summary = {
  schema_version: "fju_catalog_summary_v1",
  course_count: 1,
  course_ids: ["C1"],
  courses: [{ course_id: "C1" }],
};
const embeddingIndex = { course_ids: ["C1"], dimension: 2 };

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
}

function vectorBuffer(): ArrayBuffer {
  return new Float32Array([1, 0]).buffer;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

async function loadApi() {
  vi.resetModules();
  return import("./api");
}

describe("recommendation asset loading", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    dbMocks.getRecord.mockResolvedValue(undefined);
    dbMocks.putRecord.mockResolvedValue(undefined);
  });

  afterEach(() => vi.unstubAllGlobals());

  it("shares prefetch with the first search and exposes the in-flight state", async () => {
    const api = await loadApi();
    const release = deferred<void>();
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.includes("/catalog/manifest")) return Promise.resolve(jsonResponse(manifest));
      if (url.includes("/catalog/summary")) return release.promise.then(() => jsonResponse(summary));
      if (url.includes("/embeddings/index")) return Promise.resolve(jsonResponse(embeddingIndex));
      if (url.includes("/embeddings/data")) return release.promise.then(() => new Response(vectorBuffer(), { status: 200 }));
      throw new Error(`unexpected endpoint: ${url}`);
    });

    const prefetched = api.preloadRecommendationAssets("prefetch");
    expect(api.getRecommendationAssetState()).toBe("in_flight");
    const searched = api.preloadRecommendationAssets("search");
    expect(searched).toBe(prefetched);

    release.resolve();
    await prefetched;

    expect(api.getRecommendationAssetState()).toBe("prefetched");
    expect(await api.preloadRecommendationAssets("search")).not.toHaveProperty("searchIndex");
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("/catalog/manifest"))).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("/catalog/summary?include_search_index=false"))).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("/embeddings/data"))).toHaveLength(1);
  });

  it("shares a versioned summary with onboarding and filters, deferring vectors until a topic", async () => {
    const api = await loadApi();
    const digest = "a".repeat(64);
    const public_assets = { "summary.json.gz": digest, "vectors.bin": digest, "index.json.gz": digest };
    const prefix = "/api/v1/public-assets/" + digest + "/";
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (url, options) => {
      if (url === "/api/v1/catalog/manifest") return jsonResponse({ ...manifest, public_assets });
      expect(options?.cache).not.toBe("no-store");
      if (url === prefix + "summary.json.gz") return jsonResponse(summary);
      if (url === prefix + "index.json.gz") return jsonResponse(embeddingIndex);
      if (url === prefix + "vectors.bin") return new Response(vectorBuffer());
      throw new Error(String(url));
    });
    const [onboarding, filters] = await Promise.all([api.getCatalogSummary(), api.preloadRecommendationAssets("filter")]);
    expect(filters.catalog).toBe(onboarding.courses);
    expect(filters.courseIds).toEqual(["C1"]);
    expect(filters.vectors.length).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const topic = await api.preloadRecommendationAssets("search");
    expect(topic.catalog).toBe(filters.catalog);
    expect([...topic.vectors]).toEqual([1, 0]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("retries a failed shared summary without starting a vector download", async () => {
    const api = await loadApi();
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse(manifest))
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(jsonResponse(summary));
    await expect(api.getCatalogSummary()).rejects.toThrow();
    expect((await api.preloadRecommendationAssets("filter")).catalog).toEqual(summary.courses);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("uses cached course metadata and vectors without a lexical index", async () => {
    const api = await loadApi();
    dbMocks.getRecord.mockImplementation(async (_store: string, id: string) => (
      id.includes("catalog_summary_vector")
        ? { id, data: summary }
        : { id, data: vectorBuffer() }
    ));
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.includes("/catalog/manifest")) return Promise.resolve(jsonResponse(manifest));
      if (url.includes("/embeddings/index")) return Promise.resolve(jsonResponse(embeddingIndex));
      throw new Error(`cached path requested an unexpected endpoint: ${url}`);
    });

    const first = api.preloadRecommendationAssets("prefetch");
    await first;
    const second = api.preloadRecommendationAssets("search");
    await second;

    expect(api.getRecommendationAssetState()).toBe("indexed_db");
    expect(await api.preloadRecommendationAssets("search")).not.toHaveProperty("searchIndex");
    expect(dbMocks.putRecord).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("/embeddings/data"))).toHaveLength(0);
  });
});

describe("API timing telemetry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => vi.unstubAllGlobals());

  it("records API latency only after the response body and JSON parse complete", async () => {
    const api = await loadApi();
    const release = deferred<void>();
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue({
      status: 200,
      ok: true,
      headers: new Headers(),
      text: () => release.promise.then(() => JSON.stringify({
        vector: [1, 0], model_version: "revision-1", dimension: 2,
      })),
    } as Response);

    const request = api.embedQueryDetailed("test");
    await Promise.resolve();
    expect(trackMock).not.toHaveBeenCalled();

    release.resolve();
    await request;
    expect(trackMock).toHaveBeenCalledWith("api_performance", expect.objectContaining({
      endpoint: "query_embedding",
      status: 200,
    }));
  });
});
