/**
 * Cross-platform CSP parity: evidence emission + byte-for-byte assertion.
 *
 * Why this exists
 * ---------------
 * `.csp/csp-script-hashes.json` is the single source of truth for the
 * `script-src` header served by `vercel.ts` and for the engine's vendored copy
 * used by local embedded builds. If the union was generated on a different
 * platform than the one that serves (or embeds) the export, the header does not
 * cover the inline scripts that are actually shipped.
 *
 * Linux is the canonical build platform: the required CI `build` job runs on
 * ubuntu-latest and Vercel builds on Linux. This script makes that testable
 * instead of assumed.
 *
 *   node scripts/csp-parity.mjs emit --label ubuntu --out .csp-parity/ubuntu
 *   node scripts/csp-parity.mjs compare --a .csp-parity/ubuntu --b .csp-parity/windows
 *
 * `emit` builds the export once in the CI emission environment and records:
 *   1. the extracted `{ routes, union }` manifest,
 *   2. the raw `out/` tree,
 *   3. an environment/platform fingerprint.
 *
 * `compare` asserts, in this order:
 *   1. both emissions were built with the same output-affecting environment
 *      (otherwise the comparison would be meaningless),
 *   2. both route matrices equal the frozen matrix in the committed manifest,
 *   3. the canonical emission's manifest equals the committed manifest,
 *   4. the CSP header rebuilt from the generated union equals the one rebuilt
 *      from the committed union (no policy drift, no script-src 'unsafe-inline'),
 *   5. every file under `out/` is byte-identical, naming the first differing
 *      route and byte offset.
 *
 * There are no tolerances. A known platform delta is still a failure: the point
 * is that a build produced on a non-canonical platform cannot pass while the
 * committed union is Linux-derived.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import {
  apiOriginFromEnv,
  buildVercelCsp,
  extractManifest,
  loadCommittedManifest,
  projectPaths,
  routeFor,
  scriptSrcHasUnsafeInline,
} from "./csp-lib.mjs";
import { normaliseExportLayout } from "./normalise-export-layout.mjs";
import { ensureSpaDirIndexHtml } from "./spa-dir-index-html.mjs";

/** Env vars that change exported bytes and must therefore match across builds. */
const OUTPUT_AFFECTING_ENV = [
  "NEXT_PUBLIC_LEDGERFUL_API_URL",
  "NEXT_PUBLIC_LEDGERFUL_USE_MOCK",
  "ALLOW_REMOTE_DAEMON",
];

/**
 * Local dotenv files would inline values that CI never sees, so an emission
 * taken with them present is not a CI-equivalent build. `linux-csp-refresh.sh`
 * hides these for the same reason.
 */
const LOCAL_ENV_FILES = [
  ".env",
  ".env.local",
  ".env.development",
  ".env.development.local",
  ".env.production",
  ".env.production.local",
];

const USAGE = `csp-parity — cross-platform CSP hash evidence

  node scripts/csp-parity.mjs emit --label <name> --out <dir>
  node scripts/csp-parity.mjs compare --a <dir> --b <dir> [--canonical a|b] [--baseline <file>]

emit      builds once with CI=true, extracts the inline-script manifest, and
          records the export tree + platform fingerprint under <dir>.
compare   asserts equal build environment, the frozen route matrix, the
          committed manifest, the rebuilt CSP header, and byte-for-byte
          equality of both export trees (naming the first differing route and
          byte offset). --canonical selects which side must equal the baseline
          (default: a).`;

function parseArgs(argv) {
  const command = argv[0];
  const flags = {};
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      throw new Error(`csp-parity: unexpected argument "${arg}"\n\n${USAGE}`);
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return { command, flags };
}

function requireFlag(flags, name) {
  const value = flags[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`csp-parity: --${name} <value> is required\n\n${USAGE}`);
  }
  return value;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function walkFiles(root, relative = "") {
  const entries = await readdir(path.join(root, relative), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const next = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(root, next)));
    } else if (entry.isFile()) {
      files.push(next);
    }
  }
  return files;
}

/** Sort key: route name for exported HTML, plain path otherwise. */
function orderKey(relativePath, root) {
  return relativePath.endsWith(".html")
    ? routeFor(path.join(root, relativePath), root)
    : relativePath;
}

async function assertNoLocalEnv(root) {
  const found = [];
  for (const name of LOCAL_ENV_FILES) {
    try {
      const body = await readFile(path.join(root, name), "utf8");
      if (body.trim() !== "") found.push(name);
    } catch {
      // absent — the expected CI case
    }
  }
  if (found.length > 0) {
    throw new Error(
      `csp-parity: refusing to emit with local env file(s) present: ${found.join(", ")}.\n` +
        "Next inlines NEXT_PUBLIC_* into the flight payload, so these bytes would not match CI.\n" +
        "Hide them first (see scripts/linux-csp-refresh.sh) and re-run emit.",
    );
  }
}

function envFingerprint(env) {
  return Object.fromEntries(OUTPUT_AFFECTING_ENV.map((key) => [key, env[key] ?? null]));
}

async function readEmission(directory) {
  let manifest;
  let platform;
  try {
    manifest = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8"));
    platform = JSON.parse(await readFile(path.join(directory, "platform.json"), "utf8"));
  } catch (err) {
    throw new Error(
      `csp-parity: ${directory} is not a parity emission (${err instanceof Error ? err.message : err}).\n` +
        "Run `emit` first.",
    );
  }
  const outDir = path.join(directory, "out");
  const files = (await walkFiles(outDir)).sort((left, right) =>
    orderKey(left, outDir).localeCompare(orderKey(right, outDir)),
  );
  return { directory, outDir, manifest, platform, files };
}

function emitEnv() {
  const env = { ...process.env, CI: "true", NEXT_TELEMETRY_DISABLED: "1" };
  const stripped = [];
  for (const key of [
    "VERCEL",
    "VERCEL_ENV",
    "VERCEL_URL",
    "VERCEL_TARGET_ENV",
    "VERCEL_BRANCH_URL",
    "VERCEL_PROJECT_PRODUCTION_URL",
  ]) {
    if (env[key] !== undefined) {
      stripped.push(key);
      delete env[key];
    }
  }
  return { env, stripped };
}

async function emit(flags) {
  const label = requireFlag(flags, "label");
  const outArg = requireFlag(flags, "out");
  const paths = projectPaths();
  // Same canonical-runtime rule as `npm run build`: Node 26 chunks the RSC
  // stream differently, which would surface here as a bogus platform delta.
  const canonicalNodeMajor = 24;
  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0], 10);
  if (nodeMajor !== canonicalNodeMajor) {
    throw new Error(
      `csp-parity: unsupported Node major ${nodeMajor} (${process.versions.node}); ` +
        `the canonical emission runtime is Node ${canonicalNodeMajor}.x.`,
    );
  }
  await assertNoLocalEnv(paths.root);

  const outDir = path.resolve(paths.root, outArg);
  // Start from a clean export: a stale `out/` must never be able to stand in
  // for a fresh build.
  await rm(paths.outDir, { recursive: true, force: true });
  await rm(path.join(paths.root, ".next"), { recursive: true, force: true });
  await rm(outDir, { recursive: true, force: true });

  const { env, stripped } = emitEnv();
  const nextBin = path.join(paths.root, "node_modules", "next", "dist", "bin", "next");
  const build = spawnSync(process.execPath, [nextBin, "build"], {
    cwd: paths.root,
    env,
    stdio: "inherit",
  });
  if (build.status !== 0) {
    throw new Error(`csp-parity: next build failed (exit ${build.status ?? "null"}).`);
  }
  // Next 16.4.6 writes RSC segment payloads under OS-derived names, so a Windows
  // export nests them. Canonicalise before hashing so the comparison is about
  // the artifact the browser receives, not about path separators.
  await normaliseExportLayout(paths.outDir);

  const manifest = await extractManifest(paths.outDir);
  const routeCount = Object.keys(manifest.routes).length;
  if (routeCount === 0) {
    throw new Error(`csp-parity: no HTML routes found under ${paths.outDir}.`);
  }
  // Hash first, then materialise the ServeDir/Vercel directory indexes, exactly
  // as `npm run build` does. `emit` must certify the full shipped tree (134
  // files), not just the pre-copy export (119).
  await ensureSpaDirIndexHtml(paths.outDir);

  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  const files = await walkFiles(paths.outDir);
  const cssChunks = files
    .filter(
      (file) => file.startsWith("_next/static/chunks/") && file.endsWith(".css"),
    )
    .map((file) => path.posix.basename(file))
    .sort();

  await mkdir(outDir, { recursive: true });
  await cp(paths.outDir, path.join(outDir, "out"), { recursive: true });
  await writeFile(path.join(outDir, "manifest.json"), manifestJson, "utf8");
  await writeFile(
    path.join(outDir, "platform.json"),
    `${JSON.stringify(
      {
        label,
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        ci: env.CI,
        env: envFingerprint(env),
        strippedVercelEnv: stripped,
        routeCount,
        unionCount: manifest.union.length,
        fileCount: files.length,
        cssChunks,
        manifestSha256: sha256(manifestJson),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  console.log(
    `csp-parity: emitted ${label} — ${routeCount} routes, ${files.length} files, ` +
      `${manifest.union.length} union hashes, css chunk(s): ${cssChunks.join(", ") || "(none)"} → ${outDir}`,
  );
}

/** First index where two buffers differ, or -1 when equal. */
function firstByteDifference(left, right) {
  const shared = Math.min(left.length, right.length);
  for (let i = 0; i < shared; i += 1) {
    if (left[i] !== right[i]) return i;
  }
  return left.length === right.length ? -1 : shared;
}

function hexContext(buffer, offset, radius = 24) {
  const start = Math.max(0, offset - radius);
  const end = Math.min(buffer.length, offset + radius + 1);
  const slice = buffer.subarray(start, end);
  const hex = [...slice].map((byte) => byte.toString(16).padStart(2, "0")).join(" ");
  const ascii = [...slice]
    .map((byte) => (byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : "."))
    .join("");
  return { hex, ascii };
}

function lineAndColumn(buffer, offset) {
  let line = 1;
  let column = 1;
  for (let i = 0; i < offset && i < buffer.length; i += 1) {
    if (buffer[i] === 0x0a) {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

function hexByte(buffer, offset) {
  const byte = buffer[offset];
  return byte === undefined ? "<eof>" : `0x${byte.toString(16).padStart(2, "0")}`;
}

function describeDifference(relativePath, left, right, offset) {
  const position = lineAndColumn(left, offset);
  const leftContext = hexContext(left, offset);
  const rightContext = hexContext(right, offset);
  return [
    `  file: out/${relativePath}`,
    `  byte offset: ${offset} (line ${position.line}, column ${position.column}) — ` +
      `a=${left.length}B b=${right.length}B`,
    `    a: ${hexByte(left, offset)}  ${leftContext.hex}`,
    `       ${" ".repeat(6)}${leftContext.ascii}`,
    `    b: ${hexByte(right, offset)}  ${rightContext.hex}`,
    `       ${" ".repeat(6)}${rightContext.ascii}`,
  ].join("\n");
}

async function compareTrees(left, right) {
  const leftSet = new Set(left.files);
  const rightSet = new Set(right.files);
  const missingInRight = left.files.filter((file) => !rightSet.has(file));
  const onlyInRight = right.files.filter((file) => !leftSet.has(file));
  const shared = left.files.filter((file) => rightSet.has(file));

  const differing = [];
  let firstAny = null;
  let firstRoute = null;
  for (const relativePath of shared) {
    const leftBytes = await readFile(path.join(left.outDir, relativePath));
    const rightBytes = await readFile(path.join(right.outDir, relativePath));
    const offset = firstByteDifference(leftBytes, rightBytes);
    if (offset === -1) continue;
    differing.push(relativePath);
    const entry = {
      relativePath,
      route: orderKey(relativePath, left.outDir),
      offset,
      detail: describeDifference(relativePath, leftBytes, rightBytes, offset),
    };
    if (!firstAny) firstAny = entry;
    // A page route is the most useful headline: RSC payload `.txt` files also
    // embed the stylesheet name and would otherwise win the sort order.
    if (!firstRoute && relativePath.endsWith(".html")) firstRoute = entry;
  }
  return { missingInRight, onlyInRight, shared, differing, firstAny, firstRoute };
}

async function compare(flags) {
  const aDir = path.resolve(requireFlag(flags, "a"));
  const bDir = path.resolve(requireFlag(flags, "b"));
  if (aDir === bDir) {
    throw new Error("csp-parity: --a and --b must be different emissions.");
  }
  if (flags.canonical !== undefined && flags.canonical !== "a" && flags.canonical !== "b") {
    throw new Error(
      `csp-parity: --canonical must be "a" or "b" (got ${JSON.stringify(flags.canonical)}).`,
    );
  }
  const canonicalSide = flags.canonical === "b" ? "b" : "a";
  const baselinePath = path.resolve(flags.baseline ?? projectPaths().hashFile);

  const a = await readEmission(aDir);
  const b = await readEmission(bDir);
  const canonical = canonicalSide === "a" ? a : b;
  const baseline = await loadCommittedManifest(baselinePath);
  const failures = [];

  // A comparison over an empty tree/manifest/union would pass vacuously. Refuse
  // before any check runs: an empty baseline, an empty emission or a missing
  // union is an invalid comparison, not a clean result.
  const baselineRoutes = Object.keys(baseline.routes ?? {});
  if (baselineRoutes.length === 0 || (baseline.union ?? []).length === 0) {
    throw new Error(
      `csp-parity: committed baseline ${baselinePath} has an empty route matrix or union — ` +
        "refusing a vacuous comparison.",
    );
  }
  for (const emission of [a, b]) {
    if (
      Object.keys(emission.manifest.routes ?? {}).length === 0 ||
      (emission.manifest.union ?? []).length === 0 ||
      emission.files.length === 0
    ) {
      throw new Error(
        `csp-parity: emission ${emission.platform.label} has an empty manifest/union/out tree — ` +
          "refusing a vacuous comparison.",
      );
    }
  }

  // 1. The comparison is only meaningful if both builds saw the same
  //    output-affecting environment; different env would be reported as
  //    "platform drift" when it is config drift.
  if (JSON.stringify(a.platform.env) !== JSON.stringify(b.platform.env)) {
    failures.push(
      `build environment differs between emissions — comparison is invalid\n` +
        `    a (${a.platform.label}): ${JSON.stringify(a.platform.env)}\n` +
        `    b (${b.platform.label}): ${JSON.stringify(b.platform.env)}`,
    );
  }
  for (const emission of [a, b]) {
    if (emission.platform.ci !== "true") {
      failures.push(
        `emission ${emission.platform.label} was not built with CI=true — it is not CI-equivalent`,
      );
    }
  }

  // 2. The frozen route matrix must not change on either side.
  const frozenRoutes = Object.keys(baseline.routes ?? {}).sort();
  for (const emission of [a, b]) {
    const routes = Object.keys(emission.manifest.routes ?? {}).sort();
    const missing = frozenRoutes.find((route) => !routes.includes(route));
    const added = routes.find((route) => !frozenRoutes.includes(route));
    if (missing || added) {
      failures.push(
        `frozen route matrix changed in ${emission.platform.label}: ` +
          `${missing ? `missing "${missing}"` : `unexpected "${added}"`} ` +
          `(frozen=${frozenRoutes.length} generated=${routes.length})`,
      );
    }
  }

  // 3. The canonical (deployed-platform) emission must reproduce the committed
  //    manifest exactly — not just cover it, not just share its union.
  const baselineUnion = baseline.union ?? [];
  const canonicalUnion = canonical.manifest.union ?? [];
  if (baselineUnion.length !== canonicalUnion.length) {
    failures.push(
      `union size differs for ${canonical.platform.label}: ` +
        `frozen=${baselineUnion.length} generated=${canonicalUnion.length}`,
    );
  } else {
    const index = baselineUnion.findIndex((token, i) => token !== canonicalUnion[i]);
    if (index !== -1) {
      failures.push(
        `union token ${index} differs for ${canonical.platform.label}:\n` +
          `    committed: ${baselineUnion[index]}\n` +
          `    generated: ${canonicalUnion[index]}`,
      );
    }
  }
  const firstRouteDiffering = frozenRoutes.find(
    (route) =>
      JSON.stringify(baseline.routes?.[route] ?? null) !==
      JSON.stringify(canonical.manifest.routes?.[route] ?? null),
  );
  if (firstRouteDiffering) {
    failures.push(
      `route "${firstRouteDiffering}" differs from the committed manifest for ` +
        `${canonical.platform.label}:\n` +
        `    committed: ${JSON.stringify(baseline.routes?.[firstRouteDiffering] ?? null)}\n` +
        `    generated: ${JSON.stringify(canonical.manifest.routes?.[firstRouteDiffering] ?? null)}`,
    );
  }

  // 4. The header that would actually be served must equal the frozen one.
  const frozenCsp = buildVercelCsp(baselineUnion, apiOriginFromEnv());
  const generatedCsp = buildVercelCsp(canonicalUnion, apiOriginFromEnv());
  if (frozenCsp !== generatedCsp) {
    failures.push(
      `CSP header would drift from the frozen policy:\n` +
        `    committed: ${frozenCsp}\n` +
        `    generated: ${generatedCsp}`,
    );
  }
  if (scriptSrcHasUnsafeInline(generatedCsp)) {
    failures.push("generated CSP contains script-src 'unsafe-inline'");
  }

  // 5. Byte-for-byte equality of the export trees.
  const trees = await compareTrees(a, b);
  const treeLabel =
    `a=${a.platform.label} (${a.platform.platform}) b=${b.platform.label} (${b.platform.platform})`;
  if (trees.missingInRight.length > 0 || trees.onlyInRight.length > 0) {
    const firstPathDiff =
      trees.missingInRight[0] ??
      trees.onlyInRight[0];
    failures.push(
      `export trees contain different files (${treeLabel}): ` +
        `${trees.missingInRight.length} only in a, ${trees.onlyInRight.length} only in b; ` +
        `first: ${firstPathDiff}`,
    );
  }
  if (trees.differing.length > 0) {
    const headline = trees.firstRoute ?? trees.firstAny;
    const cssNote =
      JSON.stringify(a.platform.cssChunks) === JSON.stringify(b.platform.cssChunks)
        ? ""
        : `\n  css chunks: a=${a.platform.cssChunks.join(",") || "(none)"} ` +
          `b=${b.platform.cssChunks.join(",") || "(none)"}`;
    const otherFirst =
      trees.firstAny && trees.firstAny.relativePath !== headline.relativePath
        ? `\n  first differing file of any type: out/${trees.firstAny.relativePath} ` +
          `at byte offset ${trees.firstAny.offset}`
        : "";
    failures.push(
      `export trees are not byte-identical (${trees.differing.length} of ` +
        `${trees.shared.length} common files differ; ${treeLabel})\n` +
        `  first differing route: ${headline.route}\n` +
        `${headline.detail}` +
        otherFirst +
        cssNote +
        `\n  differing routes/files: ${trees.differing
          .slice(0, 18)
          .map((file) => orderKey(file, a.outDir))
          .join(", ")}${trees.differing.length > 18 ? ", …" : ""}`,
    );
  }

  if (failures.length > 0) {
    throw new Error(
      `csp-parity: FAILED — ${failures.length} assertion(s)\n  - ${failures.join("\n  - ")}`,
    );
  }

  console.log(
    `csp-parity: OK — ${trees.shared.length} files byte-identical ` +
      `(${a.platform.label} vs ${b.platform.label}); frozen route matrix ` +
      `(${frozenRoutes.length} routes) intact; ${canonical.platform.label} manifest and ` +
      `CSP header equal the committed baseline (${baselineUnion.length} union hashes).`,
  );
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (command === "emit") {
    await emit(flags);
    return;
  }
  if (command === "compare") {
    await compare(flags);
    return;
  }
  throw new Error(USAGE);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
