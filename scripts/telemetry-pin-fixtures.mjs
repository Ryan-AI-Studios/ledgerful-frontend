import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { verifyLock, verifyProductionGraph } from "./check-telemetry-ingest-pins.mjs";

const functionRoot = new URL("../supabase/functions/telemetry-ingest/", import.meta.url);
const config = JSON.parse(readFileSync(new URL("deno.json", functionRoot), "utf8"));
const lock = JSON.parse(readFileSync(new URL("deno.lock", functionRoot), "utf8"));
const index = new URL("index.ts", functionRoot).href;
const handler = new URL("handler.ts", functionRoot).href;
const sdkName = "@supabase/supabase-js";
const sdkVersion = "2.49.1";
const sdkPackage = `${sdkName}@${sdkVersion}`;
const sdkRequest = `npm:${sdkPackage}`;
const sdkModule = `npm:/${sdkPackage}`;
const npmRegistry = "https://registry.npmjs.org/";
const validIntegrity = `sha512-${"A".repeat(86)}==`;
const fixtureWorkspace = "/workspace";

const expectedGraphDependencies = {
  "@supabase/auth-js@2.68.0": ["@supabase/node-fetch@2.6.15"],
  "@supabase/functions-js@2.4.4": ["@supabase/node-fetch@2.6.15"],
  "@supabase/node-fetch@2.6.15": ["whatwg-url@5.0.0"],
  "@supabase/postgrest-js@1.19.2": ["@supabase/node-fetch@2.6.15"],
  "@supabase/realtime-js@2.11.2": [
    "@supabase/node-fetch@2.6.15",
    "@types/phoenix@1.6.8",
    "@types/ws@8.18.2",
    "ws@8.23.2",
  ],
  "@supabase/storage-js@2.7.1": ["@supabase/node-fetch@2.6.15"],
  "@supabase/supabase-js@2.49.1": [
    "@supabase/auth-js@2.68.0",
    "@supabase/functions-js@2.4.4",
    "@supabase/node-fetch@2.6.15",
    "@supabase/postgrest-js@1.19.2",
    "@supabase/realtime-js@2.11.2",
    "@supabase/storage-js@2.7.1",
  ],
  "@types/node@26.6.12": ["undici-types@8.9.0"],
  "@types/phoenix@1.6.8": [],
  "@types/ws@8.18.2": ["@types/node@26.6.12"],
  "tr46@0.0.3": [],
  "undici-types@8.9.0": [],
  "webidl-conversions@3.0.1": [],
  "whatwg-url@5.0.0": ["tr46@0.0.3", "webidl-conversions@3.0.1"],
  "ws@8.23.2": [],
};

function splitNpmPackageId(id) {
  const separator = id.lastIndexOf("@");
  return { name: id.slice(0, separator), version: id.slice(separator + 1) };
}

function npmPackageRecord(id) {
  const { name, version } = splitNpmPackageId(id);
  return {
    name,
    version,
    dependencies: [...expectedGraphDependencies[id]],
    registryUrl: npmRegistry,
    localPath: `${fixtureWorkspace}/.deno/npm/registry.npmjs.org/${name}/${version}`,
  };
}

function expectedGraph() {
  const localRoot = `${fixtureWorkspace}/supabase/functions/telemetry-ingest`;
  return {
    version: 1,
    roots: [index],
    modules: [
      {
        kind: "esm",
        local: `${localRoot}/handler.ts`,
        size: 19026,
        mediaType: "TypeScript",
        specifier: handler,
      },
      {
        kind: "esm",
        dependencies: [
          {
            specifier: sdkName,
            code: {
              specifier: sdkRequest,
              span: { start: { line: 5, character: 29 }, end: { line: 5, character: 52 } },
            },
          },
          {
            specifier: "./handler.ts",
            code: {
              specifier: handler,
              span: { start: { line: 10, character: 7 }, end: { line: 10, character: 21 } },
            },
          },
        ],
        local: `${localRoot}/index.ts`,
        size: 1595,
        mediaType: "TypeScript",
        specifier: index,
      },
      {
        kind: "npm",
        specifier: sdkModule,
        npmPackage: sdkPackage,
      },
    ],
    redirects: {
      [sdkRequest]: sdkModule,
    },
    npmPackages: Object.fromEntries(
      Object.keys(expectedGraphDependencies).map((id) => [id, npmPackageRecord(id)]),
    ),
  };
}

function copy(value) {
  return structuredClone(value);
}

function moduleFor(graph, specifier) {
  return graph.modules.find((graphModule) => graphModule.specifier === specifier);
}

test("accepts the public config and lock plus the resolved production graph shape emitted by Deno", () => {
  const graph = expectedGraph();
  assert.equal(graph.modules.length, 3);
  assert.equal(Object.keys(graph.npmPackages).length, 15);
  assert.doesNotThrow(() => verifyLock(config, lock));
  assert.doesNotThrow(() => verifyProductionGraph(graph, lock));
});

test("rejects unexpected production redirects and any lock redirect", () => {
  const external = expectedGraph();
  external.redirects["https://example.invalid/from.ts"] = "https://example.invalid/to.ts";
  assert.throws(() => verifyProductionGraph(external, lock), /Unexpected production redirect/);

  const retargeted = expectedGraph();
  retargeted.redirects[sdkRequest] = "npm:/@supabase/auth-js@2.68.0";
  assert.throws(() => verifyProductionGraph(retargeted, lock), /Unexpected production redirect/);

  const entryRedirect = expectedGraph();
  entryRedirect.redirects[index] = handler;
  assert.throws(() => verifyProductionGraph(entryRedirect, lock), /Unexpected production redirect/);

  const extraNpmRedirect = expectedGraph();
  extraNpmRedirect.redirects["npm:@supabase/auth-js@2.68.0"] = "npm:/@supabase/auth-js@2.68.0";
  assert.throws(() => verifyProductionGraph(extraNpmRedirect, lock), /Unexpected production redirect/);

  const missingRedirect = expectedGraph();
  delete missingRedirect.redirects[sdkRequest];
  assert.throws(() => verifyProductionGraph(missingRedirect, lock), /Unexpected production redirect/);

  const missingRedirectTable = expectedGraph();
  delete missingRedirectTable.redirects;
  assert.throws(() => verifyProductionGraph(missingRedirectTable, lock), /Unexpected production redirect/);

  const redirectedLock = copy(lock);
  redirectedLock.redirects = {
    "https://deno.land/std@0.224.0/assert/mod.ts": "https://deno.land/std@0.224.0/assert/assert.ts",
  };
  assert.throws(() => verifyLock(config, redirectedLock), /Unexpected redirect or top-level entry/);
});

test("rejects packages resolved from another registry", () => {
  const alternateRegistryGraph = expectedGraph();
  alternateRegistryGraph.npmPackages["@supabase/auth-js@2.68.0"].registryUrl = "https://registry.npmmirror.com/";
  assert.throws(() => verifyProductionGraph(alternateRegistryGraph, lock), /not accounted for by the registry lock/);

  const alternateArchiveLock = copy(lock);
  alternateArchiveLock.npm["ws@8.23.2"].tarball = "https://registry.npmmirror.com/ws/-/ws-8.23.2.tgz";
  assert.throws(() => verifyLock(config, alternateArchiveLock), /Unexpected npm archive URL/);
});

test("rejects an alternate SDK version or alternate package", () => {
  const alternateConfig = copy(config);
  alternateConfig.imports["@supabase/supabase-js"] = "npm:@supabase/supabase-js@2.50.0";
  assert.throws(() => verifyLock(alternateConfig, lock), /Unexpected telemetry Deno configuration/);

  const alternateVersion = expectedGraph();
  const sdkModuleEntry = moduleFor(alternateVersion, sdkModule);
  sdkModuleEntry.specifier = "npm:/@supabase/supabase-js@2.50.0";
  sdkModuleEntry.npmPackage = "@supabase/supabase-js@2.50.0";
  alternateVersion.redirects[sdkRequest] = "npm:/@supabase/supabase-js@2.50.0";
  delete alternateVersion.npmPackages[sdkPackage];
  alternateVersion.npmPackages["@supabase/supabase-js@2.50.0"] = { registryUrl: npmRegistry, dependencies: [] };
  assert.throws(() => verifyProductionGraph(alternateVersion, lock), /Unexpected Deno production graph/);

  const alternateRequest = expectedGraph();
  moduleFor(alternateRequest, index).dependencies.find((item) => item.specifier === sdkName).code.specifier =
    "npm:@supabase/ssr@0.5.2";
  assert.throws(() => verifyProductionGraph(alternateRequest, lock), /Missing exact resolved npm request/);

  const alternateModulePackage = expectedGraph();
  moduleFor(alternateModulePackage, sdkModule).npmPackage = "@supabase/ssr@0.5.2";
  assert.throws(() => verifyProductionGraph(alternateModulePackage, lock), /SDK alias did not resolve to the pinned npm module/);

  const alternateModuleSpecifier = expectedGraph();
  moduleFor(alternateModuleSpecifier, sdkModule).specifier = "npm:/@supabase/supabase-js@2.50.0";
  assert.throws(() => verifyProductionGraph(alternateModuleSpecifier, lock), /Unexpected production module/);
});

test("rejects missing or mutated integrity for every pinned npm package", () => {
  for (const id of Object.keys(lock.npm)) {
    const missing = copy(lock);
    delete missing.npm[id].integrity;
    assert.throws(() => verifyLock(config, missing), /integrity|Missing exact SDK/i, `missing integrity: ${id}`);

    const mutated = copy(lock);
    mutated.npm[id].integrity = validIntegrity;
    assert.throws(() => verifyLock(config, mutated), /integrity|Missing exact SDK/i, `mutated integrity: ${id}`);
  }
});

test("rejects extra graph modules, packages, roots, and lock packages", () => {
  const extraModule = expectedGraph();
  extraModule.modules.push({
    kind: "npm",
    specifier: `${sdkModule}/extra`,
    npmPackage: sdkPackage,
    dependencies: [],
  });
  assert.throws(() => verifyProductionGraph(extraModule, lock), /Unexpected production module/);

  const extraPinnedModule = expectedGraph();
  extraPinnedModule.modules.push({
    kind: "npm",
    specifier: "npm:/@supabase/auth-js@2.68.0",
    npmPackage: "@supabase/auth-js@2.68.0",
  });
  assert.throws(() => verifyProductionGraph(extraPinnedModule, lock), /Unexpected production module/);

  const extraLocalModule = expectedGraph();
  extraLocalModule.modules.push({
    kind: "esm",
    specifier: new URL("extra.ts", functionRoot).href,
  });
  assert.throws(() => verifyProductionGraph(extraLocalModule, lock), /Unexpected production module/);

  const duplicateModule = expectedGraph();
  duplicateModule.modules.push(copy(moduleFor(duplicateModule, handler)));
  assert.throws(() => verifyProductionGraph(duplicateModule, lock), /Unexpected production module/);

  const extraPackage = expectedGraph();
  extraPackage.npmPackages["@supabase/extra@1.0.0"] = { registryUrl: npmRegistry, dependencies: [] };
  assert.throws(() => verifyProductionGraph(extraPackage, lock), /Unexpected npm package set/);

  const extraRoot = expectedGraph();
  extraRoot.roots.push(handler);
  assert.throws(() => verifyProductionGraph(extraRoot, lock), /Unexpected Deno production graph/);

  const extraLockPackage = copy(lock);
  extraLockPackage.npm["left-pad@1.3.0"] = { integrity: validIntegrity };
  assert.throws(() => verifyLock(config, extraLockPackage), /Unexpected or missing npm or workspace package/);
});

test("rejects graphs that expose transitive npm packages as top-level modules", () => {
  const flattened = expectedGraph();
  for (const [id, dependencies] of Object.entries(expectedGraphDependencies)) {
    if (id === sdkPackage) continue;
    flattened.modules.push({
      kind: "npm",
      specifier: `npm:/${id}`,
      npmPackage: id,
      dependencies: dependencies.map((dependency) => ({
        specifier: `npm:/${dependency}`,
        code: { specifier: `npm:/${dependency}` },
      })),
    });
  }
  assert.throws(() => verifyProductionGraph(flattened, lock), /Unexpected production module/);
});

test("rejects npmPackages records that do not match the pinned dependency graph", () => {
  const missingDependency = expectedGraph();
  missingDependency.npmPackages["@supabase/node-fetch@2.6.15"].dependencies = [];
  assert.throws(() => verifyProductionGraph(missingDependency, lock), /does not match the pinned dependency graph/);

  const extraDependency = expectedGraph();
  extraDependency.npmPackages["ws@8.23.2"].dependencies.push("left-pad@1.3.0");
  assert.throws(() => verifyProductionGraph(extraDependency, lock), /does not match the pinned dependency graph/);

  const renamedPackage = expectedGraph();
  renamedPackage.npmPackages["ws@8.23.2"].name = "wss";
  assert.throws(() => verifyProductionGraph(renamedPackage, lock), /does not match the pinned dependency graph/);

  const wrongVersion = expectedGraph();
  wrongVersion.npmPackages["ws@8.23.2"].version = "8.23.1";
  assert.throws(() => verifyProductionGraph(wrongVersion, lock), /does not match the pinned dependency graph/);

  const extraField = expectedGraph();
  extraField.npmPackages["ws@8.23.2"].scripts = false;
  assert.throws(() => verifyProductionGraph(extraField, lock), /does not match the pinned dependency graph/);

  const missingLocalPath = expectedGraph();
  delete missingLocalPath.npmPackages["ws@8.23.2"].localPath;
  assert.throws(() => verifyProductionGraph(missingLocalPath, lock), /does not match the pinned dependency graph/);

  const missingPackage = expectedGraph();
  delete missingPackage.npmPackages["ws@8.23.2"];
  assert.throws(() => verifyProductionGraph(missingPackage, lock), /Unexpected npm package set/);

  const extraPackage = expectedGraph();
  extraPackage.npmPackages["left-pad@1.3.0"] = npmPackageRecord("ws@8.23.2");
  assert.throws(() => verifyProductionGraph(extraPackage, lock), /Unexpected npm package set/);
});

test("rejects altered entrypoint imports, handler dependencies, or SDK module records", () => {
  const missingHandlerImport = expectedGraph();
  const entryWithMissingHandler = moduleFor(missingHandlerImport, index);
  entryWithMissingHandler.dependencies = entryWithMissingHandler.dependencies.filter(
    (dependency) => dependency.specifier !== "./handler.ts",
  );
  assert.throws(() => verifyProductionGraph(missingHandlerImport, lock), /Unexpected effective imports/);

  const wrongHandler = expectedGraph();
  moduleFor(wrongHandler, index).dependencies.find((dependency) => dependency.specifier === "./handler.ts").code.specifier =
    new URL("other.ts", functionRoot).href;
  assert.throws(() => verifyProductionGraph(wrongHandler, lock), /Unexpected effective imports/);

  const extraEntryImport = expectedGraph();
  moduleFor(extraEntryImport, index).dependencies.push({
    specifier: "https://deno.land/std@0.224.0/http/server.ts",
    code: { specifier: "https://deno.land/std@0.224.0/http/server.ts" },
  });
  assert.throws(() => verifyProductionGraph(extraEntryImport, lock), /Unexpected effective imports/);

  const bareAliasRewritten = expectedGraph();
  moduleFor(bareAliasRewritten, index).dependencies.find((dependency) => dependency.specifier === sdkName).code.specifier =
    "npm:@supabase/auth-js@2.68.0";
  assert.throws(() => verifyProductionGraph(bareAliasRewritten, lock), /Missing exact resolved npm request/);

  const handlerWithImport = expectedGraph();
  moduleFor(handlerWithImport, handler).dependencies = [{
    specifier: sdkRequest,
    code: { specifier: sdkModule },
  }];
  assert.throws(() => verifyProductionGraph(handlerWithImport, lock), /Unexpected effective imports/);

  const sdkModuleWithDependencies = expectedGraph();
  moduleFor(sdkModuleWithDependencies, sdkModule).dependencies = [{
    specifier: "npm:/ws@8.23.2",
    code: { specifier: "npm:/ws@8.23.2" },
  }];
  assert.throws(() => verifyProductionGraph(sdkModuleWithDependencies, lock), /Unexpected dependencies on the pinned SDK module/);

  const sdkModuleWrongKind = expectedGraph();
  moduleFor(sdkModuleWrongKind, sdkModule).kind = "esm";
  assert.throws(() => verifyProductionGraph(sdkModuleWrongKind, lock), /SDK alias did not resolve to the pinned npm module/);

  const entryWrongKind = expectedGraph();
  moduleFor(entryWrongKind, index).kind = "npm";
  assert.throws(() => verifyProductionGraph(entryWrongKind, lock), /Unexpected effective imports/);

  const handlerWrongKind = expectedGraph();
  moduleFor(handlerWrongKind, handler).kind = "json";
  assert.throws(() => verifyProductionGraph(handlerWrongKind, lock), /Unexpected effective imports/);

  const missingHandlerModule = expectedGraph();
  missingHandlerModule.modules = missingHandlerModule.modules.filter((graphModule) => graphModule.specifier !== handler);
  assert.throws(() => verifyProductionGraph(missingHandlerModule, lock), /Unexpected production module/);
});

test("rejects unpinned or unexpected remote dependencies", () => {
  const remoteGraph = expectedGraph();
  remoteGraph.modules.push({
    kind: "esm",
    specifier: "https://deno.land/x/unpinned/mod.ts",
    dependencies: [],
  });
  assert.throws(() => verifyProductionGraph(remoteGraph, lock), /Unexpected production module/);

  const unpinnedImportConfig = copy(config);
  unpinnedImportConfig.imports["unpinned"] = "https://example.invalid/unpinned.ts";
  assert.throws(() => verifyLock(unpinnedImportConfig, lock), /Unexpected telemetry Deno configuration/);

  for (const [url, digest] of [
    ["https://deno.land/std@0.224.0/http/server.ts", "0".repeat(64)],
    ["https://example.invalid/unpinned.ts", "0".repeat(64)],
  ]) {
    const unexpectedRemote = copy(lock);
    unexpectedRemote.remote[url] = digest;
    assert.throws(() => verifyLock(config, unexpectedRemote), /Unexpected HTTP module or digest/);
  }

  const mutatedRemote = copy(lock);
  mutatedRemote.remote["https://deno.land/std@0.224.0/assert/mod.ts"] = "0".repeat(64);
  assert.throws(() => verifyLock(config, mutatedRemote), /Unexpected or mutated HTTP module or digest/);
});

test("rejects optional native WebSocket plugins in graph or lock", () => {
  for (const id of ["bufferutil@4.0.9", "utf-8-validate@6.0.3", "node-gyp-build@4.8.1"]) {
    const nativeLock = copy(lock);
    nativeLock.npm[id] = { integrity: validIntegrity };
    assert.throws(() => verifyLock(config, nativeLock), /Unexpected or missing npm or workspace package/, id);
  }

  const peerSuffixedNativeLock = copy(lock);
  delete peerSuffixedNativeLock.npm["ws@8.23.2"];
  peerSuffixedNativeLock.npm["ws@8.23.2_bufferutil@4.0.9"] = { integrity: validIntegrity };
  assert.throws(() => verifyLock(config, peerSuffixedNativeLock), /Unexpected or missing npm or workspace package/);

  const optionalNativeReference = copy(lock);
  optionalNativeReference.npm["ws@8.23.2"].optionalDependencies = ["bufferutil@4.0.9"];
  assert.throws(() => verifyLock(config, optionalNativeReference), /native addon/);

  const nativeGraph = expectedGraph();
  nativeGraph.modules.push({
    kind: "npm",
    specifier: "npm:/bufferutil@4.0.9",
    npmPackage: "bufferutil@4.0.9",
    dependencies: [],
  });
  nativeGraph.npmPackages["bufferutil@4.0.9"] = { registryUrl: npmRegistry, dependencies: [] };
  assert.throws(() => verifyProductionGraph(nativeGraph, lock), /Unexpected production module/);

  const optionalNativeGraphPackage = expectedGraph();
  optionalNativeGraphPackage.npmPackages["ws@8.23.2"].optionalDependencies = ["bufferutil@4.0.9"];
  assert.throws(() => verifyProductionGraph(optionalNativeGraphPackage, lock), /Unexpected native WebSocket addon/);

  const optionalNativeGraphDependency = expectedGraph();
  optionalNativeGraphDependency.npmPackages["ws@8.23.2"].dependencies.push("bufferutil@4.0.9");
  assert.throws(() => verifyProductionGraph(optionalNativeGraphDependency, lock), /Unexpected native WebSocket addon/);

  const nativeSdkModuleDependency = expectedGraph();
  moduleFor(nativeSdkModuleDependency, sdkModule).dependencies = [{
    specifier: "npm:/node-gyp-build@4.8.1",
    code: { specifier: "npm:/node-gyp-build@4.8.1" },
  }];
  assert.throws(() => verifyProductionGraph(nativeSdkModuleDependency, lock), /Unexpected dependencies on the pinned SDK module/);

  const nativeSdkModuleField = expectedGraph();
  moduleFor(nativeSdkModuleField, sdkModule).optionalDependencies = ["bufferutil@4.0.9"];
  assert.throws(() => verifyProductionGraph(nativeSdkModuleField, lock), /Unexpected native WebSocket addon/);
});

test("validates offline deno.lock npm dependency-edge fixtures, including scoped names", () => {
  const lockWithEdges = (id, dependencies) => {
    const fixture = copy(lock);
    fixture.npm[id].dependencies = dependencies;
    return fixture;
  };
  const lockWithoutEdges = (id) => {
    const fixture = copy(lock);
    delete fixture.npm[id].dependencies;
    return fixture;
  };

  const explicitEmptyScopedLeaf = lockWithEdges("@types/phoenix@1.6.8", []);
  const explicitEmptyUnscopedLeaf = lockWithEdges("ws@8.23.2", []);
  const reorderedEdges = lockWithEdges("whatwg-url@5.0.0", ["webidl-conversions", "tr46"]);
  for (const fixture of [copy(lock), explicitEmptyScopedLeaf, explicitEmptyUnscopedLeaf, reorderedEdges]) {
    assert.doesNotThrow(() => verifyLock(config, fixture));
  }

  const rejected = [
    ["null scoped dependencies", lockWithEdges("@supabase/auth-js@2.68.0", null)],
    ["null leaf dependencies", lockWithEdges("ws@8.23.2", null)],
    ["string dependencies", lockWithEdges("@supabase/realtime-js@2.11.2", "ws")],
    ["object dependencies", lockWithEdges("@supabase/supabase-js@2.49.1", { "@supabase/auth-js": "2.68.0" })],
    ["string leaf dependencies", lockWithEdges("@types/phoenix@1.6.8", "@types/node")],
    ["duplicate scoped edge", lockWithEdges("@supabase/realtime-js@2.11.2", [
      "@supabase/node-fetch", "@types/phoenix", "@types/ws", "@supabase/node-fetch",
    ])],
    ["duplicate unscoped edge", lockWithEdges("whatwg-url@5.0.0", ["tr46", "tr46", "webidl-conversions"])],
    ["missing scoped edge", lockWithEdges("@supabase/supabase-js@2.49.1", [
      "@supabase/auth-js", "@supabase/functions-js", "@supabase/node-fetch",
      "@supabase/postgrest-js", "@supabase/storage-js",
    ])],
    ["missing unscoped edge", lockWithEdges("whatwg-url@5.0.0", ["webidl-conversions"])],
    ["missing dependencies field", lockWithoutEdges("@types/ws@8.18.2")],
    ["extra scoped edge", lockWithEdges("@supabase/auth-js@2.68.0", ["@supabase/node-fetch", "@scope/extra"])],
    ["extra unscoped edge", lockWithEdges("whatwg-url@5.0.0", ["tr46", "webidl-conversions", "left-pad"])],
    ["non-string edge entry", lockWithEdges("@supabase/node-fetch@2.6.15", ["whatwg-url", null])],
    ["version-qualified redirected scoped edge", lockWithEdges("@supabase/auth-js@2.68.0", ["@supabase/node-fetch@2.6.15"])],
    ["specifier redirected scoped edge", lockWithEdges("@supabase/supabase-js@2.49.1", [
      "npm:@supabase/auth-js", "@supabase/functions-js", "@supabase/node-fetch",
      "@supabase/postgrest-js", "@supabase/realtime-js", "@supabase/storage-js",
    ])],
    ["resolved redirected scoped edge", lockWithEdges("@supabase/auth-js@2.68.0", ["npm:/@supabase/node-fetch@2.6.15"])],
    ["version-qualified redirected unscoped edge", lockWithEdges("@supabase/node-fetch@2.6.15", ["whatwg-url@5.0.0"])],
    ["scoped leaf dependency change", lockWithEdges("@types/phoenix@1.6.8", ["@types/node"])],
    ["unscoped leaf dependency change", lockWithEdges("tr46@0.0.3", ["whatwg-url"])],
  ];
  for (const [label, fixture] of rejected) {
    assert.throws(() => verifyLock(config, fixture), /Invalid npm dependency edges in deno.lock/, label);
  }
});
