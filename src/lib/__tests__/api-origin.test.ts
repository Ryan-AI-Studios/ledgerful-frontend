import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch, apiGet } from "../api";
import { fetchGraph } from "../graph-data";
import {
  getAuthToken,
  resetInMemoryToken,
  setAuthToken,
} from "../utils";

const mockFetch = vi.fn();

function authHeader(init: RequestInit | undefined): string | null {
  if (!init?.headers) return null;
  return new Headers(init.headers as HeadersInit).get("Authorization");
}

function stubBrowser(origin: string) {
  vi.stubGlobal("window", {
    location: { origin, pathname: "/", search: "", hash: "" },
    history: { replaceState: vi.fn() },
    dispatchEvent: vi.fn(),
  });
}

function okJson(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "Content-Type": "application/json" }),
    json: async () => body,
  } as Response;
}

describe("API requests use the shared resolved origin", () => {
  const originalApiUrl = process.env.NEXT_PUBLIC_LEDGERFUL_API_URL;
  const originalUseMock = process.env.NEXT_PUBLIC_LEDGERFUL_USE_MOCK;

  beforeEach(() => {
    resetInMemoryToken();
    mockFetch.mockReset();
    vi.stubGlobal("fetch", mockFetch);
    delete process.env.NEXT_PUBLIC_LEDGERFUL_API_URL;
    delete process.env.NEXT_PUBLIC_LEDGERFUL_USE_MOCK;
  });

  afterEach(() => {
    resetInMemoryToken();
    vi.unstubAllGlobals();
    if (originalApiUrl === undefined) {
      delete process.env.NEXT_PUBLIC_LEDGERFUL_API_URL;
    } else {
      process.env.NEXT_PUBLIC_LEDGERFUL_API_URL = originalApiUrl;
    }
    if (originalUseMock === undefined) {
      delete process.env.NEXT_PUBLIC_LEDGERFUL_USE_MOCK;
    } else {
      process.env.NEXT_PUBLIC_LEDGERFUL_USE_MOCK = originalUseMock;
    }
  });

  it("sends an authenticated status request to a same-origin non-default port and denies redirects", async () => {
    stubBrowser("http://127.0.0.1:55267");
    setAuthToken("synthetic-status-token");
    mockFetch.mockResolvedValueOnce(okJson({ pending_transactions: 0 }));

    await expect(apiGet("/status")).resolves.toEqual({ pending_transactions: 0 });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:55267/api/status");
    expect(url).not.toContain("synthetic-status-token");
    expect(init.redirect).toBe("error");
    expect(authHeader(init)).toBe("Bearer synthetic-status-token");
  });

  it("loads the graph from a same-origin non-default port using the real request builder", async () => {
    stubBrowser("http://127.0.0.1:55267");
    process.env.NEXT_PUBLIC_LEDGERFUL_USE_MOCK = "false";
    setAuthToken("synthetic-graph-token");
    const graph = {
      nodes: [
        { id: "n1", label: "Node", category: "file", complexity: 1, file_path: "src/a.rs", risk_score: 2 },
      ],
      edges: [],
      truncated: false,
    };
    mockFetch.mockResolvedValueOnce(okJson(graph));

    const result = await fetchGraph();

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:55267/api/knowledge-graph?limit=200");
    expect(init.redirect).toBe("error");
    expect(authHeader(init)).toBe("Bearer synthetic-graph-token");
    expect(result.source).toBe("live");
    expect(result.data.nodes).toHaveLength(1);
  });

  it("keeps a manually entered token on the explicit standalone target and path prefix only", async () => {
    stubBrowser("http://127.0.0.1:55267");
    process.env.NEXT_PUBLIC_LEDGERFUL_API_URL = "https://ledger.example:7443/daemon/";
    setAuthToken("synthetic-manual-token");
    mockFetch.mockResolvedValueOnce(okJson({ ok: true }));

    await expect(apiGet("/status")).resolves.toEqual({ ok: true });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://ledger.example:7443/daemon/api/status");
    expect(init.redirect).toBe("error");
    expect(authHeader(init)).toBe("Bearer synthetic-manual-token");
    // No request (and no Authorization header) reaches the unrelated page origin.
    for (const [calledUrl] of mockFetch.mock.calls as Array<[string]>) {
      expect(new URL(calledUrl).origin).toBe("https://ledger.example:7443");
    }
  });

  it("fails closed for a malformed explicit base without fetching or falling back", async () => {
    stubBrowser("http://127.0.0.1:55267");
    process.env.NEXT_PUBLIC_LEDGERFUL_API_URL = "http://127.0.0.1:55267/api?x=1";
    setAuthToken("synthetic-malformed-token");

    await expect(apiGet("/status")).rejects.toThrow(/NEXT_PUBLIC_LEDGERFUL_API_URL/);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(getAuthToken()).toBe("synthetic-malformed-token");
  });

  it("does not follow redirect responses and never sends Authorization to another origin", async () => {
    stubBrowser("http://127.0.0.1:55267");
    setAuthToken("synthetic-redirect-token");
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 302,
      statusText: "Found",
      type: "basic",
      headers: new Headers({ Location: "https://unrelated.example/steal" }),
      json: async () => ({}),
    } as Response);

    await expect(apiGet("/status")).rejects.toMatchObject({ status: 302 });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:55267/api/status");
    expect(init.redirect).toBe("error");
    expect(authHeader(init)).toBe("Bearer synthetic-redirect-token");
  });

  it("also refuses redirects for direct apiFetch callers", async () => {
    stubBrowser("https://127.0.0.1:55267");
    setAuthToken("synthetic-export-token");
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 307,
      statusText: "Temporary Redirect",
      type: "opaqueredirect",
      headers: new Headers(),
    } as Response);

    await expect(apiFetch("/compliance/export")).rejects.toMatchObject({ status: 307 });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://127.0.0.1:55267/api/compliance/export");
    expect(init.redirect).toBe("error");
  });

  it("clears the credential on logout so later requests omit Authorization", async () => {
    stubBrowser("http://127.0.0.1:55267");
    setAuthToken("synthetic-logout-token");
    mockFetch.mockResolvedValueOnce(okJson({}));
    await apiGet("/status");
    expect(authHeader(mockFetch.mock.calls[0][1] as RequestInit)).toBe(
      "Bearer synthetic-logout-token",
    );

    resetInMemoryToken();
    mockFetch.mockResolvedValueOnce(okJson({}));
    await apiGet("/status");

    expect(getAuthToken()).toBeNull();
    const [secondUrl, secondInit] = mockFetch.mock.calls[1] as [string, RequestInit];
    expect(secondUrl).toBe("http://127.0.0.1:55267/api/status");
    expect(authHeader(secondInit)).toBeNull();
    expect(secondInit.redirect).toBe("error");
  });
});
