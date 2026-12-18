# Ledgerful Frontend

The dashboard for [Ledgerful](https://github.com/Ryan-AI-Studios/Ledgerful) — a local-first change-intelligence engine that tracks code changes with cryptographic provenance.

## Getting Started

```bash
npm install
npm run dev
```

The dev server starts on port 52001. By default, a browser connects to the origin that served the dashboard (same protocol, host and port) for REST requests, `/api/events` SSE and same-origin `#c=` handoff, so an embedded daemon bound to a custom loopback port works without rebuilding. Non-browser/build contexts without an override keep the local default `http://127.0.0.1:52001`. If the daemon is unavailable, the dashboard falls back to mock data so the UI remains functional for development.

For a **standalone** deployment or a `next dev` server on a different port than the daemon, set `NEXT_PUBLIC_LEDGERFUL_API_URL` explicitly at build time (see `.env.example`). The full URL, including any base path (for example `https://daemon.example:7443/ledgerful` → `.../ledgerful/api/*`), is preserved; malformed values fail closed instead of falling back. The Sign in screen always names the destination origin, and highlights when the configured origin differs from the page before a manually pasted token is submitted. Automatic `#c=` handoff stays strictly same-origin and never forwards a credential across origins; daemon API fetches, session exchange and SSE refuse redirects.

Production builds require a **loopback** API base by default. To bake a non-loopback `NEXT_PUBLIC_LEDGERFUL_API_URL` into the bundle, set `ALLOW_REMOTE_DAEMON=1` (documented in `.env.example`). The CSP `connect-src` origin is derived from the same build-time value, so an explicit standalone origin must be set when building.

> **Note:** The dev server and daemon both default to port 52001. For live-data development with the dev server on another port (for example `npm run dev -- --port 3000`), set `NEXT_PUBLIC_LEDGERFUL_API_URL=http://127.0.0.1:52001` (or the daemon's actual bound origin) in `.env.local` so the browser does not assume the dev server itself is the API.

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

1. **`build-and-hash-check`** (always) runs `npm ci` + `npm run build` on `ubuntu-latest` with Node 24 - the canonical platform - so the CSP gate above is the one that decides. It then re-asserts the printed `CSP manifest matches committed file (N unique hashes, M routes)` line against the counts in `.csp/csp-script-hashes.json` (whole-line match, both counts non-zero, so a zero-route build cannot pass), and uploads `out/` with a hash receipt (SHA-256 of the committed manifest, of every file, and a tree digest).
2. **`deploy-preview`** (`main` only) downloads that artifact and re-verifies every file digest, the tree digest, the committed manifest digest, and the head SHA. After `vercel pull --environment=preview`, it stages the verified export in `out/` and temporarily substitutes a packaging command in the runner's copy of `vercel.ts`. `vercel build` generates `.vercel/output/config.json` and `builds.json` without recompiling the dashboard. The job restores `vercel.ts`, moves CLI diagnostics out of the upload tree, and copies the verified export into `.vercel/output/static` before rechecking its digests. It rejects server functions, symlinks and production output, and checks that the continuing catch-all route sets the CSP derived from the committed manifest.

   The CLI is installed from its committed lockfile without credentials. The pull and upload use `VERCEL_TOKEN`. Before packaging, the workflow deletes the pulled Preview environment file and unsets the token for config generation. The CSP check uses the same clean inputs and parses any environment file with `parseEnv`.

**Preview only.** The workflow never passes a production flag, never assigns a domain or alias, and never changes project settings. Production deployment requires separate owner authority; do not add a production flag to this pipeline to finish a release.

**Two owner steps, both without touching this file.** In the repository's protected `vercel-frontend` environment, add `VERCEL_TOKEN` together with `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`; and set the repository variable **`VERCEL_PREBUILT_ENABLED=true`**. The job is gated on that variable, so until it is set `deploy-preview` never enters the environment at all - no run waits for a review and no empty deployment is recorded. With the variable set but a credential missing, the job warns once and skips every deploy step rather than failing.

`--archive=tgz` is not optional. Without it Vercel uploads each file individually and a real package exceeds the **5000-files-per-project-per-day** cap, which returns `Too many requests - try again in 24 hours (more than 5000, code: "api-upload-free")` and locks the project for 24 hours; retrying without the flag just fails again.

The `vercel-frontend` environment is configured with a required reviewer and a `main`-only branch policy. In the [verified Preview run](https://github.com/Ryan-AI-Studios/ledgerful-frontend/actions/runs/48700780397), GitHub held the deploy job until the environment review was approved.

**Vercel Git source builds are disabled.** The [protected prebuilt Preview run](https://github.com/Ryan-AI-Studios/ledgerful-frontend/actions/runs/48700780397) hash-checked and uploaded the CI artifact. Independent verification matched all 16 public routes to that artifact. `vercel.ts` sets `git.deploymentEnabled: false` so Git pushes do not trigger Vercel source builds. The GitHub workflow builds and hash-checks the artifact and uploads a Preview from `main` after environment approval. Production remains a separate release action under owner approval.

## Change evidence

Open **View evidence** on a committed row in **Changes** to see the exact Git pair served by your local daemon. Choose a compatible first-parent baseline to see differences in resolved call counts. **Verification** shows the recorded selection and command outcomes for the revision when available. Demo data and older daemons retain the ordinary Changes list.

The vendored [OpenAPI contract](src/lib/api/contract/openapi.json) comes from the [engine main snapshot](https://github.com/Ryan-AI-Studios/Ledgerful/blob/72769bbbec81e0e2f27a13f1ab3ec780278723ba/docs/api/openapi.json). Its SHA-256 is `75f07a65f5e0f69e51f2fcd79810fced42f819f2770de4c296c91ee8b9a22848`. The engine documents [baseline preparation and capture](https://github.com/Ryan-AI-Studios/Ledgerful/blob/72769bbbec81e0e2f27a13f1ab3ec780278723ba/docs/change-evidence.md). Refresh `src/lib/api/generated.d.ts` from the vendored bytes with `npm run contract:generate`.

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
