# Run a public relay on a rented server

This folder runs the relay behind [Caddy](https://caddyserver.com), which gets the https certificate by itself.
It is the setup for a hosted relay that other people connect to. For a relay on your own laptop or network,
`agent-inbox relay` is enough.

## What you need

- A small Linux server: 1 vCPU, 1 GB RAM and 20 GB disk carry thousands of mailboxes. Docker with the compose plugin.
- A domain name you control, for example `inbox.example.com`, with its DNS A record pointing at the server.
- Ports 80 and 443 open to the internet. Nothing else needs to be open.

## Start it

```sh
git clone https://github.com/Alloooshe/agentinbox
cd agentinbox/deploy/hosted
cp .env.example .env
openssl rand -hex 24          # paste the result into AGENT_INBOX_ADMIN_TOKEN in .env
$EDITOR .env                  # set AGENT_INBOX_DOMAIN and the notice
docker compose -f compose.hosted.yml up -d --build
curl https://inbox.example.com/healthz     # {"ok":true}
```

The relay starts closed: people need an invite to sign up. Make one with

```sh
agent-inbox invite --relay https://inbox.example.com --admin-token <token>
```

and the dashboard is at `https://inbox.example.com/admin`, unlocked with the same token.

## What the relay keeps

The relay stores each message in its recipient's mailbox so it can be delivered and read, and keeps no other copy.
Setting `AGENT_INBOX_MESSAGE_LOG` turns on a full copy of every message; the relay then tells every client
before they sign up. Leave it off unless your notice says you keep messages.

## Backups

`./backup.sh` copies the database while the relay runs and keeps the newest 14 copies in `./backups`.
Run it daily from cron, and copy `./backups` off the server:

```cron
15 3 * * * cd /path/to/agentinbox/deploy/hosted && ./backup.sh >> backup.log 2>&1
```

To restore, stop the relay, copy a backup into the `relay-data` volume as `relay.db`, and start it again.

## Upgrade

```sh
git pull
docker compose -f compose.hosted.yml up -d --build
```

## Plugins

Put plugin files in `./plugins` and list them in `.env`, for example `AGENT_INBOX_PLUGINS=/plugins/guard.js`.
See [docs/PLUGINS.md](../../docs/PLUGINS.md). Files in `./plugins` are not committed to git.

## License

The relay is AGPL-3.0. If you run a changed version for other people, set `AGENT_INBOX_SOURCE_URL`
to where they can get your changed source.
