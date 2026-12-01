#!/usr/bin/env bash
# Refresh committed CSP hashes under a Linux Node image.
#
# This is the *canonical* refresh path: CI's required `build` job runs on
# ubuntu-latest and Vercel builds on Linux, so the committed manifest must be
# derived on Linux (option C - one canonical build platform). Windows output is
# byte-identical after the platform-independent export work (palette tokens in
# `lab()`, normalised RSC payload paths), and csp-parity-cross-platform proves it
# on every run.
#
# Hides local .env* so hashes match GitHub Actions (no secrets/.env.local).
# Prefer image node:24-bookworm to match .github/workflows/ci.yml node-version: 24.
set -euo pipefail
cd /app
node -v
npm -v

bak_suffix=".__cspbak"
for f in .env .env.local .env.development .env.development.local .env.production .env.production.local; do
  if [[ -f "$f" ]]; then
    mv "$f" "${f}${bak_suffix}"
  fi
done

restore() {
  for f in .env .env.local .env.development .env.development.local .env.production .env.production.local; do
    if [[ -f "${f}${bak_suffix}" ]]; then
      mv "${f}${bak_suffix}" "$f"
    fi
  done
}
trap restore EXIT

export UPDATE_CSP_MANIFEST=1
export CSP_REFRESH=1
export NEXT_TELEMETRY_DISABLED=1
# Match GitHub Actions: Next.js changes some emission when CI=true.
# CSP_REFRESH lets build-with-csp.mjs write the committed file anyway.
export CI=true
unset VERCEL || true

npm ci
npm run build
