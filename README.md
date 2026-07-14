# URL Shortener

A URL shortener I built as a take-home exercise, with a focus on three things I wanted to get right: codes that can never collide (provably, not probabilistically), proper SSRF protection on submitted URLs, and a deliberate stance on what happens when the same URL is shortened twice.

Stack: Node.js + TypeScript, Express 5, SQLite (`better-sqlite3`), Vitest + Supertest for tests. I picked SQLite on purpose — it keeps the whole thing runnable with `npm install && npm run dev`, no Docker or external services, and the atomic counter I need for code generation comes for free with `AUTOINCREMENT`.

## Getting started

Requires Node.js 18+.

```bash
npm install
npm run dev        # development with auto-reload
```

Or a production-style run:

```bash
npm run build
npm start
```

Server comes up on `http://localhost:3000`. Config is via env vars (see `.env.example`):

| Variable        | Default                 | What it does                           |
|-----------------|-------------------------|----------------------------------------|
| `PORT`          | `3000`                  | HTTP port                               |
| `DATABASE_PATH` | `./data.sqlite`         | SQLite file, `:memory:` for ephemeral   |
| `BASE_URL`      | `http://localhost:PORT` | Base for the short URLs returned        |

## Tests

```bash
npm test                  # everything (51 tests)
npm run test:unit         # base62 codec + SSRF validator
npm run test:integration  # full HTTP round-trips
```

The integration tests inject a fake DNS resolver and run against an in-memory database, so the suite never touches the network and needs zero setup.

## API

### POST /shorten

```bash
curl -s -X POST http://localhost:3000/shorten \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com/landing", "alias": "summer-sale"}'
```

`alias` is optional (3–32 chars, `[A-Za-z0-9_-]`). Responses:

- `201` — created, returns `{ code, shortUrl, longUrl }`
- `400` — malformed body, bad URL syntax, or invalid alias format
- `409` — alias already taken (or reserved: `shorten`, `health`)
- `422` — URL rejected by the SSRF policy

### GET /{code}

Returns `301` with the original URL in `Location`, or `404` if the code doesn't exist.

### GET /health

Liveness check, returns `{"status":"ok"}`.

## How it's structured

```
src/
├── index.ts                    # bootstrap
├── app.ts                      # app factory (DI) + central error handler
├── config.ts
├── db/database.ts              # connection + schema
├── routes/urlRoutes.ts
├── controllers/urlController.ts
├── services/urlService.ts      # business rules
├── repositories/urlRepository.ts  # all SQL lives here
├── security/urlValidator.ts    # SSRF validation
├── lib/base62.ts               # codec
└── errors.ts                   # typed errors → HTTP statuses
```

Routes → controller → service → repository, each layer only knowing about the one below it. The app factory takes the database and the DNS resolver as injected dependencies, which is what makes the tests hermetic.

## Design decisions and trade-offs

### Why the codes can never collide

I didn't want random strings or truncated hashes — those only make collisions *unlikely*, and then you need check-and-retry loops to paper over the gap. Instead, every code is the Base62 encoding of the row's `AUTOINCREMENT` id:

1. SQLite with `AUTOINCREMENT` guarantees ids are strictly increasing and never reused, even after deletes. The id sequence is injective.
2. Positional Base62 is a bijection between non-negative integers and their canonical digit strings (same argument as decimal notation).
3. An injective sequence composed with a bijective encoding is injective. Two rows can't share a code. Done — no randomness, no birthday paradox, nothing to retry.

There's one hole I had to plug: a custom alias could equal a code the generator would emit *later* (alias `abc` is exactly `encode(39134)`). So when an alias looks like a canonical future code, the repository bumps the sequence past its numeric preimage in the same transaction — the generator just skips that value forever. There's an integration test for exactly this case.

The honest downside of sequential codes: they're enumerable. Anyone can walk `/1`, `/2`, `/3` and see creation order and volume. If that mattered in production I'd compose the sequence with a keyed bijective permutation (a small Feistel network over 64 bits) before encoding — codes then look random while the zero-collision proof still holds, because a bijection composed with a bijection stays bijective.

### 301 vs 302

I return `301 Moved Permanently` because mappings in this design are immutable — a code never changes its target, so letting browsers and CDNs cache the redirect is free origin offload. The trade-off is real though: cached 301s bypass the server entirely, so server-side click counting undercounts. If analytics were the priority (and given my duplicate strategy below, they might be), I'd flip to `302`/`307` and eat the extra origin traffic. It's a one-line change and I'd make it per-deployment, not per-URL.

### Duplicates create new codes on purpose

Submitting the same long URL twice (without an alias) gives you two different codes. There's no lookup-by-long-URL anywhere and no unique constraint on `long_url` — this is intentional, not an oversight. If two marketing campaigns point at the same landing page, they should get separate codes so their clicks can be attributed separately. Deduplicating would collapse them into one indistinguishable counter. The cost is extra rows for repeat submissions, which is cheap next to the analytical value.

If I needed both behaviors I'd add an opt-in `Idempotency-Key` header (or an `idempotent: true` flag) rather than making dedup the default.

### SSRF validation

Every submitted URL goes through `security/urlValidator.ts` before it's stored:

- only `http`/`https` schemes; `file:`, `javascript:`, `gopher:` etc. are out
- no embedded credentials (`user:pass@host`)
- `localhost` and `*.localhost` rejected by name
- literal IPs checked against blocked ranges before any DNS — and because the WHATWG URL parser normalizes decimal/hex/octal hosts, obfuscations like `http://2130706433/` resolve to `127.0.0.1` and get caught
- otherwise, DNS resolution with a 5s timeout, checking **every** A/AAAA record — a mixed public+private answer is rejected, which closes the round-robin trick

Blocked ranges: loopback, RFC 1918, link-local (including the cloud metadata IP `169.254.169.254`), CGNAT, unspecified, multicast, IPv6 ULA/link-local, IPv4-mapped and NAT64 forms, and the documentation/test nets.

The known residual risk is DNS rebinding (TOCTOU): a hostname can resolve clean at submit time and flip to a private IP later. I accepted that here because this service only *redirects* — the final request is made by the visitor's browser from their network, not by my infrastructure. If this service ever fetched URLs itself (previews, screenshots), I'd pin the validated IP at fetch time and re-validate on every fetch.

One more thing worth naming: any shortener is an open redirect by design. In production I'd layer on rate limiting, a domain blocklist, and something like the Safe Browsing API before letting the public create links.

### Scaling the counter

A single SQLite sequence is obviously a single-writer bottleneck. The migration path I'd take, in order: move to Postgres sequences (same injectivity argument holds), then if one database isn't enough, hand out id *ranges* to app nodes (node grabs a block of 10k ids, allocates locally, comes back for more) or go Snowflake-style with timestamp + node-id + counter ids. All of these preserve the never-reused property the collision proof depends on. Reads scale independently — redirects are a single indexed lookup and cache extremely well.

## What I'd do next

- Click tracking (switch to 302, log asynchronously)
- Rate limiting and abuse controls
- Structured logging and metrics
- TTL / expiring links, which would need the 301 decision revisited
