import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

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
const nativeWebSocketReference = /(?:^|[:_/])(?:bufferutil|utf-8-validate|node-gyp-build)(?:@|\/|$)/u;

const expectedNpmIntegrities = Object.freeze({
  "@supabase/auth-js@2.68.0": "sha512-odG7nb7aOmZPUXk6SwL2JchSsn36Ppx11i2yWMIc/meUO2B2HK9YwZHPK06utD9Ql9ke7JKDbwGin/8prHKxxQ==",
  "@supabase/functions-js@2.4.4": "sha512-WL2p6r4AXNGwop7iwvul2BvOtuJ1YQy8EbOd0dhG1oN1q8el/BIRSFCFnWAMM/vJJlHWLi4ad22sKbKr9mvjoA==",
  "@supabase/node-fetch@2.6.15": "sha512-1ibVeYUacxWYi9i0cf5efil6adJ9WRyZBLivgjs+AUpewx1F3xPi7gLgaASI2SmIQxPoCEjAsLAzKPgMJVgOUQ==",
  "@supabase/postgrest-js@1.19.2": "sha512-MXRbk4wpwhWl9IN6rIY1mR8uZCCG4MZAEji942ve6nMwIqnBgBnZhZlON6zTTs6fgveMnoCILpZv1+K91jN+ow==",
  "@supabase/realtime-js@2.11.2": "sha512-u/XeuL2Y0QEhXSoIPZZwR6wMXgB+RQbJzG9VErA3VghVt7uRfSVsjeqd7m5GhX3JR6dM/WRmLbVR8URpDWG4+w==",
  "@supabase/storage-js@2.7.1": "sha512-asYHcyDR1fKqrMpytAS1zjyEfvxuOIp1CIXX7ji4lHHcJKqyk+sLl/Vxgm4sN6u8zvuUtae9e4kDxQP2qrwWBA==",
  "@supabase/supabase-js@2.49.1": sdkIntegrity,
  "@types/node@26.6.12": "sha512-h66s0eBOU3ft10iH445vz5xkINr7pxStqYUwrKDsTPlSFX8cpr95NvPL7//EXRZSWHAS5lhQMp+sRWO5a3teXg==",
  "@types/phoenix@1.6.8": "sha512-8uBiGk2kDk+e0/9eq8CWuDG5VLrS50roV4doR3xn21/EL8olbWSi2TBNa/CFJS00VLOuawH/UGQQsn+2W8tNrA==",
  "@types/ws@8.18.2": "sha512-67MQl+fpWKVTT1NYdnmo3U4sc/xPo/zQBncVnI74qmQa0z/b+1g6iYqNmGCPbxO+zz2aklb08a0oHfegiVd0/w==",
  "tr46@0.0.3": "sha512-N3WMsuqV66lT30CrXNbEjx4GEwlow3v6rr4mCcv6prnfwhS01rkgyFdjPNBYd9br7LpXV1+Emh01fHnq2Gdgrw==",
  "undici-types@8.9.0": "sha512-KTDyRTYX8sWmKXAikPHHSyc63CRPETMctyjKFupcC6OBLXT3xsN0e9aF7m+mIXutFWpUXuedtowG7iLOzp0kQg==",
  "webidl-conversions@3.0.1": "sha512-2JAn3z8AR6rjK8Sm8orRC0h/bcl/DqL7tRPdGZ4I1CjdF+EaMLmYxBHyXuKL849eucPFhvBoxMsflfOb8kxaeQ==",
  "whatwg-url@5.0.0": "sha512-saE57nupxk6v3HY35+jzBwYa0rKSy0XR8JSxZPwgLr7ys0IBzhGviA1/TUGJLmSVqs8pb9AnvICXEuOHLprYTw==",
  "ws@8.23.2": "sha512-k8Zc7HsqpROHbKpQHKLrwhmxCjtQjinQaM0+9KTmMvwl+kKvLKS3DZWvJYcBVcc1bRX0lo9T0zgVwmmclQ9V7g==",
});
const expectedNpmPackageIds = Object.freeze(Object.keys(expectedNpmIntegrities));
const expectedNpmDependencies = Object.freeze({
  "@supabase/auth-js@2.68.0": Object.freeze(["@supabase/node-fetch@2.6.15"]),
  "@supabase/functions-js@2.4.4": Object.freeze(["@supabase/node-fetch@2.6.15"]),
  "@supabase/node-fetch@2.6.15": Object.freeze(["whatwg-url@5.0.0"]),
  "@supabase/postgrest-js@1.19.2": Object.freeze(["@supabase/node-fetch@2.6.15"]),
  "@supabase/realtime-js@2.11.2": Object.freeze([
    "@supabase/node-fetch@2.6.15",
    "@types/phoenix@1.6.8",
    "@types/ws@8.18.2",
    "ws@8.23.2",
  ]),
  "@supabase/storage-js@2.7.1": Object.freeze(["@supabase/node-fetch@2.6.15"]),
  "@supabase/supabase-js@2.49.1": Object.freeze([
    "@supabase/auth-js@2.68.0",
    "@supabase/functions-js@2.4.4",
    "@supabase/node-fetch@2.6.15",
    "@supabase/postgrest-js@1.19.2",
    "@supabase/realtime-js@2.11.2",
    "@supabase/storage-js@2.7.1",
  ]),
  "@types/node@26.6.12": Object.freeze(["undici-types@8.9.0"]),
  "@types/phoenix@1.6.8": Object.freeze([]),
  "@types/ws@8.18.2": Object.freeze(["@types/node@26.6.12"]),
  "tr46@0.0.3": Object.freeze([]),
  "undici-types@8.9.0": Object.freeze([]),
  "webidl-conversions@3.0.1": Object.freeze([]),
  "whatwg-url@5.0.0": Object.freeze(["tr46@0.0.3", "webidl-conversions@3.0.1"]),
  "ws@8.23.2": Object.freeze([]),
});
const expectedNpmPackageFields = Object.freeze([
  "name",
  "version",
  "dependencies",
  "registryUrl",
  "localPath",
]);

const expectedRemoteDigests = Object.freeze({
  "https://deno.land/std@0.224.0/assert/_constants.ts": "a271e8ef5a573f1df8e822a6eb9d09df064ad66a4390f21b3e31f820a38e0975",
  "https://deno.land/std@0.224.0/assert/assert.ts": "09d30564c09de846855b7b071e62b5974b001bb72a4b797958fe0660e7849834",
  "https://deno.land/std@0.224.0/assert/assert_almost_equals.ts": "9e416114322012c9a21fa68e187637ce2d7df25bcbdbfd957cd639e65d3cf293",
  "https://deno.land/std@0.224.0/assert/assert_array_includes.ts": "14c5094471bc8e4a7895fc6aa5a184300d8a1879606574cb1cd715ef36a4a3c7",
  "https://deno.land/std@0.224.0/assert/assert_equals.ts": "3bbca947d85b9d374a108687b1a8ba3785a7850436b5a8930d81f34a32cb8c74",
  "https://deno.land/std@0.224.0/assert/assert_exists.ts": "43420cf7f956748ae6ed1230646567b3593cb7a36c5a5327269279c870c5ddfd",
  "https://deno.land/std@0.224.0/assert/assert_false.ts": "3e9be8e33275db00d952e9acb0cd29481a44fa0a4af6d37239ff58d79e8edeff",
  "https://deno.land/std@0.224.0/assert/assert_greater.ts": "5e57b201fd51b64ced36c828e3dfd773412c1a6120c1a5a99066c9b261974e46",
  "https://deno.land/std@0.224.0/assert/assert_greater_or_equal.ts": "9870030f997a08361b6f63400273c2fb1856f5db86c0c3852aab2a002e425c5b",
  "https://deno.land/std@0.224.0/assert/assert_instance_of.ts": "e22343c1fdcacfaea8f37784ad782683ec1cf599ae9b1b618954e9c22f376f2c",
  "https://deno.land/std@0.224.0/assert/assert_is_error.ts": "f856b3bc978a7aa6a601f3fec6603491ab6255118afa6baa84b04426dd3cc491",
  "https://deno.land/std@0.224.0/assert/assert_less.ts": "60b61e13a1982865a72726a5fa86c24fad7eb27c3c08b13883fb68882b307f68",
  "https://deno.land/std@0.224.0/assert/assert_less_or_equal.ts": "d2c84e17faba4afe085e6c9123a63395accf4f9e00150db899c46e67420e0ec3",
  "https://deno.land/std@0.224.0/assert/assert_match.ts": "ace1710dd3b2811c391946954234b5da910c5665aed817943d086d4d4871a8b7",
  "https://deno.land/std@0.224.0/assert/assert_not_equals.ts": "78d45dd46133d76ce624b2c6c09392f6110f0df9b73f911d20208a68dee2ef29",
  "https://deno.land/std@0.224.0/assert/assert_not_instance_of.ts": "3434a669b4d20cdcc5359779301a0588f941ffdc2ad68803c31eabdb4890cf7a",
  "https://deno.land/std@0.224.0/assert/assert_not_match.ts": "df30417240aa2d35b1ea44df7e541991348a063d9ee823430e0b58079a72242a",
  "https://deno.land/std@0.224.0/assert/assert_not_strict_equals.ts": "37f73880bd672709373d6dc2c5f148691119bed161f3020fff3548a0496f71b8",
  "https://deno.land/std@0.224.0/assert/assert_object_match.ts": "411450fd194fdaabc0089ae68f916b545a49d7b7e6d0026e84a54c9e7eed2693",
  "https://deno.land/std@0.224.0/assert/assert_rejects.ts": "4bee1d6d565a5b623146a14668da8f9eb1f026a4f338bbf92b37e43e0aa53c31",
  "https://deno.land/std@0.224.0/assert/assert_strict_equals.ts": "b4f45f0fd2e54d9029171876bd0b42dd9ed0efd8f853ab92a3f50127acfa54f5",
  "https://deno.land/std@0.224.0/assert/assert_string_includes.ts": "496b9ecad84deab72c8718735373feb6cdaa071eb91a98206f6f3cb4285e71b8",
  "https://deno.land/std@0.224.0/assert/assert_throws.ts": "c6508b2879d465898dab2798009299867e67c570d7d34c90a2d235e4553906eb",
  "https://deno.land/std@0.224.0/assert/assertion_error.ts": "ba8752bd27ebc51f723702fac2f54d3e94447598f54264a6653d6413738a8917",
  "https://deno.land/std@0.224.0/assert/equal.ts": "bddf07bb5fc718e10bb72d5dc2c36c1ce5a8bdd3b647069b6319e07af181ac47",
  "https://deno.land/std@0.224.0/assert/fail.ts": "0eba674ffb47dff083f02ced76d5130460bff1a9a68c6514ebe0cdea4abadb68",
  "https://deno.land/std@0.224.0/assert/mod.ts": "48b8cb8a619ea0b7958ad7ee9376500fe902284bb36f0e32c598c3dc34cbd6f3",
  "https://deno.land/std@0.224.0/assert/unimplemented.ts": "8c55a5793e9147b4f1ef68cd66496b7d5ba7a9e7ca30c6da070c1a58da723d73",
  "https://deno.land/std@0.224.0/assert/unreachable.ts": "5ae3dbf63ef988615b93eb08d395dda771c96546565f9e521ed86f6510c29e19",
  "https://deno.land/std@0.224.0/fmt/colors.ts": "508563c0659dd7198ba4bbf87e97f654af3c34eb56ba790260f252ad8012e1c5",
  "https://deno.land/std@0.224.0/internal/diff.ts": "6234a4b493ebe65dc67a18a0eb97ef683626a1166a1906232ce186ae9f65f4e6",
  "https://deno.land/std@0.224.0/internal/format.ts": "0a98ee226fd3d43450245b1844b47003419d34d210fa989900861c79820d21c2",
  "https://deno.land/std@0.224.0/internal/mod.ts": "534125398c8e7426183e12dc255bb635d94e06d0f93c60a297723abe69d3b22e",
});
const expectedRemoteUrls = Object.freeze(Object.keys(expectedRemoteDigests));
const expectedLockKeys = Object.freeze(["version", "specifiers", "npm", "remote", "workspace"]);
const expectedWorkspaceDependencies = Object.freeze([
  "jsr:@supabase/functions-js@2.4.5",
  "npm:@supabase/supabase-js@2.49.1",
]);

function requirePin(condition, reason) {
  if (!condition) throw new Error(reason);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(record, expectedKeys) {
  if (!isRecord(record)) return false;
  const keys = Object.keys(record);
  return keys.length === expectedKeys.length &&
    expectedKeys.every((key) => Object.hasOwn(record, key));
}

function mentionsNativeWebSocketPackage(value) {
  if (typeof value === "string") return nativeWebSocketReference.test(value);
  if (Array.isArray(value)) return value.some(mentionsNativeWebSocketPackage);
  if (isRecord(value)) {
    return Object.entries(value).some(([key, entry]) =>
      mentionsNativeWebSocketPackage(key) || mentionsNativeWebSocketPackage(entry));
  }
  return false;
}

function isTestStdUrl(specifier) {
  const url = URL.parse(specifier);
  return url?.href === specifier && url.href.startsWith(stdRelease) &&
    !url.search && !url.hash;
}

function isExpectedNpmRedirect(from, to) {
  if (typeof from !== "string" || typeof to !== "string" ||
    !from.startsWith("npm:") || from.startsWith("npm:/")) return false;
  const id = from.slice("npm:".length);
  return expectedNpmPackageIds.includes(id) && to === `npm:/${id}`;
}

export function verifyLock(config, lock) {
  const imports = isRecord(config) ? config.imports : undefined;
  requirePin(isRecord(config) && config.nodeModulesDir === "none" && config.lock === true &&
    hasExactKeys(config, ["imports", "lock", "nodeModulesDir"]) && isRecord(imports) &&
    hasExactKeys(imports, [sdkName, "@supabase/functions-js", "std/assert"]) &&
    imports[sdkName] === sdkSpecifier &&
    imports["@supabase/functions-js"] === "jsr:@supabase/functions-js@2.4.5" &&
    imports["std/assert"] === stdAssert, "Unexpected telemetry Deno configuration or import pin");
  requirePin(isRecord(lock) && lock.version === "5" &&
    hasExactKeys(lock.specifiers, [sdkSpecifier]) &&
    lock.specifiers[sdkSpecifier] === sdkVersion &&
    isRecord(lock.npm) && lock.npm[sdkPackage]?.integrity === sdkIntegrity,
  "Missing exact SDK resolution or registry digest");
  requirePin(hasExactKeys(lock, expectedLockKeys),
    "Unexpected redirect or top-level entry in deno.lock");
  requirePin(hasExactKeys(lock.npm, expectedNpmPackageIds) &&
    isRecord(lock.workspace) &&
    hasExactKeys(lock.workspace, ["dependencies"]) &&
    Array.isArray(lock.workspace.dependencies) &&
    lock.workspace.dependencies.length === expectedWorkspaceDependencies.length &&
    expectedWorkspaceDependencies.every((dependency) => lock.workspace.dependencies.includes(dependency)),
  "Unexpected or missing npm or workspace package in deno.lock");

  for (const [id, pkg] of Object.entries(lock.npm)) {
    requirePin(isRecord(pkg) && pkg.integrity === expectedNpmIntegrities[id] &&
      typeof pkg.integrity === "string" &&
      /^sha512-[A-Za-z0-9+/]{86}==$/u.test(pkg.integrity) &&
      !nativeWebSocketPackages.test(id) &&
      !mentionsNativeWebSocketPackage(pkg) &&
      (pkg.scripts === undefined || pkg.scripts === false),
    `Invalid or unpinned npm integrity, native addon, or lifecycle scripts: ${id}`);
    if (pkg.tarball !== undefined) {
      const url = URL.parse(pkg.tarball);
      requirePin(url?.origin === "https://registry.npmjs.org" &&
        !url.username && !url.password && !url.search && !url.hash &&
        url.pathname.endsWith(".tgz"), `Unexpected npm archive URL: ${id}`);
    }

    // Deno 2.9.3 records lock npm edges as bare package names (one resolved
    // version per package). Leaves may omit dependencies or carry an empty array.
    const expectedDependencies = expectedNpmDependencies[id].map(
      (dependency) => splitNpmPackageId(dependency).name,
    );
    if (expectedDependencies.length === 0 && pkg.dependencies === undefined) continue;
    requirePin(Array.isArray(pkg.dependencies) &&
      pkg.dependencies.every((dependency) => typeof dependency === "string") &&
      new Set(pkg.dependencies).size === pkg.dependencies.length &&
      pkg.dependencies.length === expectedDependencies.length &&
      expectedDependencies.every((dependency) => pkg.dependencies.includes(dependency)),
    `Invalid npm dependency edges in deno.lock: ${id}`);
  }

  // Only the exact pinned assertion-library modules used by handler tests may be remote.
  requirePin(isRecord(lock.remote) && hasExactKeys(lock.remote, expectedRemoteUrls),
    "Unexpected HTTP module or digest in deno.lock");
  for (const [url, digest] of Object.entries(lock.remote)) {
    requirePin(isTestStdUrl(url) && typeof digest === "string" &&
      /^[0-9a-f]{64}$/u.test(digest) && digest === expectedRemoteDigests[url],
    "Unexpected or mutated HTTP module or digest in deno.lock");
  }
}

function splitNpmPackageId(id) {
  const separator = id.lastIndexOf("@");
  return { name: id.slice(0, separator), version: id.slice(separator + 1) };
}

function isGraphDependency(dependency) {
  return isRecord(dependency) && typeof dependency.specifier === "string" &&
    isRecord(dependency.code) && typeof dependency.code.specifier === "string";
}

function hasNoDependencies(graphModule) {
  return graphModule.dependencies === undefined ||
    (Array.isArray(graphModule.dependencies) && graphModule.dependencies.length === 0);
}

export function verifyProductionGraph(graph, lock) {
  const index = new URL("index.ts", functionRoot).href;
  const handler = new URL("handler.ts", functionRoot).href;
  // Deno's resolved info graph lists only the entrypoint, the local handler,
  // and the one SDK npm module; transitive packages live in npmPackages.
  const expectedModuleSpecifiers = new Set([
    index,
    handler,
    sdkModuleSpecifier,
  ]);
  requirePin(isRecord(graph) && graph.version === 1 && Array.isArray(graph.roots) &&
    graph.roots.length === 1 && graph.roots[0] === index &&
    Array.isArray(graph.modules) && isRecord(graph.npmPackages) &&
    Object.hasOwn(graph.npmPackages, sdkPackage), "Unexpected Deno production graph");

  const redirects = graph.redirects === undefined ? {} : graph.redirects;
  const modules = new Map(graph.modules.map((graphModule) => [graphModule?.specifier, graphModule]));
  requirePin(modules.size === graph.modules.length &&
    modules.size === expectedModuleSpecifiers.size &&
    [...modules.keys()].every((specifier) => expectedModuleSpecifiers.has(specifier)),
  "Unexpected production module or redirect table");
  requirePin(isRecord(redirects), "Unexpected production redirect table in Deno graph");
  for (const [from, to] of Object.entries(redirects)) {
    requirePin(isExpectedNpmRedirect(from, to),
      `Unexpected production redirect in Deno graph: ${from}`);
  }
  requirePin(hasExactKeys(redirects, [sdkSpecifier]) &&
    redirects[sdkSpecifier] === sdkModuleSpecifier,
  "Unexpected production redirect table in Deno graph");

  const entry = modules.get(index);
  const handlerModule = modules.get(handler);
  const imports = entry?.dependencies;
  requirePin(entry?.kind === "esm" && handlerModule?.kind === "esm" &&
    hasNoDependencies(handlerModule) &&
    Array.isArray(imports) && imports.length === 2 &&
    imports.every(isGraphDependency) &&
    imports.filter((item) => item.specifier === "./handler.ts" &&
      item.code.specifier === handler).length === 1,
  "Unexpected effective imports in the telemetry entrypoint or handler");
  const sdkRequest = imports.find((item) => item.specifier === sdkName)?.code?.specifier;
  requirePin(sdkRequest === sdkSpecifier || sdkRequest === sdkModuleSpecifier,
    "Missing exact resolved npm request for the SDK import alias");
  const sdkModule = resolveNpmModule(sdkRequest, redirects, modules);
  requirePin(sdkModule?.specifier === sdkModuleSpecifier && sdkModule.kind === "npm" &&
    sdkModule.npmPackage === sdkPackage, "SDK alias did not resolve to the pinned npm module");
  requirePin(hasNoDependencies(sdkModule),
    "Unexpected dependencies on the pinned SDK module in the production graph");
  requirePin(!mentionsNativeWebSocketPackage(sdkModule),
    `Unexpected native WebSocket addon in the production graph: ${sdkPackage}`);

  requirePin(hasExactKeys(graph.npmPackages, expectedNpmPackageIds),
    "Unexpected npm package set in the production graph");
  for (const [id, pkg] of Object.entries(graph.npmPackages)) {
    requirePin(isRecord(pkg) && pkg.registryUrl === npmRegistry &&
      isRecord(lock) && isRecord(lock.npm) && Object.hasOwn(lock.npm, id),
    `Production npm package not accounted for by the registry lock: ${id}`);
    requirePin(!nativeWebSocketPackages.test(id) && !mentionsNativeWebSocketPackage(pkg),
      `Unexpected native WebSocket addon in the production graph: ${id}`);
    const expectedDependencies = expectedNpmDependencies[id];
    const { name, version } = splitNpmPackageId(id);
    requirePin(hasExactKeys(pkg, expectedNpmPackageFields) &&
      pkg.name === name && pkg.version === version &&
      typeof pkg.localPath === "string" && pkg.localPath.length > 0 &&
      Array.isArray(pkg.dependencies) &&
      pkg.dependencies.length === expectedDependencies.length &&
      expectedDependencies.every((dependency) => pkg.dependencies.includes(dependency)),
    `Production npm package does not match the pinned dependency graph: ${id}`);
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

async function readStdinUtf8() {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let input = "";
  for await (const chunk of process.stdin) {
    input += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
  }
  return input + decoder.decode();
}

async function main() {
  try {
    const mode = process.argv.slice(2);
    requirePin(mode.length === 0 || (mode.length === 1 && mode[0] === "--resolved-graph"),
      "Expected no options or --resolved-graph");
    const config = JSON.parse(readFileSync(new URL("deno.json", functionRoot), "utf8"));
    const lock = JSON.parse(readFileSync(new URL("deno.lock", functionRoot), "utf8"));
    verifyLock(config, lock);
    if (mode.length) verifyProductionGraph(JSON.parse(await readStdinUtf8()), lock);
    console.log(`check-telemetry-ingest-pins: ${mode.length ? "resolved production imports" : "config and registry lock"} verified`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`check-telemetry-ingest-pins: ${message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
