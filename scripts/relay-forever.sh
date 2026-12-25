#!/usr/bin/env bash
# Keep the Sim Hours relay running through an hour-long market run: if it exits, wait 30 s (Sim
# Hours hands calls to a dead long-poll for about that long) and start it again. State is on disk
# (runtime/simhours/sessions/), so a restarted relay carries on the same run.
# Run: scripts/relay-forever.sh >> runtime/simhours/relay-forever.log 2>&1 &
cd "$(dirname "$0")/.."
while true; do
  echo "[relay-forever $(date -u +%FT%TZ)] starting"
  NODE_USE_ENV_PROXY=1 node --env-file-if-exists=.env src/cli/relay.ts
  echo "[relay-forever $(date -u +%FT%TZ)] relay exited ($?); restarting in 30 s"
  sleep 30
done
