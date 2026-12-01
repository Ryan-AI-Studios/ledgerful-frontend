/**
 * Production build for ledgerful-frontend static export with CSP hash pipeline.
 *
 * 1. next build → walk out HTML → SHA-256 hashes of inline scripts
 * 2. next build again → re-extract; fail on same-machine nondeterminism
 * 3. Diff against committed .csp/csp-script-hashes.json
 *    - match → success
 *    - differ + UPDATE_CSP_MANIFEST=1 → write committed file
 *    - differ otherwise → fail (do not silently overwrite)
 * 4. Coverage assert + csp:check
 */
import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import {
  assertInlineScriptCoverage,
  extractManifest,
  loadCommittedManifest,
  manifestsEqual,
  projectPaths,
} from "./csp-lib.mjs";
import { ensureSpaDirIndexHtml } from "./spa-dir-index-html.mjs";
import { normaliseExportLayout } from "./normalise-export-layout.mjs";

const paths = projectPaths();

async function runNextBuild() {
  const nextBin = path.join(paths.root, "node_modules", "next", "dist", "bin", "next");
  // Static export dashboard - no --webpack (unlike ledgerful-web Vercel Node app).
  const result = spawnSync(process.execPath, [nextBin, "build"], {
    cwd: paths.root,
    env: process.env,
    stdio: "inherit",
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
  // Next 16.4.6 names RSC segment payloads from an OS path, so a Windows export
  // nests them instead of using the name the browser requests. Repair the tree
  // before it is hashed so both platforms produce the same artifact.
  await normaliseExportLayout(paths.outDir);
}

function shouldUpdateManifest() {
  if (process.env.UPDATE_CSP_MANIFEST !== "1") return false;
  // Never rewrite the baseline from a hosted build, even if CSP_REFRESH=1 leaks
  // into the environment.
  if (process.env.VERCEL === "1" || process.env.VERCEL === "true") {
    throw new Error(
      "UPDATE_CSP_MANIFEST=1 is local-only. CI/Vercel must use the committed .csp/csp-script-hashes.json (fail-on-drift).",
    );
  }
  // CSP_REFRESH=1 is the Linux docker/CI-parity path: Next must see CI=true
  // (GHA emission) while still being allowed to write the committed file.
  if (process.env.CSP_REFRESH === "1") return true;
  if (process.env.CI === "true") {
    throw new Error(
      "UPDATE_CSP_MANIFEST=1 is local-only. CI/Vercel must use the committed .csp/csp-script-hashes.json (fail-on-drift).",
    );
  }
  return true;
}

async function main() {
  // CSP hashes are canonical on Node 24 (CI and `engines`). Node 26 chunks the
  // React RSC stream differently and emits extra inline `self.__next_f.push`
  // scripts, which changes the hash set without changing the source. Fail with
  // the real cause instead of a misleading "CSP drift" against the committed file.
  const canonicalNodeMajor = 24;
  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0], 10);
  if (nodeMajor !== canonicalNodeMajor) {
    throw new Error(
      `Unsupported Node major ${nodeMajor} (${process.versions.node}) for CSP hashing; ` +
        `the canonical runtime is Node ${canonicalNodeMajor}.x (package.json engines, CI and Vercel). ` +
        `Other majors can chunk the RSC stream differently and emit extra inline scripts, so a ` +
        `manifest built here would fail on the canonical runtime. Pin Node ${canonicalNodeMajor}.x ` +
        `instead of regenerating the manifest.`,
    );
  }

  await mkdir(paths.hashDirectory, { recursive: true });

  await runNextBuild();
  // Hash extraction must run on the raw Next export *before* spa-dir index.html
  // copies — those copies duplicate route bodies and change the routes map key
  // layout even when the script-hash *union* is identical, which fails CI drift
  // checks against a pre-copy committed manifest.
  const first = await extractManifest(paths.outDir);

  await runNextBuild();
  const second = await extractManifest(paths.outDir);

  if (!manifestsEqual(first, second)) {
    throw new Error(
      "Inline script hashes changed across two consecutive production builds " +
        "(same-machine nondeterminism). Refusing to ship a hash-based CSP.",
    );
  }

  const generated = first;
  await assertInlineScriptCoverage(paths.outDir, generated);

  let committed = null;
  try {
    committed = await loadCommittedManifest(paths.hashFile);
  } catch {
    committed = null;
  }

  if (committed && manifestsEqual(committed, generated)) {
    console.log(
      `CSP manifest matches committed file (${generated.union.length} unique hashes, ` +
        `${Object.keys(generated.routes).length} routes).`,
    );
  } else if (shouldUpdateManifest()) {
    await writeFile(
      paths.hashFile,
      `${JSON.stringify(generated, null, 2)}\n`,
      "utf8",
    );
    console.log(
      "committed manifest updated; commit `.csp/csp-script-hashes.json` " +
        `(${generated.union.length} unique hashes, ${Object.keys(generated.routes).length} routes).`,
    );
  } else {
    // Write diagnostic copy for CI artifact / local diff (never used by vercel.ts).
    const generatedPath = path.join(paths.hashDirectory, "csp-script-hashes.generated.json");
    await writeFile(generatedPath, `${JSON.stringify(generated, null, 2)}\n`, "utf8");
    const hint =
      "CSP script-hash manifest drifted from the committed copy.\n" +
      `Wrote diagnostic: ${generatedPath}\n` +
      "Refresh with Linux CI parity (Node 24, no local .env*):\n" +
      "  docker run --rm -v \"${PWD}:/app\" -w /app node:24-bookworm bash /app/scripts/linux-csp-refresh.sh\n" +
      "Or local: UPDATE_CSP_MANIFEST=1 npm run build (not allowed when CI/VERCEL is set).\n" +
      "Do not silently overwrite — vercel.ts and the engine vendored copy read the committed file.";
    if (!committed) {
      throw new Error(`No committed CSP manifest at ${paths.hashFile}.\n${hint}`);
    }
    // Log compact route-level diff for CI logs.
    const committedRoutes = Object.keys(committed.routes || {}).sort();
    const generatedRoutes = Object.keys(generated.routes || {}).sort();
    const routeSet = new Set([...committedRoutes, ...generatedRoutes]);
    const diffs = [];
    for (const route of [...routeSet].sort()) {
      const a = JSON.stringify(committed.routes?.[route] ?? null);
      const b = JSON.stringify(generated.routes?.[route] ?? null);
      if (a !== b) diffs.push(route);
    }
    console.error(
      `CSP drift: ${diffs.length} route(s) differ (sample: ${diffs.slice(0, 8).join(", ")}). ` +
        `union committed=${committed.union?.length ?? 0} generated=${generated.union.length}`,
    );
    for (const route of diffs.slice(0, 8)) {
      console.error(
        `  ${route} committed=${JSON.stringify(committed.routes?.[route] ?? null)} generated=${JSON.stringify(generated.routes?.[route] ?? null)}`,
      );
    }
    throw new Error(hint);
  }

  // After hashes are validated, materialize ServeDir-friendly index.html copies
  // (see spa-dir-index-html.mjs). Content is byte-identical to the source .html
  // so the committed hash union remains valid.
  const nIndex = await ensureSpaDirIndexHtml(paths.outDir);
  if (nIndex > 0) {
    console.log(`spa-dir index.html: wrote ${nIndex} file(s) for trailing-slash ServeDir`);
  }

  // Post-build CI checks (unsafe-inline guard + coverage against committed file).
  const check = spawnSync(process.execPath, [path.join(paths.root, "scripts", "check-csp.mjs")], {
    cwd: paths.root,
    env: process.env,
    stdio: "inherit",
  });
  if (check.status !== 0) process.exit(check.status ?? 1);

  console.log(
    `Verified ${generated.union.length} unique CSP hashes across ` +
      `${Object.keys(generated.routes).length} routes.`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
