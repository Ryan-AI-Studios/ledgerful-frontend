import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiBaseConfigError,
  DEFAULT_DAEMON_API_BASE,
  assertApiUrlOrigin,
  getPageOrigin,
  resolveApiBase,
} from "../api-base";
import { buildApiUrl } from "../utils";

function stubBrowserLocation(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const location: Record<string, unknown> = {
    origin: "http://127.0.0.1:55267",
    pathname: "/",
    search: "",
    hash: "",
    ...overrides,
  };
  vi.stubGlobal("window", {
    location,
    history: { replaceState: vi.fn() },
    dispatchEvent: vi.fn(),
  });
  return location;
}

describe("shared API base resolver", () => {
  const originalApiUrl = process.env.NEXT_PUBLIC_LEDGERFUL_API_URL;

  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_LEDGERFUL_API_URL;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalApiUrl === undefined) {
      delete process.env.NEXT_PUBLIC_LEDGERFUL_API_URL;
    } else {
      process.env.NEXT_PUBLIC_LEDGERFUL_API_URL = originalApiUrl;
    }
  });

  it("uses the serving origin in a browser without an override", () => {
    stubBrowserLocation();

    expect(resolveApiBase()).toEqual({
      origin: "http://127.0.0.1:55267",
      pathPrefix: "",
      base: "http://127.0.0.1:55267",
      explicit: false,
    });
    expect(buildApiUrl("/status")).toBe("http://127.0.0.1:55267/api/status");
  });

  it.each([
    ["http", "http://127.0.0.1:55267"],
    ["https", "https://localhost:8443"],
    ["IPv6 loopback", "http://[::1]:55267"],
  ])("supports a %s serving origin with a non-default port", (_label, origin) => {
    stubBrowserLocation({ origin });

    expect(resolveApiBase().origin).toBe(origin);
    expect(buildApiUrl("/events")).toBe(`${origin}/api/events`);
  });

  it("ignores location path, query, fragment and other URL-like location fields", () => {
    stubBrowserLocation({
      origin: "http://127.0.0.1:55267",
      href: "https://evil.example/path?api=https://evil.example#c=deadbeef",
      pathname: "/somewhere/else",
      search: "?apiBase=https://evil.example&port=1234",
      hash: "#c=evil",
      port: "1234",
      host: "evil.example",
    });

    expect(resolveApiBase().origin).toBe("http://127.0.0.1:55267");
    expect(buildApiUrl("/changes", { days: "7" })).toBe(
      "http://127.0.0.1:55267/api/changes?days=7",
    );
  });

  it("retains the non-browser default when window is unavailable", () => {
    vi.stubGlobal("window", undefined);

    expect(resolveApiBase()).toEqual({
      origin: DEFAULT_DAEMON_API_BASE,
      pathPrefix: "",
      base: DEFAULT_DAEMON_API_BASE,
      explicit: false,
    });
    expect(buildApiUrl("/status")).toBe("http://127.0.0.1:52001/api/status");
  });

  it("fails closed in a browser when the serving origin is missing or malformed", () => {
    for (const origin of [undefined, "", "null", "javascript:alert(1)", "not a url"]) {
      stubBrowserLocation({ origin });
      expect(getPageOrigin()).toBeNull();
      expect(() => resolveApiBase()).toThrow(ApiBaseConfigError);
      expect(() => buildApiUrl("/status")).toThrow(ApiBaseConfigError);
    }
  });

  it("preserves an explicit base and its deployment path prefix", () => {
    stubBrowserLocation({ origin: "http://127.0.0.1:55267" });
    process.env.NEXT_PUBLIC_LEDGERFUL_API_URL = "https://ledger.example:7443/daemon/";

    expect(resolveApiBase()).toEqual({
      origin: "https://ledger.example:7443",
      pathPrefix: "/daemon",
      base: "https://ledger.example:7443/daemon",
      explicit: true,
    });
    expect(buildApiUrl("/changes", { days: "30" })).toBe(
      "https://ledger.example:7443/daemon/api/changes?days=30",
    );
  });

  it("preserves an explicit IPv6 loopback base with a path prefix outside a browser", () => {
    vi.stubGlobal("window", undefined);
    process.env.NEXT_PUBLIC_LEDGERFUL_API_URL = "http://[::1]:55267/ledgerful/";

    expect(resolveApiBase().base).toBe("http://[::1]:55267/ledgerful");
    expect(buildApiUrl("/status")).toBe("http://[::1]:55267/ledgerful/api/status");
  });

  it("treats an empty explicit value as unset and keeps the default behavior", () => {
    stubBrowserLocation();
    process.env.NEXT_PUBLIC_LEDGERFUL_API_URL = "";

    expect(resolveApiBase()).toMatchObject({
      origin: "http://127.0.0.1:55267",
      explicit: false,
    });

    vi.stubGlobal("window", undefined);
    expect(resolveApiBase()).toMatchObject({
      origin: DEFAULT_DAEMON_API_BASE,
      explicit: false,
    });
  });

  it.each([
    "not a url",
    "127.0.0.1:52001",
    "/relative",
    "ftp://127.0.0.1:52001",
    "javascript:alert(1)",
    "file:///C:/daemon",
    "http://127.0.0.1:52001/daemon?x=1",
    "http://127.0.0.1:52001/daemon#frag",
    "http://user:pass@127.0.0.1:52001",
    " http://127.0.0.1:52001",
    "http://127.0.0.1:52001 ",
    "http://",
  ])("fails closed for malformed explicit base %s", (configured) => {
    stubBrowserLocation();
    process.env.NEXT_PUBLIC_LEDGERFUL_API_URL = configured;

    expect(() => resolveApiBase()).toThrow(ApiBaseConfigError);
    expect(() => buildApiUrl("/status")).toThrow(ApiBaseConfigError);
  });

  it("rejects request paths that could act as an absolute URL injection", () => {
    stubBrowserLocation();

    expect(() => buildApiUrl("//evil.example/status")).toThrow(ApiBaseConfigError);
    expect(() => buildApiUrl("https://evil.example/status")).toThrow(ApiBaseConfigError);
    expect(() => buildApiUrl("/status\\..\\evil")).toThrow(ApiBaseConfigError);
  });

  it("verifies the final URL origin before credentials are sent", () => {
    expect(() =>
      assertApiUrlOrigin("http://127.0.0.1:55267/api/status", "http://127.0.0.1:55267"),
    ).not.toThrow();
    expect(() =>
      assertApiUrlOrigin("http://127.0.0.1:52001/api/status", "http://127.0.0.1:55267"),
    ).toThrow(ApiBaseConfigError);
    expect(() => assertApiUrlOrigin("/api/status", "http://127.0.0.1:55267")).toThrow(
      ApiBaseConfigError,
    );
    expect(() =>
      assertApiUrlOrigin("http://user:pass@127.0.0.1:55267/api/status", "http://127.0.0.1:55267"),
    ).toThrow(ApiBaseConfigError);
  });
});
