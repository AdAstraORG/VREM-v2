# bots — the VREM community chat bot (MPR family)

One long-lived, zero-dependency process per host: it consumes VREM-NET's
`/stream` (SSE, plain fetch) and posts `es-VE` alerts with the predicted
intensity band and the seconds-to-S-wave to each community's Discord webhook.
One config block per community; N communities can share one process.

**The contract is [`../docs/chat-bot.md`](../docs/chat-bot.md)** — what gets
posted, the dedupe and gate rules, quiet hours, upstream-loss behaviour, and
the `Sender` seam that keeps an MPR plugin wrapper a thin adapter. `repos/MPR`
is read-only family reference.

## Run

```sh
cp bots/config.example.json bots/config.json   # then edit: real webhook, real location
bun bots/vrem-bot --config bots/config.json
```

`config.json` is gitignored. Missing or invalid config refuses to start with
the reason on stderr. Runtime is Bun (decision D4); the only imports outside
`bots/` are `physics/` and `net/src/types.ts` — the house drift-protection
pattern (import the reference, never re-declare it).

## Tests

```sh
cd bots && bun test
```

No network anywhere: the stream and the webhook are injected fakes. The
suite is wired into `tool/verify.sh` as the `bots` entry (skipped cleanly
when `bots/test` or bun is absent).