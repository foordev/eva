# apps/relay

Not built yet, on purpose. The relay is M2: an outbound-only WebSocket endpoint
the runner dials, a pairing flow, a queue with a ten minute TTL, and the
Telegram channel. Nothing here in M0 or M1, because the loop has to be worth
reaching before it is reachable.

Design: [../../reference/01-architecture.md](../../reference/01-architecture.md).
