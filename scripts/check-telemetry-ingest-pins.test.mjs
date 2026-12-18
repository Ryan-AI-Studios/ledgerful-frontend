import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { verifyLock, verifyProductionGraph } from "./check-telemetry-ingest-pins.mjs";

const functionRoot = new URL("../supabase/functions/telemetry-ingest/", import.meta.url);
const config = JSON.parse(readFileSync(new URL("deno.json", functionRoot), "utf8"));
const lock = JSON.parse(readFileSync(new URL("deno.lock", functionRoot), "utf8"));
const index = new URL("index.ts", functionRoot).href;
const handler = new URL("handler.ts", functionRoot).href;
const sdkRequest = "npm:@supabase/supabase-js@2.49.1";
const sdkModule = "npm:/@supabase/supabase-js@2.49.1";
const npmRegistry = "https://registry.npmjs.org/";
const validIntegrity = `sha512-${"A".repeat(86)}==`;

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

function expectedGraph() {
  return {
    version: 1,
    roots: [index],
    redirects: {
      [sdkRequest]: sdkModule,
    },
    modules: [
      {
        kind: "esm",
        specifier: index,
        dependencies: [
          { specifier: "@supabase/supabase-js", code: { specifier: sdkRequest } },
          { specifier: "./handler.ts", code: { specifier: handler } },
        ],
      },
      {
        kind: "esm",
        specifier: handler,
        dependencies: [],
      },
      ...Object.entries(expectedGraphDependencies).map(([id, dependencies]) => ({
        kind: "npm",
        specifier: `npm:/${id}`,
        npmPackage: id,
        dependencies: dependencies.map((dependency) => ({
          specifier: `npm:/${dependency}`,
          code: { specifier: `npm:/${dependency}` },
        })),
      })),
    ],
    npmPackages: Object.fromEntries(
      Object.entries(expectedGraphDependencies).map(([id, dependencies]) => [
        id,
        { registryUrl: npmRegistry, dependencies },
      ]),
    ),
  };
}

function copy(value) {
  return structuredClone(value);
}

test("accepts the public config and lock plus the currently expected resolved production graph", () => {
  assert.doesNotThrow(() => verifyLock(config, lock));
  assert.doesNotThrow(() => verifyProductionGraph(expectedGraph(), lock));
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
  const sdkModuleEntry = alternateVersion.modules.find((module) => module.npmPackage === "@supabase/supabase-js@2.49.1");
  sdkModuleEntry.specifier = "npm:/@supabase/supabase-js@2.50.0";
  sdkModuleEntry.npmPackage = "@supabase/supabase-js@2.50.0";
  alternateVersion.redirects[sdkRequest] = "npm:/@supabase/supabase-js@2.50.0";
  delete alternateVersion.npmPackages["@supabase/supabase-js@2.49.1"];
  alternateVersion.npmPackages["@supabase/supabase-js@2.50.0"] = { registryUrl: npmRegistry, dependencies: [] };
  assert.throws(() => verifyProductionGraph(alternateVersion, lock), /Unexpected Deno production graph/);

  const alternateRequest = expectedGraph();
  alternateRequest.modules[0].dependencies.find((item) => item.specifier === "@supabase/supabase-js").code.specifier =
    "npm:@supabase/ssr@0.5.2";
  assert.throws(() => verifyProductionGraph(alternateRequest, lock), /Missing exact resolved npm request/);

  const alternateModulePackage = expectedGraph();
  alternateModulePackage.modules.find((module) => module.specifier === sdkModule).npmPackage = "@supabase/ssr@0.5.2";
  assert.throws(() => verifyProductionGraph(alternateModulePackage, lock), /SDK alias did not resolve to the pinned npm module/);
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
    npmPackage: "@supabase/supabase-js@2.49.1",
    dependencies: [],
  });
  assert.throws(() => verifyProductionGraph(extraModule, lock), /Unexpected production module/);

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

  const optionalNativeGraphModule = expectedGraph();
  optionalNativeGraphModule.modules.find((module) => module.npmPackage === "ws@8.23.2").dependencies.push({
    specifier: "npm:/bufferutil@4.0.9",
    code: { specifier: "npm:/bufferutil@4.0.9" },
  });
  assert.throws(() => verifyProductionGraph(optionalNativeGraphModule, lock), /Unexpected non-npm, unpinned, or native module/);
});
