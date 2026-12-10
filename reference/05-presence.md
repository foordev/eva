# Presence: what the reference shows, and what we take from it

## The reference

A Facebook reel, 10 seconds, posted by Reznikov Engineering. Caption: "I am developing an AI assistant for small businesses after developing one for me and sharing the process." Around 3.3k views and 94 reactions when I looked at it.

What is on screen, frame by frame: a dark starfield, a glowing particle orb sitting inside a thin ring, the wordmark **Kalmax** in the top left, and "Coming soon" underneath. The orb stirs, then the caption changes to "I am here, Ruben." The only spoken line in the whole clip is "I'm here, Ruben." It ends on "Follow to get the free version".

What it is: a teaser, not a demo. There is no screen recording of the thing doing anything, no product surface, no feature list. The one thing it sells is presence: a named entity that knows your name and answers out loud.

## What we take from it

- **A name and a character.** eva, not "the assistant". One name in the tray, the bot, the repo and the conversation.
- **It greets me by name when it comes up**, and that greeting reflects real state, not a canned string. "I'm here" means the runner is connected and ready.
- **Voice out is a first-class output**, not an accessibility feature bolted on later.
- **An ambient visual that shows state.** The orb in the reference is doing exactly one job: showing that something is alive. Ours has to show more: idle, listening, thinking, acting, waiting for approval, speaking.

## Where eva beats it

The reference is a promise. eva is the part after the promise.

| Reference | eva |
| --- | --- |
| A teaser with "coming soon" | Ships in milestones, usable from M2 |
| Presence with no demonstrated capability | Real tools on the real machine: files, shell, screen, apps |
| One spoken line | Conversation with memory that survives a restart |
| Phone unstated | Telegram from the phone, laptop at home |
| Trust unstated | An approval card with the literal command before anything destructive runs |
| Closed | My code, and the model is a config line |

## The presence layer, concretely (M4)

- **Wake line:** generated once per session from the time of day and the last thread we were on, and it stays short. "I'm here" is the floor, not the goal.
- **Personality:** one prompt fragment that sets tone: direct, brief, admits when it does not know, no filler. It lives in the model layer, so the character does not drift between providers.
- **Name:** eva everywhere. No codename plus a product name.

### The orb is a state display, not decoration

Eight states, and every one of them is fed by the runner. The page renders the last state it was told and nothing else; it never infers a state from what it happens to be doing. If a state does not change behaviour, it does not get a look.

| State | What is actually true | What the orb does | What leaves it |
| --- | --- | --- | --- |
| `offline` | no live event stream: socket closed, or no heartbeat for 2 s | dim, still, ring broken open | a stream opens and sends a snapshot |
| `idle` | runner up, no run in flight, mic closed | slow breathing glow | a message, a key, a wake firing |
| `listening` | mic open and capturing | ring follows the input level, orb steady | key released, 30 s cap, or cancel |
| `thinking` | a model call is in flight, no tool running | ring rotates fast, orb still | first token, a tool call, or the run ending |
| `acting` | a tool call is executing | ring segments per step, orb pulses once per tool event | tool result, or a card appearing |
| `waiting_approval` | a card is pending and the run is blocked on it | amber, slow double pulse, ring stopped, card on screen | the decision, or the 60 s timeout |
| `speaking` | TTS audio is playing right now | ring ripples with the output level | playback ends, or barge-in |
| `error` | the last run failed, or a provider is unreachable | red edge, no motion | the next successful event |

`waiting_approval` is the state that earns this design. The failure it prevents is looking at a calm, breathing orb while the agent has been blocked on a question for two minutes, which is the worst possible lie for a thing that is supposed to be waiting on you.

**Where the state comes from.** The runner emits a `ui.state` event on the local event stream with a monotonic `seq` and the run id, and the page's reducer takes the highest seq it has seen. Three rules make it trustworthy:

- A state change is emitted by the run state machine, at the same points that write `runs` and `tool_calls` rows, so the orb and the audit log cannot disagree.
- A missed heartbeat is `offline`, never the last state held on screen. Silence is not calm.
- The page has no optimistic states. Pressing the key does not turn the orb into `listening` until the runner says the microphone stream is open.

### Voice in

- **Push to talk, never always-on in v1.** Holding the key (or the hotkey) is the gesture; there is no wake word and no voice activity detection on the microphone in v1, because an always-on mic is a permanent permission for something that is only useful in bursts.
- `localhost` is a secure context, so `getUserMedia` works without TLS, and it is only called from the key-down gesture, never on page load.
- The page captures with `MediaRecorder` (Opus) and streams the chunks to the runner over the same session-authenticated socket the events use. The runner feeds them to the speech-to-text provider and returns a transcript, which becomes an ordinary user message. Audio never touches disk and is dropped when the request ends.
- **While a transcription is pending the state stays `listening`**, with the ring slowed and the mic closed: nothing else has changed behaviour yet, cancel still works the same way, so it does not get a seventh look. Past four seconds the page says "still transcribing" under the orb.

### Voice out

- Speech out runs through a TTS role in config, the same way models do, so it can be swapped or run locally.
- The runner synthesizes and the page plays it from the runner (a URL on the same session, not a blob it made itself). `speaking` is emitted when playback actually starts and cleared when it ends, so the state tracks the sound, not the request.
- **Barge-in is the push-to-talk key.** Pressing it stops the audio element immediately, sends `voice.cancel`, the runner aborts synthesis, the state goes to `listening`, and the run records that it was interrupted. No VAD, no "stop talking" phrase.

### When voice does not work

| Situation | What happens |
| --- | --- |
| No microphone, or permission denied | the page keeps the text box and says so once; the orb stays `idle` and never enters `listening` |
| The transcript comes back empty | one line, "didn't catch that", back to `idle`, and nothing is sent to the model |
| The speech-to-text provider fails | the same shape with a different line, the clip is dropped, the text box is focused |
| TTS unavailable or the audio device is gone | the answer is text only; the state goes `thinking` to `idle` and never pretends to speak |
| The browser has no `MediaRecorder` | text only, with the reason on screen, not in a console |

### The page carries the approval cards

Yes, and that is what makes `waiting_approval` worth having: the card is where he is looking. The orb and the card are the same surface, and both are fed by the runner.

A card in a browser page has to be impossible to fake or forge a decision for, so:

- The runner mints the card and a decision needs `{id, hash, decision}` where the hash is an HMAC over the card's fields with the session key. The page never invents a card; it only renders one the runner sent.
- The decision goes through the same request contract as everything else on the local page: loopback bind, Host and Origin checks, the `x-eva-session` header, JSON only, no CORS.
- The id is single-use and expires with the approval timeout, so a replay fails, and a card whose content changed has a different hash, so a stale tab cannot approve the new one.
- A decision is recorded as `by: "ui:keyboard"`, the same trust level as the CLI. The phone stays the way to approve something from outside the laptop.

What the page is not: not the dashboard. The admin view that writes keys is a separate route with its own contract and no approval routes at all ([01-architecture](01-architecture.md#the-admin-dashboard)); the main page has no key entry on it.

## What we do not copy

- The follow-to-get-the-free-version funnel. This is a personal tool, not a launch.
- A brand-first teaser before anything works. Our demo is the audit log: real runs, real approvals, reconstructable afterwards.
