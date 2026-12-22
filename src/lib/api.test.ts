import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { apiGet, apiPost, apiFetch, ApiError, isApiError } from "./api";
import { triggerSoc2Export } from "./api/compliance";
import type { ExtractResponse } from "./api/contract-types";
import { fetchDashboardData } from "./data";
import { SESSION_INVALID_EVENT } from "./events";
import { fetchGraph } from "./graph-data";
import { fetchLedgerEntry } from "./ledger-data";
import { fetchProjects } from "./projects";
import {
  getAuthToken,
  resetInMemoryToken,
  setAuthToken,
} from "./utils";

const mockFetch = vi.fn();
global.fetch = mockFetch;

function authHeader(init: RequestInit | undefined): string | null {
  if (!init?.headers) return null;
  return new Headers(init.headers as HeadersInit).get("Authorization");
}

function contentTypeHeader(init: RequestInit | undefined): string | null {
  if (!init?.headers) return null;
  return new Headers(init.headers as HeadersInit).get("Content-Type");
}

function sessionInvalidCalls(dispatchSpy: ReturnType<typeof vi.spyOn>): Event[] {
  return dispatchSpy.mock.calls
    .map((c: unknown[]) => c[0] as Event)
    .filter((e: Event) => e instanceof Event && e.type === SESSION_INVALID_EVENT);
}

describe("apiRequest", () => {
  beforeEach(() => {
    resetInMemoryToken();
    mockFetch.mockReset();
    vi.stubGlobal("window", {
      location: { origin: "http://127.0.0.1:52001", search: "", pathname: "/", hash: "" },
      history: { replaceState: vi.fn() },
      dispatchEvent: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.NEXT_PUBLIC_LEDGERFUL_USE_MOCK;
  });

  it("returns parsed JSON for GET", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ message: "ok" }),
    } as Response);

    const result = await apiGet<{ message: string }>("/status");
    expect(result).toEqual({ message: "ok" });
    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).toContain("/api/status");
    const init = mockFetch.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe("GET");
  });

  it("loads live graph data through the authenticated knowledge-graph contract", async () => {
    process.env.NEXT_PUBLIC_LEDGERFUL_USE_MOCK = "false";
    setAuthToken("fixture-graph-token");
    const graph = {
      nodes: [
        { id: "caller", label: "Caller", category: "file", complexity: 1, file_path: "src/caller.rs", risk_score: 2 },
        { id: "target", label: "Target", category: "file", complexity: 1, file_path: "src/target.rs", risk_score: 2 },
      ],
      edges: [{ source: "caller", target: "target", relation: "depends", provenance_id: "fixture-edge" }],
      truncated: false,
    } satisfies ExtractResponse<"/api/knowledge-graph", "get">;
    mockFetch.mockImplementationOnce(async (url: string) => {
      const request = new URL(url);
      if (request.pathname !== "/api/knowledge-graph" || request.search !== "?limit=200") {
        return Response.json({ message: "Unknown graph route" }, { status: 404 });
      }
      return Response.json(graph);
    });

    const result = await fetchGraph();

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const init = mockFetch.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe("GET");
    expect(authHeader(init)).toBe("Bearer fixture-graph-token");
    expect(result.source).toBe("live");
    expect(result.data.nodes.map(({ id, label }) => ({ id, label }))).toEqual([
      { id: "caller", label: "Caller" },
      { id: "target", label: "Target" },
    ]);
    expect(result.data.edges).toEqual([
      { id: "fixture-edge", source: "caller", target: "target", type: "depends", relation: "depends" },
    ]);
  });

  it("throws ApiError with parsed message on 4xx", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      json: async () => ({ error: true, message: "bad token" }),
    } as Response);

    let threw = false;
    try {
      await apiGet("/status");
    } catch (err) {
      threw = true;
      expect(isApiError(err)).toBe(true);
      expect((err as ApiError).status).toBe(401);
      expect((err as ApiError).message).toBe("bad token");
    }
    expect(threw).toBe(true);
  });

  it("throws ApiError with parsed message on 5xx", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 503,
      statusText: "Service Unavailable",
      json: async () => ({ error: true, message: "daemon offline" }),
    } as Response);

    await expect(apiGet("/status")).rejects.toThrow("daemon offline");
  });

  it("throws ApiError with statusText when JSON parse fails", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      json: async () => {
        throw new Error("fail");
      },
    } as unknown as Response);

    await expect(apiGet("/status")).rejects.toThrow("Internal Server Error");
  });

  it("sends correct method, headers, and body for POST", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ id: "1" }),
    } as Response);

    await apiPost<{ id: string }>("/ledger", { txId: "tx-1" });

    const init = mockFetch.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ txId: "tx-1" }));
    expect(contentTypeHeader(init)).toBe("application/json");
  });

  it("sends Authorization header from setAuthToken", async () => {
    const token = "test-token-123";
    setAuthToken(token);

    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    } as Response);

    await apiGet("/status");
    const init = mockFetch.mock.calls[0][1] as RequestInit;
    expect(authHeader(init)).toBe(`Bearer ${token}`);
  });

  it("does not authenticate from ?token= in location.search alone", async () => {
    const token = "url-only-token";
    vi.stubGlobal("window", {
      location: { origin: "http://127.0.0.1:52001", search: `?token=${token}`, pathname: "/", hash: "" },
      history: { replaceState: vi.fn() },
      dispatchEvent: vi.fn(),
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    } as Response);

    expect(getAuthToken()).toBeNull();
    await apiGet("/status");
    const init = mockFetch.mock.calls[0][1] as RequestInit;
    expect(authHeader(init)).toBeNull();
  });

  it("does not send a body for GET", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    } as Response);

    await apiGet("/status");
    const init = mockFetch.mock.calls[0][1] as RequestInit;
    expect(init.body).toBeUndefined();
  });

  it("keeps falsy but defined query parameters", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    } as Response);

    await apiGet("/changes", { days: "0", limit: "" });
    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).toContain("days=0");
    expect(url).not.toContain("limit=");
  });

  it("does not append token to URL when setAuthToken is used", async () => {
    setAuthToken("memory-token-456");

    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    } as Response);

    await apiGet("/status");
    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).not.toContain("token=");
    expect(authHeader(mockFetch.mock.calls[0][1] as RequestInit)).toBe(
      "Bearer memory-token-456",
    );
  });
});

describe("session invalidation (apiFetch / apiRequest)", () => {
  let dispatchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetInMemoryToken();
    mockFetch.mockReset();
    dispatchSpy = vi.fn();
    vi.stubGlobal("window", {
      location: { origin: "http://127.0.0.1:52001", search: "", pathname: "/", hash: "" },
      history: { replaceState: vi.fn() },
      dispatchEvent: dispatchSpy,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("clears token and dispatches session-invalid on 401 with active token", async () => {
    setAuthToken("active-token");
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      json: async () => ({ message: "expired" }),
    } as Response);

    await expect(apiGet("/status")).rejects.toMatchObject({ status: 401 });
    expect(getAuthToken()).toBeNull();
    expect(sessionInvalidCalls(dispatchSpy)).toHaveLength(1);
  });

  it("clears token and dispatches session-invalid on 403 with active token", async () => {
    setAuthToken("active-token");
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 403,
      statusText: "Forbidden",
      json: async () => ({ message: "revoked" }),
    } as Response);

    await expect(apiFetch("/compliance/export")).resolves.toMatchObject({
      status: 403,
    });
    expect(getAuthToken()).toBeNull();
    expect(sessionInvalidCalls(dispatchSpy)).toHaveLength(1);
  });

  it("does not invalidate on non-401/403 errors", async () => {
    setAuthToken("still-good");
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      json: async () => ({ message: "boom" }),
    } as Response);

    await expect(apiGet("/status")).rejects.toThrow("boom");
    expect(getAuthToken()).toBe("still-good");
    expect(sessionInvalidCalls(dispatchSpy)).toHaveLength(0);
  });

  it("does not invalidate when request had no token", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      json: async () => ({ message: "need auth" }),
    } as Response);

    await expect(apiGet("/status")).rejects.toMatchObject({ status: 401 });
    expect(getAuthToken()).toBeNull();
    expect(sessionInvalidCalls(dispatchSpy)).toHaveLength(0);
  });

  it("does not clear a newer token when a straggler 401 resolves (race)", async () => {
    setAuthToken("token-A");
    let resolveFetch!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    mockFetch.mockReturnValueOnce(pending);

    const requestPromise = apiGet("/status").then(
      () => null,
      (err: unknown) => err,
    );

    // User re-auths before the straggler resolves
    setAuthToken("token-B");

    resolveFetch({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      json: async () => ({ message: "stale" }),
    } as Response);

    const err = await requestPromise;
    expect(isApiError(err)).toBe(true);
    expect(getAuthToken()).toBe("token-B");
    expect(sessionInvalidCalls(dispatchSpy)).toHaveLength(0);
  });

  it("dedupes concurrent same-token 401 burst to a single reset", async () => {
    setAuthToken("same-token");
    const unauthorized = {
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      json: async () => ({ message: "expired" }),
    } as Response;
    mockFetch
      .mockResolvedValueOnce(unauthorized)
      .mockResolvedValueOnce(unauthorized);

    await Promise.all([
      apiGet("/a").catch(() => undefined),
      apiGet("/b").catch(() => undefined),
    ]);

    expect(getAuthToken()).toBeNull();
    expect(sessionInvalidCalls(dispatchSpy)).toHaveLength(1);
  });
});

describe("triggerSoc2Export via apiFetch", () => {
  beforeEach(() => {
    resetInMemoryToken();
    mockFetch.mockReset();
    vi.stubGlobal("window", {
      location: { origin: "http://127.0.0.1:52001", search: "", pathname: "/", hash: "" },
      history: { replaceState: vi.fn() },
      dispatchEvent: vi.fn(),
      URL: {
        createObjectURL: vi.fn(() => "blob:mock-url"),
        revokeObjectURL: vi.fn(),
      },
      document: {
        createElement: vi.fn(() => ({
          href: "",
          download: "",
          click: vi.fn(),
        })),
        body: {
          appendChild: vi.fn(),
          removeChild: vi.fn(),
        },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends Authorization header when token is present", async () => {
    setAuthToken("export-token");
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === "content-type" ? "application/zip" : null,
      },
      blob: async () => new Blob(["zip-bytes"]),
    } as unknown as Response);

    await triggerSoc2Export();
    const init = mockFetch.mock.calls[0][1] as RequestInit;
    expect(authHeader(init)).toBe("Bearer export-token");
    expect(mockFetch.mock.calls[0][0] as string).toContain("/api/compliance/export");
  });

  it("surfaces ApiError on 401 without hanging", async () => {
    setAuthToken("bad-token");
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      headers: {
        get: () => "application/json",
      },
      json: async () => ({ message: "invalid token" }),
    } as unknown as Response);

    await expect(triggerSoc2Export()).rejects.toMatchObject({
      status: 401,
      message: "invalid token",
    });
    expect(getAuthToken()).toBeNull();
  });
});

describe("buildApiUrl", () => {
  beforeEach(() => {
    resetInMemoryToken();
    mockFetch.mockReset();
    delete process.env.NEXT_PUBLIC_LEDGERFUL_API_URL;
    vi.stubGlobal("window", {
      location: { origin: "http://127.0.0.1:52001", search: "", pathname: "/", hash: "" },
      history: { replaceState: vi.fn() },
      dispatchEvent: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.NEXT_PUBLIC_LEDGERFUL_API_URL;
  });

  it("prepends NEXT_PUBLIC_LEDGERFUL_API_URL when set", async () => {
    process.env.NEXT_PUBLIC_LEDGERFUL_API_URL = "http://127.0.0.1:52001";
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    } as Response);

    await apiGet("/status");
    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).toContain("http://127.0.0.1:52001/api/status");
  });

  it("ignores ?token= query string for authentication", async () => {
    const token = "url-token-456";
    vi.stubGlobal("window", {
      location: { origin: "http://127.0.0.1:52001", search: `?token=${token}`, pathname: "/", hash: "" },
      history: { replaceState: vi.fn() },
      dispatchEvent: vi.fn(),
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
    } as Response);

    await apiGet("/status");
    const init = mockFetch.mock.calls[0][1] as RequestInit;
    expect(authHeader(init)).toBeNull();
    expect(getAuthToken()).toBeNull();
  });
});

describe("domain wrappers with fallback", () => {
  beforeEach(() => {
    resetInMemoryToken();
    mockFetch.mockReset();
  });

  afterEach(() => {
    delete process.env.NEXT_PUBLIC_LEDGERFUL_USE_MOCK;
  });

  it("returns mock data with source=mock when NEXT_PUBLIC_LEDGERFUL_USE_MOCK is true", async () => {
    process.env.NEXT_PUBLIC_LEDGERFUL_USE_MOCK = "true";
    const result = await fetchDashboardData();
    expect(result.source).toBe("mock");
    // UI-derived: 100 - 3*5 - 2*10 = 65
    expect(result.data.health.score).toBe(65);
    expect(result.data.health.scoreDerived).toBe(true);
    expect(result.data.health.delta).toBeNull();
    expect(result.data.health.gateClean).toBe(false);
    expect(result.data.recentChanges.length).toBeGreaterThan(0);
  });

  it("falls back to mock on 5xx daemon error", async () => {
    mockFetch.mockRejectedValueOnce(new ApiError(503, "daemon offline"));
    const result = await fetchDashboardData();
    expect(result.source).toBe("mock");
    expect(result.data.health.score).toBe(65);
    expect(result.data.recentChanges.length).toBeGreaterThan(0);
  });

  it("falls back to mock on network TypeError", async () => {
    mockFetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const result = await fetchDashboardData();
    expect(result.source).toBe("mock");
    expect(result.data.health.score).toBe(65);
  });

  it("keeps an all-zero live snapshot as source=live, never mock, when the flag is unset", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        project_id: "repo",
        overall_risk: "low",
        pending_transactions: 0,
        unaudited_drift: 0,
        indexed_documents: 0,
        graph_nodes: 0,
        graph_edges: 0,
        last_audit: null,
        top_hotspots: [],
        recent_changes: [],
      }),
    } as Response);
    const result = await fetchDashboardData();
    expect(result.source).toBe("live");
    expect(result.data.recentChanges).toEqual([]);
    expect(result.data.health.pendingCount).toBe(0);
    expect(result.data.health.driftCount).toBe(0);
    expect(result.data.health.gateClean).toBe(true);
  });

  it("maps last_scan_at to lastScanAt and keeps null as null", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => [
        {
          id: "repo",
          name: "repo",
          path: "C:\\dev\\repo",
          status: "healthy",
          health_score: 100,
          last_scan_at: "2026-12-14T10:00:00Z",
          validation_warnings: [],
        },
        {
          id: "sibling",
          name: "sibling",
          path: "C:\\dev\\sibling",
          status: "healthy",
          health_score: 100,
          last_scan_at: null,
          validation_warnings: [],
        },
      ],
    } as Response);
    const result = await fetchProjects();
    expect(result.source).toBe("live");
    expect(result.data.map((p) => p.lastScanAt)).toEqual(["2026-12-14T10:00:00Z", null]);
  });

  it("returns undefined with source=unavailable for a 404 ledger entry", async () => {
    mockFetch.mockRejectedValueOnce(new ApiError(404, "not found"));
    const result = await fetchLedgerEntry("missing-tx");
    expect(result.source).toBe("unavailable");
    expect(result.data).toBeUndefined();
  });

  it("does not fall back to mock on 4xx client errors", async () => {
    mockFetch.mockRejectedValueOnce(new ApiError(401, "bad token"));
    await expect(fetchDashboardData()).rejects.toThrow("bad token");
  });
});
