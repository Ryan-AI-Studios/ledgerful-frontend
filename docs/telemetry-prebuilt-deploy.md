# Prebuilt telemetry-ingest deploy procedure

This document describes how a careful operator deploys a prebuilt `telemetry-ingest`
EZBR envelope to a Supabase project through the Management API prebuilt deploy route,
using `scripts/deploy-telemetry-prebuilt.ps1`. The script chooses the route from the
current function record: `POST .../functions?slug=...` to create an absent function
(HTTP 404), or `PATCH .../functions/telemetry-ingest?...` to update an existing
function (2xx); any other status from that first read fails. The script is dry-run by
default and does not set or delete secrets, touch the database, or pause/restore the
project. It also does not read or verify function settings, including token
enforcement; confirming token enforcement on the intended project is a separate
mandatory operator preflight, and a successful script run does not guarantee a safe
rollback.

## Why

The stock Supabase CLI function deploy re-bundles the function from source on the
provider side. That path does not enforce the repository's frozen dependency lock, so
the bytes that reach the managed runtime are not tied to the audited dependency graph.

The prebuilt path deploys an already-built ESZIP envelope and binds the upload to the
SHA-256 of that exact envelope (`ezbr_sha256`). The operator verifies the envelope
locally before upload, the provider stores the envelope and reports the same digest,
and the stored function body is read back and compared against the recorded raw
ESZIP bundle digest. The thing that is deployed is therefore the thing whose digest
was verified, not a fresh source rebundle.

Route provenance: create was proven on a personal test project (from an absent
function, HTTP 201, version 1). The update route was proven on the same test
project with an identical envelope (HTTP 200, version 2). Replacing one bundle with
a different one has not been shown; see "What this procedure has NOT been proven on".

## Prerequisites

### Pinned digest pair

The telemetry bundle built from source at
`5eb9559a8ccd238c519847ef35960b6b3478fbca` has this pinned pair:

| Artifact | Bytes | SHA-256 |
|---|---:|---|
| EZBR envelope (`telemetry.ezbr`, upload this) | 825,942 | `1f059e4051226ff163823c203ad01c175eeab08671ade813385541ee6558f233` |
| Raw ESZIP bundle (stored body readback) | 5,697,390 | `5c79941267241b77577a0a00b59fce2ce89a88db546f9246c39ecfdd06d151dd` |

The raw ESZIP begins with the magic `ESZIP2.3`; the envelope is its Brotli-compressed
wire form. Do not upload the raw bundle where the envelope is expected.

### Retained envelope

The original proof artifact expired on December 16, 2026. The owner retained
the verified envelope and its checksum manifest in a private local directory.
Keep that directory intact. Do not commit its contents or record its location
in the repository. The evidence section identifies the original build.

### Previous known-good envelope before overwriting an existing deployment

Before `-Apply` updates any existing, working deployment, including a cutover from
the stock Supabase CLI source-bundling path, a previous validated envelope must be
retained with its own independently recorded digests (see Step 7). If no such
previous known-good envelope is available, stop before overwriting the working
deployment and require a separately verified recovery plan. A first deploy (the
function is absent) has no previous version to retain or roll back to.

The retired `scripts/deploy-0077-telemetry.ps1` now stops without making
changes. Never use an older copy or the stock CLI for recovery. The old script
could disable token enforcement, replace the ingest token and run migrations.

### Operator prerequisites

- PowerShell 7 (`pwsh`), and no network calls until the dry run passes.
- A Supabase personal access token in the environment variable
  `SUPABASE_ACCESS_TOKEN`. The token must not contain whitespace or control
  characters; the script rejects such a value before sending anything. The script
  reads the token only from the environment, uses it only in the Management API
  `Authorization` header, redacts it from error text before writing, and never
  prints it, places it on a command line, or writes it to disk. Do not paste the
  token into command arguments, logs, issues, or repository files.
- The target project ref, supplied as `-ProjectRef <project-ref>` (20 lowercase
  letters). There is no default project ref in the script or in this document; the
  operator supplies the intended project explicitly. The product project ref must
  not be hard-coded anywhere.
- A local copy of the verified envelope and its expected byte count and SHA-256, plus
  the expected raw-bundle SHA-256 for the stored-body readback. Both envelope and raw
  bundle digests are mandatory arguments (`-ExpectedSha256` and `-ExpectedBodySha256`).
- Independent operator confirmation, not from this script, that token enforcement
  is `true` on the intended project before any `-Apply`, including rollback (see
  Step 3).
- Supabase Management API network access for the operator's machine.

## Step-by-step

Use `<project-ref>` and `<path-to-telemetry.ezbr>` as placeholders throughout. Run
the script from the repository root.

### 1. Verify the local envelope against SHA256SUMS and the pinned hashes

In the retained directory, run `sha256sum --check SHA256SUMS`. Keep all files
listed in the manifest in that directory, including the proof archives. Stop
on any failure. If using PowerShell without `sha256sum`, compare the envelope
digest below with the `telemetry.ezbr` entry in the manifest.

Independently verify both the size and the digest against the published pins.

```powershell
$envFile = '<path-to-telemetry.ezbr>'
$hash = (Get-FileHash -LiteralPath $envFile -Algorithm SHA256).Hash.ToLowerInvariant()
$hash
if ((Get-Item -LiteralPath $envFile).Length -ne 825942 -or
    $hash -ne '1f059e4051226ff163823c203ad01c175eeab08671ade813385541ee6558f233') {
    throw 'Envelope does not match the verified build'
}
```

If any comparison fails, stop and recover the verified copy before proceeding.

### 2. Dry run

Run without `-Apply`. A dry run verifies the file, prints the exact candidate
requests it would send (without the token), makes no network call, and exits `0`.
`-ExpectedBodySha256` is mandatory for the dry run as well as for `-Apply`.

```powershell
pwsh -NoProfile -File scripts/deploy-telemetry-prebuilt.ps1 `
  -ProjectRef '<project-ref>' `
  -EnvelopePath $envFile `
  -ExpectedSha256 '1f059e4051226ff163823c203ad01c175eeab08671ade813385541ee6558f233' `
  -ExpectedBytes 825942 `
  -ExpectedBodySha256 '5c79941267241b77577a0a00b59fce2ce89a88db546f9246c39ecfdd06d151dd'
```

The dry run prints:

1. `GET https://api.supabase.com/v1/projects/<project-ref>/functions/telemetry-ingest`
   to read the current function record before deploying.
2. Both candidate deploy requests, without choosing between them:
   - Create candidate: `POST https://api.supabase.com/v1/projects/<project-ref>/functions?slug=telemetry-ingest&name=telemetry-ingest&verify_jwt=false&entrypoint_path=file:///work/supabase/functions/telemetry-ingest/index.ts&ezbr_sha256=<sha>`
   - Update candidate: `PATCH https://api.supabase.com/v1/projects/<project-ref>/functions/telemetry-ingest?name=telemetry-ingest&verify_jwt=false&entrypoint_path=file:///work/supabase/functions/telemetry-ingest/index.ts&ezbr_sha256=<sha>`
   with `Content-Type: application/vnd.denoland.eszip` and the envelope bytes.
3. A record readback, a stored-body download (`Accept: application/octet-stream`),
   and an unauthenticated runtime refusal probe.

The dry run states that the route is chosen only with `-Apply`, from the Request 1
status: 404 selects the create `POST`; 2xx selects the update `PATCH`; any other
status fails. Check that each printed URL contains `telemetry-ingest`,
`verify_jwt=false`, the `file:///work/supabase/functions/telemetry-ingest/index.ts`
entrypoint, and the expected `ezbr_sha256`. Check that each printed request shows
the exact `Accept` header and that Management API requests show redirects are not
followed. Check that no token value appears in the output.

### 3. Mandatory preflight, record the current function version, then upload

Before any `-Apply`, including a first deploy, an upgrade, or a rollback, perform
this mandatory preflight:

1. Confirm the intended project ref. The script requires an explicit project
   ref and always targets the `telemetry-ingest` function.
2. Independently confirm that token enforcement is `true` on the intended project:
   `TELEMETRY_REQUIRE_TOKEN` must be explicitly `true` there (not `false`, `0`, or
   `optional`, and not left to the handler default). Check this through the
   project's approved settings or secret-management process, not with this script;
   the script does not read, verify, or change settings. On an existing function,
   an unauthenticated `POST {}` returning HTTP `401` with the handler's exact body
   `{"error":"unauthorized"}` corroborates missing-token refusal, but it is not a
   substitute for confirming the setting.
3. If updating an existing working deployment, confirm a previous validated
   envelope and its independent digests are retained as required above and in
   Step 7. If not, including on a stock CLI cutover, stop before overwriting the
   working deployment and require a separately verified recovery plan.

If any preflight item cannot be confirmed, do not run `-Apply`.

Set `SUPABASE_ACCESS_TOKEN` in the current shell without writing it to a file or
command line, then run with `-Apply`. `-ExpectedBodySha256` is mandatory: the script
fails if the downloaded stored-body digest is not the recorded raw-bundle digest.

```powershell
# Set SUPABASE_ACCESS_TOKEN through your normal secret-handling mechanism.
pwsh -NoProfile -File scripts/deploy-telemetry-prebuilt.ps1 `
  -ProjectRef '<project-ref>' `
  -EnvelopePath $envFile `
  -ExpectedSha256 '1f059e4051226ff163823c203ad01c175eeab08671ade813385541ee6558f233' `
  -ExpectedBytes 825942 `
  -ExpectedBodySha256 '5c79941267241b77577a0a00b59fce2ce89a88db546f9246c39ecfdd06d151dd' `
  -Apply
```

What the script does, in order:

1. Requires `SUPABASE_ACCESS_TOKEN`; fails with a one-line reason if absent or if it
   contains whitespace or control characters.
2. Validates all arguments and reads the local envelope once into memory with
   `[System.IO.File]::ReadAllBytes`. It checks `LongLength` and computes
   `SHA256.HashData` on that single buffer, and later uploads that exact `byte[]`.
3. `GET`s the function record. A 404 prints
   `Current function version: none (function absent, HTTP 404)` and selects the
   create route (`POST`). A 2xx prints the current version, for example
   `Current function version: 3 (recorded for the audit trail only)`, and selects
   the update route (`PATCH`). Record that line together with the envelope digest
   pair and the timestamp; the version number is recorded for the audit trail only
   and is not a rollback control. Any other status fails.
4. Deploys the exact envelope bytes on the selected route:
   - 404 branch: `POST https://api.supabase.com/v1/projects/<project-ref>/functions?slug=telemetry-ingest&name=telemetry-ingest&verify_jwt=false&entrypoint_path=file:///work/supabase/functions/telemetry-ingest/index.ts&ezbr_sha256=<sha>`
   - 2xx branch: `PATCH https://api.supabase.com/v1/projects/<project-ref>/functions/telemetry-ingest?name=telemetry-ingest&verify_jwt=false&entrypoint_path=file:///work/supabase/functions/telemetry-ingest/index.ts&ezbr_sha256=<sha>`

   Both use the same body (`application/vnd.denoland.eszip` with the envelope bytes)
   and require a 2xx response.
5. `GET`s the function record and requires `ezbr_sha256` to equal the expected
   envelope SHA-256.
6. `GET`s `.../functions/telemetry-ingest/body` with `Accept: application/octet-stream`
   into memory (no temp file), hashes the downloaded bytes in memory, prints the
   stored body's byte count and SHA-256, and requires it to equal the mandatory
   `-ExpectedBodySha256`.
7. Sends one unauthenticated `POST {}` to
   `https://<project-ref>.supabase.co/functions/v1/telemetry-ingest` and requires
   HTTP `401` with the exact body `{"error":"unauthorized"}`.

Management API requests do not follow redirects; a 3xx response is treated as a
failure. The script never sets or deletes function secrets, never touches the
database, and never pauses or restores the project.

### 4. Confirm the two digest readbacks

From the `-Apply` output, confirm both:

- `Record readback: ezbr_sha256=1f059e40...f233 (matches)` — the provider's stored
  metadata names the envelope that was uploaded.
- `Stored body: 5697390 bytes, SHA-256 5c79941267241b77577a0a00b59fce2ce89a88db546f9246c39ecfdd06d151dd`
  — the stored body is the recorded raw ESZIP bundle.

Both checks are enforced by the script: `-ExpectedBodySha256` is mandatory, so a
missing or mismatched stored-body digest exits non-zero. A metadata match alone is
not enough; the body readback is a separate check because the stored body is the raw
bundle rather than the compressed envelope.

### 5. Mandatory post-deploy verification and runtime checks

After every `-Apply`, whether a deploy or a rollback, the verification in items 1
and 2 is mandatory and must pass before the deployment is considered complete. The
script's final probe covers only the no-token check; the wrong-token check must be
run separately, and neither probe verifies the project's settings for you.

1. **No token -> 401.** Already done by the script's final step:
   `POST https://<project-ref>.supabase.co/functions/v1/telemetry-ingest` with body
   `{}` and no token header must return HTTP `401` with body
   `{"error":"unauthorized"}`. If the script exits non-zero at this probe, the
   deployment has not passed verification.

2. **Wrong token -> 401 (mandatory).** Using curl, send `{}` with the telemetry
   header set to a deliberately wrong value:

   ```bash
   curl -sS -i -X POST "https://<project-ref>.supabase.co/functions/v1/telemetry-ingest" \
     -H "Content-Type: application/json" \
     -H "x-ledgerful-telemetry-token: deliberately-wrong" \
     --data '{}'
   ```

   Require HTTP `401` with body `{"error":"unauthorized"}`.

   For both no-token and wrong-token checks, require the handler's exact body, not
   merely HTTP `401`: if `verify_jwt` is left on, Supabase's gateway returns HTTP
   `401` with its own body (for example `{"code":401,"message":"Missing authorization header"}`),
   which is distinguishable from the handler's `{"error":"unauthorized"}`.

   If either refusal check returns anything other than HTTP `401` with the handler's
   exact `{"error":"unauthorized"}` body, do not route traffic to the deployment;
   treat it as a failed deployment or failed rollback and follow Step 7 only if its
   preconditions are met, otherwise stop and require a separately verified recovery
   plan.

3. **One valid submission only if the operator intends a real row.** A valid
   submission writes a row to `telemetry_events`. Do not send one merely as a
   connectivity poke if the project must stay row-free. If a real test row is
   intended, send one payload with the valid ingest token header
   (`x-ledgerful-telemetry-token: <ingest-token>`), containing all required fields
   (`schema_version` 1, `anonymous_id` UUID, `client_version`, `platform`,
   `sent_at`, `window_start`, `window_end`, `command_counts`, `features_enabled`,
   `active_days_in_window`). Require HTTP `204` and then check that exactly one
   matching row exists.

An unknown field sent with a valid token and with `"schema_version": 1` in the JSON
body is rejected with HTTP `400` and `{"error":"Unknown field: <name>"}`; a body
without `"schema_version": 1` is rejected first with HTTP `400` and
`{"error":"Unsupported schema version"}`. The unknown-field rejection was verified
in the proof and is a useful non-writing sanity check when the operator wants one.

### 6. What each failure means

The script prints one line to standard error and exits non-zero on any failure.

| Failure | Meaning and action |
|---|---|
| Envelope size or SHA-256 mismatch | Wrong, truncated, or altered local file. No network request was made. Re-obtain the verified local copy from the owner and re-verify it against `SHA256SUMS` and its pinned digests. |
| `SUPABASE_ACCESS_TOKEN` missing with `-Apply` | Set the environment variable in the operator's shell; nothing was sent or changed. |
| `SUPABASE_ACCESS_TOKEN` contains whitespace or control characters | The value is malformed or contains an injection attempt. The script refuses before sending; fix the environment value without printing it. |
| Management API `401`/`403` on the initial record lookup | The script stopped before uploading. Check the token and project permissions without printing the token. |
| Management API `401`/`403` on upload | The API refused the upload. Check the target and credentials before retrying. |
| Management API `401`/`403` on a record or stored-body readback after upload | The active function may already have changed. Treat the deployment as unverified. Restore read access, reconcile the active version and digests, and follow Step 7 if recovery is needed. |
| Management API `3xx` | Redirects are deliberately not followed. Inspect the URL and project ref; do not blindly follow. |
| First record read status other than 2xx or 404 | Could not determine whether to create or update. Check the token, project ref, and provider status; nothing was deployed. |
| Non-2xx upload response | `4xx` usually means wrong project ref, URL, parameters, or content type. `5xx` may be transient provider trouble or a project still coming up after restore. Do not assume success; read the function record before deciding whether to retry. |
| Record readback lacks or mismatches `ezbr_sha256` | The provider record does not name the uploaded envelope. Do not route traffic to it; treat the deploy as failed and follow Step 7 only if the rollback preconditions are met; otherwise stop and require a separately verified recovery plan. |
| Stored body byte count or SHA-256 mismatch | The stored body is not the recorded raw ESZIP bundle. Do not run ingestion tests; follow Step 7 only if the rollback preconditions are met; otherwise stop and require a separately verified recovery plan. |
| Runtime probe not `401`, or body differs from `{"error":"unauthorized"}` | A `404` with a platform `NOT_FOUND` body usually means the function slug is absent or the URL is wrong. With `verify_jwt` left on, the Supabase gateway returns HTTP `401` with its own body (for example `{"code":401,"message":"Missing authorization header"}`), distinguishable from the handler's `{"error":"unauthorized"}`; fix the `verify_jwt` function setting. On this unauthenticated probe, auth is checked before quotas, so a `503` with `rate limiter unavailable` there means token enforcement is off (`TELEMETRY_REQUIRE_TOKEN` disabled) and the strict limiter is active without a working Upstash configuration; if token enforcement is on, the probe returns `401` before quotas run. A `400` with `Unsupported schema version` can mean token enforcement is off and the empty probe reached payload validation; a `200`/`204` would also mean missing-token auth was not enforced. Check the function settings and runtime logs. Do not route traffic to the deployment; follow Step 7 only if its preconditions are met, otherwise stop and require a separately verified recovery plan. |
| Valid submission returns `400` | Payload validation rejection; read the JSON error (for example unknown field with `schema_version` 1, or schema version). |
| Valid submission returns `503` `rate limiter unavailable` | Strict rate limiter is active and Upstash is missing or failing; fix the limiter configuration rather than disabling strictness in production. |
| Valid submission returns `429` | Quota exceeded (global per-minute/day or per-IP per-minute). |
| Valid submission returns `500` | Handler database insert failed, often PostgREST readiness after a restore (see below). Check rows and REST readiness before retrying. |

### 7. Rollback

Before any deploy, note the `Current function version` line printed by the script
(or `none (function absent, HTTP 404)` for a first deploy) together with the
envelope's `ezbr_sha256` and raw bundle SHA-256 in the change record. The version
number is recorded for the audit trail only: Supabase Edge Functions do not provide
a restore-by-version control, and each deploy overwrites the active bundle and
increments the version counter.

A first deploy has no previous version and therefore no rollback target. For an
existing deployment, the only rollback documented in this procedure is an
authorized redeploy of a retained previous validated envelope through
`scripts/deploy-telemetry-prebuilt.ps1`. It requires all of the following:

1. **Authorization.** The rollback is explicitly authorized and recorded before
   any `-Apply`.
2. **Retained previous validated envelope with independent digests.** The previous
   envelope is retained locally, together with its own previously recorded
   `-ExpectedSha256`, `-ExpectedBytes`, and `-ExpectedBodySha256`, independently
   verified from that envelope's retained checksum manifest and validation records
   (not inferred from the current deploy or from the version number). Re-verify the
   retained file as in Step 1. If no previous known-good envelope is available, including after a stock
   CLI cutover or if it was not retained, stop before overwriting the working
   deployment and require a separately verified recovery plan.
3. **Mandatory preflight before rollback.** Before any `-Apply` for the rollback,
   confirm token enforcement is `true` on the intended project as required in
   Step 3 (`TELEMETRY_REQUIRE_TOKEN=true`, checked independently of this script).
   If that cannot be confirmed, do not apply the rollback.
4. **Apply via the update route.** Run the Step 2 dry run with the retained
   envelope and its previous digests, check the printed requests, then run
   `-Apply` with the same arguments. Because the function already exists, the
   script's first `GET` returns 2xx and it selects the update route (`PATCH`). The
   script enforces the envelope size and SHA-256, the record `ezbr_sha256`
   readback, the stored-body digest, and its no-token probe.
5. **Mandatory post-apply verification.** After the rollback `-Apply`, complete
   all mandatory post-deploy verification in Step 5, including refusal of a missing
   token and of a deliberately wrong token (both HTTP `401` with the handler's
   exact `{"error":"unauthorized"}` body), and reconfirm token enforcement is
   `true` on the intended project. The rollback is not complete until these pass.

Never roll back with the stock CLI or an older copy of
`scripts/deploy-0077-telemetry.ps1`. Earlier copies could reset credentials
and apply migrations. The
prebuilt deploy script does not read or verify token-enforcement settings, does
not run the wrong-token check, and cannot guarantee that a rollback is safe or
successful. Rollback has not been exercised in the proof, and the update route has
been shown only with an identical envelope (see below). The verified envelope for
the current deploy is the private operator-managed local copy described above;
retain each deployed envelope and its independent digest pair before the next
deploy if a rollback may be needed.

## Required settings and rate limiter

The script does not set, change, or delete secrets or environment settings. Configure
them separately through the project's approved secret-management process. Never
write secret values into the repository, this document, or command transcripts.

Settings read by `supabase/functions/telemetry-ingest/handler.ts` and the function:

| Setting | Purpose and production expectation |
|---|---|
| `TELEMETRY_INGEST_TOKEN` | Current accepted ingest token. Set it explicitly in production; do not rely on the handler's built-in fallback when unset. |
| `TELEMETRY_INGEST_TOKEN_PREV` | Optional comma-separated previous token(s), at most two, for rotation. |
| `TELEMETRY_REQUIRE_TOKEN` | Must be `true` in production so missing tokens are refused with `401`. Setting `false`, `0`, or `optional` permits missing-token requests; do not use that in production. When unset, the handler defaults to required. |
| `LEDGERFUL_TELEMETRY_STRICT` | Leave unset or truthy in production. Strict is the default; `false`/`0` only soft-fails when `ENVIRONMENT` (or its `DENO_ENV` fallback when `ENVIRONMENT` is unset) is `development`, `dev`, or `local`. **Never set the soft-fail pair in production.** |
| `ENVIRONMENT` | Leave as production/unset in production. `development`/`dev`/`local` combined with strict off enables the non-production soft-fail. |
| `DENO_ENV` | Fallback checked by the handler only when `ENVIRONMENT` is unset; the same `development`/`dev`/`local` values combined with strict off enable the non-production soft-fail. Never use that combination in production. |
| `UPSTASH_REDIS_REST_URL` | Upstash REST endpoint for the strict rate limiter. Required in production. |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash REST token. Required in production; never print or store it. |
| `SUPABASE_SERVICE_ROLE_KEY` / `SERVICE_ROLE_KEY` | Database insert credentials. The handler prefers the platform-injected `SUPABASE_SERVICE_ROLE_KEY` and falls back to `SERVICE_ROLE_KEY`. |

With strict rate limiting active (the production requirement), the handler returns
`503 {"error":"rate limiter unavailable"}` when the limiter is not configured or an
Upstash call fails. In a development environment only, setting
`LEDGERFUL_TELEMETRY_STRICT=false` and `ENVIRONMENT=development` (or `DENO_ENV`
fallback when `ENVIRONMENT` is unset) allows requests to proceed without the
limiter; that soft-fail was used on the personal test project only because it has no
rate-limiter service. Do not copy that pair to production.

## Readiness caveat after a project restore

A project restored from pause may report active before its REST layer is ready. In
the proof, the first authenticated insert immediately after restore returned `500`
with zero rows; a direct REST insert at the same point returned
`503 PGRST002` ("Could not query the database for the schema cache. Retrying."). A
second run after a schema reload and a short wait succeeded. Treat a `500` on the
first submission after a restore as a possible readiness gap, not automatically as a
bundle fault. Wait for REST readiness (and reload the schema if needed) before
running runtime checks. The handler returns a plain `500` with no retry hint, so
confirm whether the client retries before relying on automatic recovery.

## What this procedure has NOT been proven on

- The product project. It was never called, and its ref must only be supplied by
  the operator as a parameter.
- Replacing one bundle with a different one. The update route
  (`PATCH .../functions/telemetry-ingest?...`) was exercised once on a personal
  test project on 2026-12-15: after a create (201, version 1), a second create
  was refused with 400 `Duplicated function slug`, and the `PATCH` with the same
  envelope returned 200, version 2, with the stored `ezbr_sha256` and the stored
  body digest both equal to the expected values and the runtime still answering
  401 to an unauthenticated request. That shows the route and the readbacks work
  for an existing function. It does not show a rollback or an upgrade between
  two different envelopes.
- The rate limiter on the managed runtime. The personal test project had no Upstash
  service; the soft-fail pair was used, so strict `503` and quota paths were not
  exercised there.
- Authenticated ingestion and database writes on the product project. One valid
  submission on a personal test project returned `204` and wrote one matching row;
  that is a personal-project result only.
- The managed source bundler's lock enforcement. This procedure avoids that path
  rather than proving it.
- Rollback by authorized redeployment of a retained previous validated envelope
  through the update route, including its mandatory preflight that token
  enforcement is `true` on the intended project and its mandatory post-apply
  verification that missing and incorrect tokens are refused. No stock CLI or
  older-commit deploy script is a rollback path (see Step 7).
- A rebuild from a moving branch or arbitrary replacement envelope. Verify each
  candidate against the pinned values before use.
- Automatic backup or hosted retention of the private local copy.

## Evidence

- Proof run (public, attempt 1): [ledgerful-verification run 49460176916](https://github.com/Ryan-AI-Studios/ledgerful-verification/actions/runs/49460176916)
- Proof branch/repository: `Ryan-AI-Studios/ledgerful-verification`, branch
  `proof/telemetry-ezbr-retained`
- The verified archive was artifact `16841569868` from run `49460176916`.
  Its hosted copy expired at `2026-12-16T04:05:51Z`.
- The proof used source `5eb9559a8ccd238c519847ef35960b6b3478fbca`.
  The [PR 109](https://github.com/Ryan-AI-Studios/ledgerful-frontend/pull/109)
  squash `f3bf96fd986ae7579abbcf6ca42ceeb601c54c17` has the same
  telemetry function subtree, `0877a7360d33e7b2a2acda4ada02e1370f8578a8`.

- Supabase prebuilt update API reference:
  [Update a function](https://supabase.com/docs/reference/api/v1-update-a-function)
