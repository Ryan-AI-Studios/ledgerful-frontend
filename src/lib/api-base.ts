/**
 * Shared API destination resolver for REST, SSE and session handoff.
 *
 * - In a browser without an explicit build-time override, use the origin that
 *   served the dashboard (`window.location.origin`) and never silently fall
 *   back to another host or port.
 * - Outside a browser, keep the local daemon default.
 * - An explicit `NEXT_PUBLIC_LEDGERFUL_API_URL` is honored (including its base
 *   path) but must be a well-formed http(s) URL; malformed input fails closed.
 */

export const DEFAULT_DAEMON_API_BASE = "http://127.0.0.1:52001";

export class ApiBaseConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApiBaseConfigError";
  }
}

export interface ApiBaseConfig {
  /** Normalized origin only, e.g. `http://127.0.0.1:55267`. */
  origin: string;
  /** Deployment path prefix without a trailing slash, e.g. `""` or `"/ledgerful"`. */
  pathPrefix: string;
  /** Full base without a trailing slash: `origin + pathPrefix`. */
  base: string;
  /** True when the destination came from the explicit build-time override. */
  explicit: boolean;
}

function parseHttpOrigin(raw: string, message: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiBaseConfigError(message);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ApiBaseConfigError(message);
  }
  if (url.username !== "" || url.password !== "") {
    throw new ApiBaseConfigError(message);
  }
  return url.origin;
}

/** Normalized browser origin, or null when unavailable (SSR / invalid stub). */
export function getPageOrigin(): string | null {
  if (typeof window === "undefined") return null;
  const raw = window.location?.origin;
  if (typeof raw !== "string" || raw === "" || raw === "null") return null;
  try {
    return parseHttpOrigin(
      raw,
      "Unable to determine this dashboard's origin; refusing to guess an API destination.",
    );
  } catch {
    return null;
  }
}

function parseExplicitApiBase(raw: string): ApiBaseConfig {
  const invalidMessage =
    "NEXT_PUBLIC_LEDGERFUL_API_URL must be an absolute http(s) URL without credentials, query or fragment.";
  if (raw !== raw.trim()) {
    throw new ApiBaseConfigError(invalidMessage);
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiBaseConfigError(invalidMessage);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ApiBaseConfigError(invalidMessage);
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new ApiBaseConfigError(invalidMessage);
  }

  const pathPrefix = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  return {
    origin: url.origin,
    pathPrefix,
    base: `${url.origin}${pathPrefix}`,
    explicit: true,
  };
}

/**
 * Resolve the single API destination used by REST, SSE and handoff checks.
 * Throws `ApiBaseConfigError` rather than falling back when input is malformed.
 */
export function resolveApiBase(): ApiBaseConfig {
  const configured = process.env.NEXT_PUBLIC_LEDGERFUL_API_URL;
  if (configured !== undefined && configured !== "") {
    return parseExplicitApiBase(configured);
  }

  if (typeof window === "undefined") {
    return {
      origin: DEFAULT_DAEMON_API_BASE,
      pathPrefix: "",
      base: DEFAULT_DAEMON_API_BASE,
      explicit: false,
    };
  }

  const origin = getPageOrigin();
  if (origin === null) {
    throw new ApiBaseConfigError(
      "Unable to determine this dashboard's origin; refusing to guess an API destination.",
    );
  }
  return { origin, pathPrefix: "", base: origin, explicit: false };
}

/** Build an API URL from an already-resolved base. */
export function buildApiUrlForBase(
  base: ApiBaseConfig,
  path: string,
  params?: Record<string, string | undefined>,
): string {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
    throw new ApiBaseConfigError("API request path must be a root-relative path.");
  }

  const search = new URLSearchParams();
  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") search.set(key, value);
    });
  }
  const query = search.toString();
  const url = `${base.base}/api${path}${query ? `?${query}` : ""}`;
  assertApiUrlOrigin(url, base.origin);
  return url;
}

/**
 * Final-origin guard run before credentials are attached or requested.
 * Rejects malformed, relative or mismatched URLs.
 */
export function assertApiUrlOrigin(url: string, expectedOrigin: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ApiBaseConfigError("Resolved API URL is invalid.");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new ApiBaseConfigError("Resolved API URL must not contain credentials.");
  }
  if (parsed.origin !== expectedOrigin) {
    throw new ApiBaseConfigError(
      "Resolved API URL does not match the configured API destination origin.",
    );
  }
}
