import { readFileSync } from "node:fs";

const functionRoot = new URL("../supabase/functions/telemetry-ingest/", import.meta.url);
const sdkName = "@supabase/supabase-js";
const sdkVersion = "2.49.1";
const sdkPackage = `${sdkName}@${sdkVersion}`;
const sdkSpecifier = `npm:${sdkPackage}`;
const sdkModuleSpecifier = `npm:/${sdkPackage}`;
const sdkIntegrity = "sha512-lKaptKQB5/juEF5+jzmBeZlz69MdHZuxf+0f50NwhL+IE//m4ZnOeWlsKRjjsM0fVayZiQKqLvYdBn0RLkhGiQ==";
const npmRegistry = "https://registry.npmjs.org/";
const stdRelease = "https://deno.land/std@0.224.0/";
const stdAssert = `${stdRelease}assert/mod.ts`;
const nativeWebSocketPackages = /(?:^|_)(?:bufferutil|utf-8-validate|node-gyp-build)@/u;

function requirePin(condition, reason) {
  if (!condition) throw new Error(reason);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTestStdUrl(specifier) {
  const url = URL.parse(specifier);
  return url?.href === specifier && url.href.startsWith(stdRelease) &&
    !url.search && !url.hash;
}

function verifyLock(config, lock) {
  const imports = config.imports;
  requirePin(config.nodeModulesDir === "none" && config.lock === true &&
    Object.keys(config).length === 3 && isRecord(imports) &&
    Object.keys(imports).length === 3 && imports[sdkName] === sdkSpecifier &&
    imports["@supabase/functions-js"] === "jsr:@supabase/functions-js@2.4.5" &&
    imports["std/assert"] === stdAssert, "Unexpected telemetry Deno configuration or import pin");
  requirePin(lock.version === "5" && lock.specifiers?.[sdkSpecifier] === sdkVersion &&
    lock.npm?.[sdkPackage]?.integrity === sdkIntegrity, "Missing exact SDK resolution or registry digest");

  for (const [id, pkg] of Object.entries(lock.npm)) {
    requirePin(isRecord(pkg) && typeof pkg.integrity === "string" &&
      /^sha512-[A-Za-z0-9+/]{86}==$/u.test(pkg.integrity) &&
      !nativeWebSocketPackages.test(id) &&
      (pkg.scripts === undefined || pkg.scripts === false),
    `Invalid npm integrity, native addon, or lifecycle scripts: ${id}`);
    if (pkg.tarball !== undefined) {
      const url = URL.parse(pkg.tarball);
      requirePin(url?.origin === "https://registry.npmjs.org" &&
        !url.username && !url.password && !url.search && !url.hash &&
        url.pathname.endsWith(".tgz"), `Unexpected npm archive URL: ${id}`);
    }
  }

  // Only the existing handler tests use pinned HTTP modules.
  requirePin(isRecord(lock.remote) && Object.hasOwn(lock.remote, stdAssert),
    "Missing locked assertion library for the handler tests");
  for (const [url, digest] of Object.entries(lock.remote)) {
    requirePin(isTestStdUrl(url) && typeof digest === "string" &&
      /^[0-9a-f]{64}$/u.test(digest), "Unexpected HTTP module or digest in deno.lock");
  }
  for (const [from, to] of Object.entries(lock.redirects ?? {})) {
    requirePin(isTestStdUrl(from) && typeof to === "string" && isTestStdUrl(to),
      "Unexpected HTTP redirect in deno.lock");
  }
}

function verifyProductionGraph(graph, lock) {
  const index = new URL("index.ts", functionRoot).href;
  const handler = new URL("handler.ts", functionRoot).href;
  requirePin(graph.version === 1 && Array.isArray(graph.roots) &&
    graph.roots.length === 1 && graph.roots[0] === index &&
    Array.isArray(graph.modules) && isRecord(graph.npmPackages) &&
    Object.hasOwn(graph.npmPackages, sdkPackage), "Unexpected Deno production graph");

  const redirects = graph.redirects === undefined ? {} : graph.redirects;
  const modules = new Map(graph.modules.map((graphModule) => [graphModule.specifier, graphModule]));
  requirePin(isRecord(redirects) && modules.size === graph.modules.length &&
    !Object.hasOwn(redirects, index) && !Object.hasOwn(redirects, handler),
  "Unexpected production module or redirect table");
  const entry = modules.get(index);
  const handlerModule = modules.get(handler);
  const imports = entry?.dependencies;
  requirePin(entry?.kind === "esm" && handlerModule?.kind === "esm" &&
    (handlerModule.dependencies?.length ?? 0) === 0 &&
    Array.isArray(imports) && imports.length === 2 &&
    imports.some((item) => item.specifier === "./handler.ts" && item.code?.specifier === handler),
  "Unexpected effective imports in the telemetry entrypoint or handler");
  const sdkRequest = imports.find((item) => item.specifier === sdkName)?.code?.specifier;
  requirePin(sdkRequest === sdkSpecifier || sdkRequest === sdkModuleSpecifier,
    "Missing exact resolved npm request for the SDK import alias");
  const sdkModule = resolveNpmModule(sdkRequest, redirects, modules);
  requirePin(sdkModule?.specifier === sdkModuleSpecifier && sdkModule.kind === "npm" &&
    sdkModule.npmPackage === sdkPackage, "SDK alias did not resolve to the pinned npm module");

  for (const graphModule of graph.modules) {
    if (graphModule.specifier === index || graphModule.specifier === handler) continue;
    requirePin(graphModule.kind === "npm" && Object.hasOwn(graph.npmPackages, graphModule.npmPackage),
      "Unexpected non-npm module in the production graph");
  }
  for (const [id, pkg] of Object.entries(graph.npmPackages)) {
    requirePin(pkg.registryUrl === npmRegistry && Object.hasOwn(lock.npm, id),
      `Production npm package not accounted for by the registry lock: ${id}`);
  }
}

function resolveNpmModule(specifier, redirects, modules) {
  // Deno annotates the resolved module with npmPackage. Bare aliases carry the
  // import map result in code.specifier, which may precede an npm graph redirect.
  const visited = new Set();
  for (let hops = 0; hops <= 8; hops++) {
    if (typeof specifier !== "string" || !specifier.startsWith("npm:") ||
      visited.has(specifier)) return undefined;
    if (!Object.hasOwn(redirects, specifier)) return modules.get(specifier);
    visited.add(specifier);
    specifier = redirects[specifier];
  }
  return undefined;
}

try {
  const mode = process.argv.slice(2);
  requirePin(mode.length === 0 || (mode.length === 1 && mode[0] === "--resolved-graph"),
    "Expected no options or --resolved-graph");
  const config = JSON.parse(readFileSync(new URL("deno.json", functionRoot), "utf8"));
  const lock = JSON.parse(readFileSync(new URL("deno.lock", functionRoot), "utf8"));
  verifyLock(config, lock);
  if (mode.length) verifyProductionGraph(JSON.parse(readFileSync(0, "utf8")), lock);
  console.log(`check-telemetry-ingest-pins: ${mode.length ? "resolved production imports" : "config and registry lock"} verified`);
} catch (error) {
  console.error(`check-telemetry-ingest-pins: ${error.message}`);
  process.exitCode = 1;
}
