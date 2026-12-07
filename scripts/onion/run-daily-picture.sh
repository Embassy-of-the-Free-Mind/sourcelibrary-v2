#!/bin/bash
# launchd entry point for onion-daily-picture.mjs. Runs from the main checkout (it auto-pulls main),
# loads the production env with semicolons (zsh && silently fails), and logs to ~/.onion-daily/log.
set -u
REPO="${SOURCELIBRARY_REPO:-$HOME/sourcelibrary}"
mkdir -p "$HOME/.onion-daily"
cd "$REPO" || exit 1
set -a; source .env.production.local; set +a
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
echo "--- $(date -u +%FT%TZ)" >> "$HOME/.onion-daily/log"
node scripts/onion/onion-daily-picture.mjs "$@" >> "$HOME/.onion-daily/log" 2>&1
