# Web Maker account server

One small Node process that gives a self-hosted Web Maker:

- **Invite-only sign-in** with a username and password. There is no signup page: people get in through a one-time link you create.
- **Sync** of saved creations and collections between a person's browsers.
- **Collab**: the real-time relay for the app's Collab button, for signed-in people only.

The app works without it. On load it asks its own origin for `/api/config`; if nothing answers, the Log in and Collab buttons never appear and everything stays in the browser. So the app and this server can be deployed in either order.

No framework and four dependencies (`ws`, `yjs`, `y-protocols`, `lib0`). Storage is SQLite through Node's built-in `node:sqlite`, which is why it needs Node 24.

## How it must be exposed

The server must be reachable at `/api/` **on the same origin as the app** (`https://code.ericrose.dev/api/...`), and **only** there.

- Never route `/api` on the preview host (`code-preview.ericrose.dev`). That origin runs untrusted code.
- The proxy must pass WebSocket upgrades and set `X-Forwarded-For`. Caddy does both by default.

Caddy, inside the existing `code.ericrose.dev` site block, before the static file handling:

```
handle /api/* {
	reverse_proxy 127.0.0.1:8787
}
```

Recommended in the same site block, since the app now holds a login:

```
header {
	Content-Security-Policy "frame-ancestors 'none'"
	X-Content-Type-Options nosniff
	Referrer-Policy strict-origin-when-cross-origin
}
```

(`frame-ancestors 'none'` stops other sites from framing the app. Do not add it to the preview host: the app frames the preview.)

## Setup

1. Copy `.env.example` to `.env`. It holds no secrets.
2. Create the data directory, owned by uid 1000: `mkdir -p data && sudo chown 1000:1000 data`
3. Start it: `docker compose up -d --build`
4. Add the Caddy route above and reload Caddy.
5. Invite yourself (see below) and open the link.

Check: `curl -s https://code.ericrose.dev/api/config` should print `{"accounts":true,"collab":true,"user":null}`.

## Accounts

All of these are one line, run in this directory. They work while the server is running.

- **Invite someone:** `docker compose exec webmaker-accounts node server.js invite their-username "Their Name"`
  Prints a link. Send it to them: they open it, choose their own password and are signed in. It works once and for 7 days. Treat it like a password until it is used.
- **Forgotten password:** `docker compose exec webmaker-accounts node server.js reset their-username`
  Prints a new one-time link. Their old password keeps working until they use it; using it signs them out everywhere else.
- **Lock someone out:** `docker compose exec webmaker-accounts node server.js disable their-username`
  Takes effect at once and keeps their data. `enable` undoes it.
- **See who has an account:** `docker compose exec webmaker-accounts node server.js list`

Usernames are 2 to 32 characters: lowercase letters, digits, `-` and `_`. People can change their own password from the account button in the app, which signs out their other browsers.

## Day to day

- **Logs:** `docker compose logs --tail 50`
- **Update:** pull the repo, then `docker compose up -d --build`

## Data and backups

Everything is under `data/`:

- `webmaker.db` (plus `-wal`/`-shm` while running): accounts, sessions, creations.
- `backups/webmaker-YYYY-MM-DD.db`: a consistent snapshot the server writes itself once a day, newest 7 kept.

Back up `data/backups/`. Do not copy the live `webmaker.db` while the server runs; use the snapshots. To restore, stop the container, copy a snapshot over `webmaker.db`, delete the `-wal` and `-shm` files, start it again.

Collab rooms are held in memory only and disappear when the last person leaves or the server restarts.

## Limits

| What | Limit |
| --- | --- |
| One creation | 5 MB |
| Creations per account | 2000 |
| Requests per account | 600 a minute |
| Sign-in attempts per address | 20 a minute |
| Wrong passwords per username | 10, then a 15 minute pause |
| Password length | 10 characters minimum |
| Collab rooms at once | 50 |
| People per room | 12 |
| Session length | 90 days, renewed by use |

They are constants at the top of `server.js`.

## Security notes

- The session cookie is `HttpOnly`, `Secure`, `SameSite=Lax` and uses the `__Host-` prefix, so only `code.ericrose.dev` itself can set or read it.
- The preview host is a sibling subdomain, which browsers treat as the *same site* as the app. `SameSite` cookies therefore do not stop code in a preview from sending requests here. Every request that changes anything, and every WebSocket connection, is rejected unless its `Origin` header is exactly `PUBLIC_ORIGIN`. Keep that check if this file is ever changed.
- Passwords are stored as salted scrypt hashes; session and invite tokens are stored hashed. Nobody, including the operator, can read a password.
- Invite and reset links carry their token after the `#`, so it is never sent to Caddy or written to access logs.
- A wrong username and a wrong password get the same answer in the same time.
- The 15 minute pause after ten wrong passwords means someone who knows a username can keep that account from signing in for a while. Existing sessions are not affected.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `PUBLIC_ORIGIN` | `http://localhost:8787` | Exact origin of the app. Must be https unless localhost. |
| `DATA_DIR` | `./data` (`/data` in the image) | Database and snapshots. |
| `APP_PATH` | `/create/` | Where the app lives; sign-in returns here. |
| `COLLAB` | on | `off` disables the relay. |
| `HOST`, `PORT` | `127.0.0.1`, `8787` | Listen address (`0.0.0.0` in the image). |

## Local testing

```bash
node server/dev-proxy.js
```

serves the built app (`create/`, from the gulp build) and this server together on `http://localhost:4399/create/`, Make a test account with:

```bash
DATA_DIR=server/data-dev PUBLIC_ORIGIN=http://localhost:4399 node server/server.js invite alice
```
