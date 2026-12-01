# Ledgerful Frontend

The dashboard for [Ledgerful](https://github.com/Ryan-AI-Studios/Ledgerful) — a local-first change-intelligence engine that tracks code changes with cryptographic provenance.

## Getting Started

```bash
npm install
npm run dev
```

The dev server starts on port 52001. The dashboard connects to the Ledgerful daemon at the URL specified by `NEXT_PUBLIC_LEDGERFUL_API_URL` (default `http://127.0.0.1:52001`, see `.env.example`). If the daemon is unavailable, the dashboard falls back to mock data so the UI remains functional for development.

Production builds require a **loopback** API base by default. To bake a non-loopback `NEXT_PUBLIC_LEDGERFUL_API_URL` into the bundle, set `ALLOW_REMOTE_DAEMON=1` (documented in `.env.example`).

> **Note:** The dev server and daemon both default to port 52001. For live-data development, either run the daemon on a different port and set `NEXT_PUBLIC_LEDGERFUL_API_URL` accordingly, or start the dev server on an alternate port (`npm run dev -- --port 3000`).

## Build

```bash
npm run build
```

## CSP hash manifest

`npm run build` runs the static export through a CSP hash pipeline: double `next build`, hash every inline `<script>` in `out/`, check same-machine determinism, and **diff-check** against committed `.csp/csp-script-hashes.json` (fail-on-drift; never silently overwrites). `vercel.ts` and the engine vendored copy read that committed file only.

**The canonical build platform is Linux on Node 24.** The CI **build** job runs on `ubuntu-latest` with `node-version: 24`, which is also what Vercel builds on, so the committed manifest is always derived from the platform that serves it. `package.json` pins `engines.node` to `24.x` and `scripts/build-with-csp.mjs` refuses any other major with an explicit message (Node 26 chunks the RSC stream differently and adds inline `self.__next_f.push` scripts, which would otherwise look like manifest drift). Refresh the hashes on Linux (Node 24, no local `.env*`) with the helper script:

```bash
docker run --rm -v "${PWD}:/app" -w /app node:24-bookworm bash /app/scripts/linux-csp-refresh.sh
```

Then commit `.csp/csp-script-hashes.json` (and re-vendor `ledgerful/src/commands/web/server/csp_script_hashes.json` when shipping with the engine). `UPDATE_CSP_MANIFEST=1` is refused when `CI` or `VERCEL` is set, so a hosted build can never rewrite the baseline. Run `npm run csp:check` to verify coverage and that `script-src` never includes `'unsafe-inline'`.

### Platform parity

Next.js and Lightning CSS used to emit marginally different bytes on Windows: Tailwind's `oklch -> lab` conversion produced different `f32` libm results, which renamed the single CSS chunk, which changed the RSC flight inline script that embeds that filename, which changed its CSP hash on all 18 routes. This change declares the seven palette tokens the app uses in `lab()` directly, so that conversion never runs, and normalises Next 16.4.6's OS-derived RSC payload paths; together those make Windows output byte-identical. Consequences:

- `npm run build` on Windows now matches the committed manifest. Any CSS change still fails the drift gate on both platforms until the Linux manifest is refreshed; after a refresh, only a Windows build (and `csp-parity-cross-platform`) catches a reintroduced `oklch` token, so that job is the regression guard.
- The `csp-parity` CI job builds twice on Linux and asserts byte-identical output plus an exact match against the committed manifest and header.
- The `csp-parity-cross-platform` CI job builds on Windows and asserts byte-for-byte equality with the Linux artifact. It passes today and is the regression guard for any new platform delta; it names the first differing route and byte offset.

Record one emission without running the drift gate, then compare two emissions:

```bash
node scripts/csp-parity.mjs emit --label ubuntu --out .csp-parity/ubuntu
node scripts/csp-parity.mjs compare --a .csp-parity/ubuntu --b .csp-parity/windows --canonical a
```

## Deploy (prebuilt, preview-only)

The dashboard is deployed as a **prebuilt artifact**: CI builds the static export once, checks its CSP hashes, and ships those exact bytes. Vercel does not compile the sources.

[`.github/workflows/vercel-prebuilt.yml`](.github/workflows/vercel-prebuilt.yml) runs on every pull request, every push to `main`, and on manual dispatch:

1. **`build-and-hash-check`** (always) runs `npm ci` + `npm run build` on `ubuntu-latest` with Node 24 — the canonical platform — so the CSP gate above is the one that decides. It then re-asserts the printed `CSP manifest matches committed file (N unique hashes, M routes)` line against the counts in `.csp/csp-script-hashes.json`, and uploads `out/` with a hash receipt (SHA-256 of the committed manifest, of every file, and a tree digest).
2. **`deploy-preview`** (`main` only) downloads that artifact, re-verifies it against the receipt, packages it with `vercel pull --environment=preview` + `vercel build`, proves the packaged `.vercel/output/static` tree is byte-identical to the hash-checked artifact, and uploads it with `vercel deploy --prebuilt`. The packaged output and a deploy receipt are attached to the run.

**Preview only.** The workflow never passes a production flag, never assigns a domain or alias, and never changes project settings. Production deployment requires separate owner authority; do not add a production flag to this pipeline to finish a release.

**One owner step.** In the repository's protected `vercel-frontend` environment, add `VERCEL_TOKEN` together with `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`. Until those exist, `deploy-preview` emits a single warning naming the missing values and skips every deploy step — an unprovisioned secret never turns CI red, and the pipeline works as soon as the values are present.

The environment requires reviewer approval and only permits deployments from `main`, so a manual dispatch from another branch is skipped rather than run.

**Turn Vercel source builds off only after this pipeline's first green run.** The Git integration is deliberately left enabled until then, so the project keeps a working build path. Once a run has built, hash-checked and preview-deployed successfully, disable the project's Git-driven source builds. Do not disable them in the same change that introduces this pipeline.

## Change evidence

Open **View evidence** on a committed row in **Changes** to see the exact Git pair served by your local daemon. Choose a compatible first-parent baseline to see differences in resolved call counts. **Verification** shows the recorded selection and command outcomes for the revision when available. Demo data and older daemons retain the ordinary Changes list.

The vendored [OpenAPI contract](src/lib/api/contract/openapi.json) comes from the [0608 engine merge](https://github.com/Ryan-AI-Studios/Ledgerful/blob/af430c81be0dbef01b87f11b0c3bd0968560df4f/docs/api/openapi.json). Its SHA-256 is `a9bc20e23d32425ded4c85eae28c3340a9dc7b2fef8b155cba4ceb8131c582af`. The engine documents [baseline preparation and capture](https://github.com/Ryan-AI-Studios/Ledgerful/blob/af430c81be0dbef01b87f11b0c3bd0968560df4f/docs/change-evidence.md). Refresh `src/lib/api/generated.d.ts` from the vendored bytes with `npm run contract:generate`.

### Paired browser verification

Use an isolated two-commit fixture and the ordinary `out/` served by its daemon on `http://127.0.0.1:52001`. Prepare and attest a first-parent baseline, then capture verification at the child revision. Use the fixture’s private token file and an independent expected JSON receipt with the full revisions, baseline digest, measured Git paths and edges, and command attempts, scopes, plan positions, and exit results. The harness covers direct and client-side navigation, reload and sign-in, narrow layout, and the live `script-src` header.

```powershell
$env:LEDGERFUL_E2E_MODE = "current"
$env:LEDGERFUL_E2E_TOKEN_FILE = "<absolute path to the fixture token file>"
$env:LEDGERFUL_E2E_EXPECTED = "<absolute path to the sanitized expected JSON receipt>"
npm run test:e2e
```

Use `legacy` with a separate older-daemon fixture and its own token, `incomparable` with a stale-index fixture and the matching pair and baseline receipt, or `embedded` with a matching engine build and the current fixture receipt. The harness stores post-authentication screenshots and CSP and request receipts under `output/paired-evidence/`. It keeps request credentials and browser traces out of those artifacts.

## Community

- **Questions and setup help:** [GitHub Discussions](https://github.com/Ryan-AI-Studios/ledgerful-frontend/discussions)
- **Bug reports:** [GitHub Issues](https://github.com/Ryan-AI-Studios/ledgerful-frontend/issues)
- **Security reports:** See [SECURITY.md](SECURITY.md) — do not open public issues for security reports.

## License

PolyForm Noncommercial License 1.0.0 with a Small-Entity Commercial Exception. See [LICENSE](LICENSE) and [COMMERCIAL-EXCEPTION.md](COMMERCIAL-EXCEPTION.md) for details.
