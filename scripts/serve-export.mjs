/**
 * Tiny static server for the already-built Next.js export in `out/`.
 *
 * Used by the graph browser tests instead of a dev server or a new package.
 * It binds loopback only and refuses any request path that resolves outside
 * the export directory.
 */
import { createServer } from "node:http";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const MIME_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".ico", "image/x-icon"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".map", "application/json; charset=utf-8"],
  [".webmanifest", "application/manifest+json; charset=utf-8"],
]);

function contentTypeFor(filePath) {
  return MIME_TYPES.get(path.extname(filePath).toLowerCase()) ?? "application/octet-stream";
}

function isInside(root, candidate) {
  return candidate === root || candidate.startsWith(root + path.sep);
}

/**
 * Resolve a URL pathname to a file inside `outDir`, or null when it would
 * escape the export tree or contains an unsafe segment.
 */
async function resolveExportFile(outDir, pathname) {
  const root = path.resolve(outDir);
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const segments = decoded.split("/").filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === "." || segment === "..")) return null;
  if (segments.some((segment) => segment.includes("\0"))) return null;

  const relative = segments.join(path.sep);
  const base = path.resolve(root, relative);
  if (!isInside(root, base)) return null;

  const candidates = [];
  if (relative === "") {
    candidates.push(path.join(root, "index.html"));
  } else {
    candidates.push(base);
    if (path.extname(relative) === "") candidates.push(`${base}.html`);
    candidates.push(path.join(base, "index.html"));
  }

  for (const candidate of candidates) {
    if (!isInside(root, candidate)) return null;
    try {
      const info = await stat(candidate);
      if (!info.isFile()) continue;
      // A link inside the export must not lead outside it.
      const real = await realpath(candidate);
      return isInside(await realpath(root), real) ? real : null;
    } catch {
      // try the next static-export spelling
    }
  }
  return null;
}

function createExportServer({ outDir }) {
  const root = path.resolve(outDir);
  return createServer(async (request, response) => {
    try {
      if (request.method !== "GET" && request.method !== "HEAD") {
        response.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" });
        response.end("Method not allowed");
        return;
      }
      let pathname;
      try {
        pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      } catch {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Bad request");
        return;
      }
      const filePath = await resolveExportFile(root, pathname);
      if (!filePath) {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Not found");
        return;
      }
      const body = await readFile(filePath);
      response.writeHead(200, {
        "Content-Type": contentTypeFor(filePath),
        "Content-Length": body.length,
        "Cache-Control": "no-store",
      });
      response.end(request.method === "HEAD" ? undefined : body);
    } catch {
      if (!response.headersSent) {
        response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      }
      response.end("Internal error");
    }
  });
}

function listenExportServer({ outDir, port = 0, host = "127.0.0.1" }) {
  if (host !== "127.0.0.1" && host !== "::1" && host !== "localhost") {
    throw new Error("serve-export only listens on loopback hosts.");
  }
  const server = createExportServer({ outDir });
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once("error", onError);
    server.listen(port, host, () => {
      server.off("error", onError);
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      resolve({
        server,
        port: actualPort,
        origin: `http://${host}:${actualPort}`,
        close: () =>
          new Promise((closeResolve) => {
            server.close(() => closeResolve());
          }),
      });
    });
  });
}

function parseArguments(argv) {
  let outDir = path.resolve(process.cwd(), "out");
  let port = 52731;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--out") {
      outDir = path.resolve(argv[++index] ?? outDir);
    } else if (arg === "--port") {
      port = Number.parseInt(argv[++index] ?? "", 10);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error("--port must be an integer between 0 and 65535");
      }
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/serve-export.mjs [--out out] [--port 52731]");
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { outDir, port };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  try {
    const { outDir, port } = parseArguments(process.argv.slice(2));
    const info = await stat(outDir);
    if (!info.isDirectory()) throw new Error(`${outDir} is not a directory`);
    const listener = await listenExportServer({ outDir, port });
    console.log(`serve-export: serving ${outDir} at ${listener.origin}`);
    const shutdown = () => {
      void listener.close().then(() => process.exit(0));
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
  } catch (error) {
    console.error(`serve-export: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
