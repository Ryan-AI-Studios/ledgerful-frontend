# Prebuilt telemetry-ingest deploy procedure

This document describes how a careful operator deploys a prebuilt `telemetry-ingest`
EZBR envelope to a Supabase project through the Management API prebuilt update route,
using `scripts/deploy-telemetry-prebuilt.ps1`. The script is dry-run by default and
does not set or delete secrets, touch the database, or pause/restore the project.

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

### Where the envelope comes from, and the open item

The envelope used in the proof is the single member `telemetry.ezbr` of artifact
`16841569868` from public proof run `49460176916` on branch
`proof/telemetry-ezbr-retained` of `Ryan-AI-Studios/ledgerful-verification`. The
artifact is a ZIP whose provider digest was verified when downloaded.

**OPEN ITEM for the owner:** that proof artifact expires at
`2026-12-16T04:05:51Z`. The public proof can be rebuilt deterministically by
re-running the retained-bundle proof from source, or the envelope can be retained
somewhere durable. No durable storage location has been chosen or created by this
procedure; the owner must decide where the verified `telemetry.ezbr` (or the means
to rebuild it on demand) lives. Until that is settled, treat the envelope as
available only while the proof artifact or a re-run is available.

### Operator prerequisites

- PowerShell 7 (`pwsh`), and no network calls until the dry run passes.
- A Supabase personal access token in the environment variable
  `SUPABASE_ACCESS_TOKEN`. The script reads it only from the environment, uses it
  only in the Management API `Authorization` header, and never prints it, places it
  on a command line, or writes it to disk. Do not paste the token into command
  arguments, logs, issues, or repository files.
- The target project ref, supplied as `-ProjectRef <project-ref>` (20 lowercase
  letters). There is no default project ref in the script or in this document; the
  operator supplies the intended project explicitly. The product project ref must
  not be hard-coded anywhere.
- A local copy of the verified envelope and its expected byte count and SHA-256.
- Supabase Management API network access for the operator's machine.

## Step-by-step

Use `<project-ref>` and `<path-to-telemetry.ezbr>` as placeholders throughout. Run
the script from the repository root.

### 1. Verify the local envelope size and SHA-256

Before invoking the script, confirm the local file is the pinned envelope:

```powershell
$envFile = '<path-to-telemetry.ezbr>'
(Get-Item -LiteralPath $envFile).Length
(Get-FileHash -LiteralPath $envFile -Algorithm SHA256).Hash.ToLowerInvariant()
```

Expected: `825942` bytes and
`1f059e4051226ff163823c203ad01c175eeab08671ade813385541ee6558f233`.
If either differs, stop; do not upload. Re-download or rebuild the envelope and
verify again.

### 2. Dry run

Run without `-Apply`. A dry run verifies the file, prints the exact requests it
would send (without the token), makes no network call, and exits `0`.

```powershell
pwsh -NoProfile -File scripts/deploy-telemetry-prebuilt.ps1 `
  -ProjectRef '<project-ref>' `
  -EnvelopePath $envFile `
  -ExpectedSha256 '1f059e4051226ff163823c203ad01c175eeab08671ade813385541ee6558f233' `
  -ExpectedBytes 825942
```

The dry run prints:

1. `GET https://api.supabase.com/v1/projects/<project-ref>/functions/telemetry-ingest`
   to record the current function version before deploying.
2. `POST https://api.supabase.com/v1/projects/<project-ref>/functions?slug=telemetry-ingest&name=telemetry-ingest&verify_jwt=false&entrypoint_path=file:///work/supabase/functions/telemetry-ingest/index.ts&ezbr_sha256=<sha>`
   with `Content-Type: application/vnd.denoland.eszip` and the envelope bytes.
3. A record readback, a stored-body readback, and an unauthenticated runtime refusal
   probe.

Check that the printed URL contains `telemetry-ingest`, `verify_jwt=false`, the
`file:///work/supabase/functions/telemetry-ingest/index.ts` entrypoint, and the
expected `ezbr_sha256`. Check that no token value appears in the output.

### 3. Record the current function version, then upload

Set `SUPABASE_ACCESS_TOKEN` in the current shell without writing it to a file or
command line, then run with `-Apply`. Passing `-ExpectedBodySha256` is recommended:
it makes the script fail if the stored body digest is not the recorded raw-bundle
digest.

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

1. Requires `SUPABASE_ACCESS_TOKEN`; fails with a one-line reason if absent.
2. Re-validates arguments and the local envelope size and SHA-256.
3. `GET`s the function record and prints the current version. Record this line
   (for example `Current function version: 3`) in the change record together with
   the envelope digest pair and the timestamp. If the function is absent it prints
   `Current function version: none (function absent, HTTP 404)`, meaning there is no
   earlier function version to roll back to.
4. `POST`s the exact envelope bytes to the update URL above with
   `Content-Type: application/vnd.denoland.eszip` and requires a 2xx response.
5. `GET`s the function record and requires `ezbr_sha256` to equal the expected
   envelope SHA-256.
6. `GET`s `.../functions/telemetry-ingest/body` into a temporary file, prints the
   stored body's byte count and SHA-256, requires it to equal
   `-ExpectedBodySha256` when supplied, and deletes the temporary file.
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
  — the stored body is the recorded raw ESZIP bundle. If `-ExpectedBodySha256` was
  not supplied, compare this printed value manually before continuing.

A metadata match alone is not enough; the body readback is a separate check because
the stored body is the raw bundle rather than the compressed envelope.

### 5. Runtime checks

The script's final probe already confirms the no-token refusal. Complete the
remaining checks manually as needed:

1. **No token -> 401.** Already done by the script's final step:
   `POST https://<project-ref>.supabase.co/functions/v1/telemetry-ingest` with body
   `{}` and no token header must return HTTP `401` with body
   `{"error":"unauthorized"}`.

2. **Wrong token -> 401.** Using curl, send `{}` with the telemetry header set to a
   deliberately wrong value:

   ```bash
   curl -sS -i -X POST "https://<project-ref>.supabase.co/functions/v1/telemetry-ingest" \
     -H "Content-Type: application/json" \
     -H "x-ledgerful-telemetry-token: deliberately-wrong" \
     --data '{}'
   ```

   Require HTTP `401` with body `{"error":"unauthorized"}`.

3. **One valid submission only if the operator intends a real row.** A valid
   submission writes a row to `telemetry_events`. Do not send one merely as a
   connectivity poke if the project must stay row-free. If a real test row is
   intended, send one payload with the valid ingest token header
   (`x-ledgerful-telemetry-token: <ingest-token>`), containing all required fields
   (`schema_version` 1, `anonymous_id` UUID, `client_version`, `platform`,
   `sent_at`, `window_start`, `window_end`, `command_counts`, `features_enabled`,
   `active_days_in_window`). Require HTTP `204` and then check that exactly one
   matching row exists.

An unknown field sent with a valid token is rejected with HTTP `400` and
`{"error":"Unknown field: <name>"}`; this was verified in the proof and is a useful
non-writing sanity check when the operator wants one.

### 6. What each failure means

The script prints one line to standard error and exits non-zero on any failure.

| Failure | Meaning and action |
|---|---|
| Envelope size or SHA-256 mismatch | Wrong, truncated, or altered local file. No network request was made. Re-obtain or rebuild the envelope and re-verify its pinned digests. |
| `SUPABASE_ACCESS_TOKEN` missing with `-Apply` | Set the environment variable in the operator's shell; nothing was sent or changed. |
| Management API `401`/`403` on the version read or upload | Missing, invalid, expired, or insufficient token. Nothing was deployed; check the token without printing it. |
| Management API `3xx` | Redirects are deliberately not followed. Inspect the URL and project ref; do not blindly follow. |
| Non-2xx upload response | `4xx` usually means wrong project ref, URL, parameters, or content type. `5xx` may be transient provider trouble or a project still coming up after restore. Do not assume success; read the function record before deciding whether to retry. |
| Record readback lacks or mismatches `ezbr_sha256` | The provider record does not name the uploaded envelope. Do not route traffic to it; follow rollback and investigate. |
| Stored body byte count or SHA-256 mismatch | The stored body is not the recorded raw ESZIP bundle. Do not run ingestion tests; follow rollback. |
| Runtime probe not `401`, or body differs from `{"error":"unauthorized"}` | A `404` with a platform `NOT_FOUND` body usually means the function slug is absent or the URL is wrong. `200`/`400` can mean token checking is not required (`TELEMETRY_REQUIRE_TOKEN` disabled) or platform JWT verification is on (`verify_jwt` not false). `503` with `rate limiter unavailable` means strict rate limiting is on and Upstash is not configured or not reachable. Check the function settings and runtime logs. |
| Valid submission returns `400` | Payload validation rejection; read the JSON error (for example unknown field or schema version). |
| Valid submission returns `503` `rate limiter unavailable` | Strict rate limiter is active and Upstash is missing or failing; fix the limiter configuration rather than disabling strictness in production. |
| Valid submission returns `429` | Quota exceeded (global per-minute/day or per-IP per-minute). |
| Valid submission returns `500` | Handler database insert failed, often PostgREST readiness after a restore (see below). Check rows and REST readiness before retrying. |

### 7. Rollback

Before any deploy, note the `Current function version` line printed by the script
(or `none (function absent, HTTP 404)` for a first deploy) together with the
envelope's `ezbr_sha256` and raw bundle SHA-256 in the change record.

To roll back, use whichever of these is available:

- **Redeploy the previously recorded envelope.** Run the same procedure with the
  previous envelope file and its previously recorded `-ExpectedSha256`,
  `-ExpectedBytes`, and `-ExpectedBodySha256`. This is why both digest pairs must be
  recorded before each deploy.
- **Restore the previous function version.** Use Supabase's function version
  controls with the version number recorded before the deploy, then verify the
  restored function with the no-token `401` probe and, if appropriate, a record and
  body readback.

Rollback has not been exercised in the proof. If the previous envelope was never
retained and the function version has since been overwritten, rollback depends on
the owner's retention decision in the open item above.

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
| `LEDGERFUL_TELEMETRY_STRICT` | Leave unset or truthy in production. Strict is the default; `false`/`0` only soft-fails when `ENVIRONMENT` is `development`, `dev`, or `local`. **Never set the soft-fail pair in production.** |
| `ENVIRONMENT` | Leave as production/unset in production. `development`/`dev`/`local` combined with strict off enables the non-production soft-fail. |
| `UPSTASH_REDIS_REST_URL` | Upstash REST endpoint for the strict rate limiter. Required in production. |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash REST token. Required in production; never print or store it. |
| `SUPABASE_SERVICE_ROLE_KEY` / `SERVICE_ROLE_KEY` | Database insert credentials. The handler prefers the platform-injected `SUPABASE_SERVICE_ROLE_KEY` and falls back to `SERVICE_ROLE_KEY`. |

With strict rate limiting active (the production requirement), the handler returns
`503 {"error":"rate limiter unavailable"}` when the limiter is not configured or an
Upstash call fails. In a development environment only, setting
`LEDGERFUL_TELEMETRY_STRICT=false` and `ENVIRONMENT=development` allows requests to
proceed without the limiter; that soft-fail was used on the personal test project
only because it has no rate-limiter service. Do not copy that pair to production.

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
- The rate limiter on the managed runtime. The personal test project had no Upstash
  service; the soft-fail pair was used, so strict `503` and quota paths were not
  exercised there.
- Authenticated ingestion and database writes on the product project. One valid
  submission on a personal test project returned `204` and wrote one matching row;
  that is a personal-project result only.
- The managed source bundler's lock enforcement. This procedure avoids that path
  rather than proving it.
- Rollback, either by redeploying a previous envelope or restoring a previous
  function version.
- Durability of the envelope: the proof artifact expires (see the open item).

## Evidence

- Proof run (public, attempt 1): [ledgerful-verification run 49460176916](https://github.com/Ryan-AI-Studios/ledgerful-verification/actions/runs/49460176916)
- Proof branch/repository: `Ryan-AI-Studios/ledgerful-verification`, branch
  `proof/telemetry-ezbr-retained`
- Envelope artifact: `16841569868` (expires `2026-12-16T04:05:51Z`)
- Source commit: `5eb9559a8ccd238c519847ef35960b6b3478fbca` (frontend draft PR #109,
  [ledgerful-frontend pull 109](https://github.com/Ryan-AI-Studios/ledgerful-frontend/pull/109))
- Coordinator receipt: `C:/dev/coordinated/conductor/receipts/frontend-telemetry-edge-proofs-2026-12-14.md`
- Supabase prebuilt update API reference:
  [Update a function](https://supabase.com/docs/reference/api/v1-update-a-function)
