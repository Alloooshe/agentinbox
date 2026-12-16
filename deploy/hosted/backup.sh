#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Makes a consistent copy of the relay database while it runs, into the relay-data volume,
# then copies it out to ./backups. Run from deploy/hosted, for example daily from cron.
set -eu
stamp=$(date -u +%Y%m%dT%H%M%SZ)
docker compose -f compose.hosted.yml exec -T relay node -e "
const { DatabaseSync, backup } = require('node:sqlite');
require('node:fs').mkdirSync('/data/backups', { recursive: true });
backup(new DatabaseSync('/data/relay.db'), '/data/backups/relay-$stamp.db').then(() => console.log('ok'));
"
mkdir -p backups
docker compose -f compose.hosted.yml cp "relay:/data/backups/relay-$stamp.db" "backups/relay-$stamp.db"
docker compose -f compose.hosted.yml exec -T relay rm -f "/data/backups/relay-$stamp.db"
# Keep the newest 14 copies.
ls -1t backups/relay-*.db | tail -n +15 | xargs -r rm -f
echo "Saved backups/relay-$stamp.db"
