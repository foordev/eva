# apps/ui

The local page, served by the runner on 127.0.0.1 (`eva page`). Plain files, no
build step, no framework, no Electron.

| File | What it is |
| --- | --- |
| `page.html` | the frame: header, two rails, the presence, the thread, the composer, the status bar |
| `style.css` | the visual language: near-black navy, hairlines, wide-tracked caps, violet for eva, cyan for data, amber only for a card that needs a decision |
| `face.js`, `face.css` | the presence: a head drawn as geometry, two eyes that blink on an irregular interval and follow the pointer, a mouth of bars driven by the streaming text. Nine states, one look each, one static frame under `prefers-reduced-motion` |
| `app.js` | the page: SSE from the runner, no optimistic states, a watchdog that turns two seconds of silence into `offline`, and cards it can only render, never mint |
| `preview.html`, `preview.js`, `preview.css` | a developer view of the nine states side by side, using the same `face.js`. It renders states, never cards, and talks to nothing |

What the page is not: the dashboard (`eva ui`, a separate route that writes keys
and has no approval routes), and a place that can show the microphone open. The
mic is opened only by a push-to-talk gesture, and voice is not in this build, so
the page carries no mic control at all rather than one that does nothing.

Design: [../../reference/05-presence.md](../../reference/05-presence.md) and
[../../reference/03-roadmap.md](../../reference/03-roadmap.md).
