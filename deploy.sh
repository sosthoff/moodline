#!/usr/bin/env bash
# Deploys the site to Cloudflare Pages (project "moodline" -> https://moodline-9rj.pages.dev).
# Needs a Cloudflare login: `npx wrangler login` once.
set -euo pipefail
cd "$(dirname "$0")"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
cp -R index.html css js manifest.webmanifest icon.svg apple-touch-icon.png "$OUT"/
npx -y wrangler@4 pages deploy "$OUT" --project-name moodline --branch main --commit-dirty=true
