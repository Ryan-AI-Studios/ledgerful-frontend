/**
 * Programmatic Vercel config (DoD-1 / DoD-2).
 *
 * Reads the *committed* `.csp/csp-script-hashes.json` only — never hashes
 * generated in the same build. `npm run build` double-builds and diff-checks
 * that file so CI fails on drift instead of shipping a mismatched CSP.
 *
 * CSP string builders and header constants live in scripts/csp-lib.mjs
 * (shared with check-csp.mjs) — single source of truth.
 *
 * Use only this file (no vercel.json) — Vercel allows one config file.
 */
import { routes, type VercelConfig } from "@vercel/config/v1";
import {
  PERMISSIONS_POLICY,
  HSTS_VALUE,
  buildVercelCsp,
  apiOriginFromEnv,
  loadCommittedUnionSync,
} from "./scripts/csp-lib.mjs";

// csp-script-hashes.json is read inside loadCommittedUnionSync (path is the
// committed manifest gate for DoD-6 / check-csp.mjs source guards).
const csp = buildVercelCsp(loadCommittedUnionSync(), apiOriginFromEnv());

export const config: VercelConfig = {
  // The dashboard is a *static* export served by the engine. Building it with
  // Vercel's Next.js adapter injects a preview-only instrumentation client chunk,
  // which changes the RSC payload/chunk list on every route and therefore every
  // committed CSP hash (19 hashes, different values, on the same 18 routes).
  // `framework: null` + `outputDirectory` makes Vercel serve exactly the `out/`
  // tree that `npm run build` hashed and diff-checked, so the deployed bytes and
  // the CSP manifest stay identical to CI.
  framework: null,
  // The protected Preview workflow supplies an already verified export to the
  // Vercel packager. All normal source builds still run the CSP build gate.
  buildCommand:
    process.env.LEDGERFUL_PACKAGE_VERIFIED_EXPORT === "1"
      ? "echo LEDGERFUL_VERIFIED_EXPORT_PACKAGING"
      : "npm run build",
  outputDirectory: "out",
  installCommand: "npm ci",
  // With no framework adapter, Vercel must be told how the export is addressed:
  // serve `route.html` at `/route` and canonicalise the trailing slash. The
  // content-hashed static chunks also lose the adapter's automatic immutable
  // cache header, so restore it explicitly.
  cleanUrls: true,
  trailingSlash: false,
  regions: ["iad1"],
  env: {
    NEXT_TELEMETRY_DISABLED: "1",
  },
  git: {
    deploymentEnabled: {
      main: true,
    },
  },
  headers: [
    routes.header("/_next/static/(.*)", [
      { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
    ]),
    routes.header("/(.*)", [
      { key: "Content-Security-Policy", value: csp },
      { key: "Strict-Transport-Security", value: HSTS_VALUE },
      { key: "Permissions-Policy", value: PERMISSIONS_POLICY },
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    ]),
  ],
};
