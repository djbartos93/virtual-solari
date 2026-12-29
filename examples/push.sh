#!/bin/sh
# Shows the outcome of a job on a board. Needs a "webhook" source called "jobs" with a token.
#   SOLARI_URL=http://solari.lan:8080 SOLARI_TOKEN=... ./push.sh "Backup" ok
set -eu
title=$1
level=${2:-info}   # off, ok, info, warn or error
printf '{"title":"%s","level":"%s"}' "$title" "$level" |
  curl -fsS "$SOLARI_URL/api/v1/hooks/jobs" -H "X-Webhook-Token: $SOLARI_TOKEN" -H 'Content-Type: application/json' --data-binary @-
