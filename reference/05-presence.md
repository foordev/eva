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

**Built on 10 December 2026:** the page, the eight states as eight silhouettes
(the presence, `apps/ui/face.js` since 11 December: see [the face](#the-face-11-december-2026)
below), the state
stream with its heartbeat and watchdog, the approval cards with the runner-minted
hash, the runs rail, the telemetry rail and the stop button. **Not built:** the
microphone in either direction, the hotkey, and the wake line. The page carries
no mic control at all rather than a button that would imply an open microphone.
The presence is drawn as SVG and CSS rather than on a canvas or in a shader: a
dozen attribute writes on a 90px element is cheaper than a frame of canvas, and
the frame cost has not been measured on the laptop yet, which is the number that
decides whether it needs anything more than that.

- **Wake line:** generated once per session from the time of day and the last thread we were on, and it stays short. "I'm here" is the floor, not the goal.
- **Personality:** one prompt fragment that sets tone: direct, brief, admits when it does not know, no filler. It lives in the model layer, so the character does not drift between providers.
- **Name:** eva everywhere. No codename plus a product name.

### The face is a state display, not decoration

Every state is fed by the runner. The page renders the last state it was told and
nothing else; it never infers a state from what it happens to be doing. If a
state does not change behaviour, it does not get a look.

| State | What is actually true | What the face does | What leaves it |
| --- | --- | --- | --- |
| `offline` | no live event stream: socket closed, or no heartbeat for 2 s | the outline stays, the eyes go dark, no motion | a stream opens and sends a snapshot |
| `idle` | runner up, no run in flight, mic closed | slow breathing glow, irregular blinks, the eyes drift and look around | a message, a key, a wake firing |
| `listening` | mic open and capturing | the eyes widen, the outline and corner ticks brighten, the glow pulses faster | key released, 30 s cap, or cancel |
| `thinking` | a model call is in flight, no tool running | the eyes narrow, a slow bright scanline sweeps down the head | first token, a tool call, or the run ending |
| `acting` | a tool call is executing | the corner ticks light in sequence, and the head brightens once per tool event | tool result, or a card appearing |
| `waiting_approval` | a card is pending and the run is blocked on it | apricot, the gaze locks forward, a slow double pulse, card on screen | the decision, or the 60 s timeout |
| `speaking` | TTS audio is playing right now | the mouth of bars moves with the output level | playback ends, or barge-in |
| `error` | the last run failed, or a provider is unreachable | red, the eyes squint, no motion | the next successful event |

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

## Second reference: the build reel, read frame by frame

A second reel, sent 10 December 2026: <https://www.facebook.com/share/r/1A3aRmW1Ab/>, which resolves to `facebook.com/reel/29031941809792499`. 13.8 seconds, 1080x1920, 30 fps, AV1. It was downloaded and read frame by frame at 2 fps (28 frames) plus close crops of the monitor, rather than reasoned about from the link. The frames are not committed here: the reel is someone else's work, so this doc describes what is on screen and the reel stays the source.

This is not the Kalmax teaser. It is a build reel by the same maker (Ruben Mouradian): a montage of him designing and then showing a JARVIS-shaped interface on his desk, cut together with cinematic effects. The teaser itself turned up as the third reference below, which is why this one could be read for its design rather than for its marketing.

### What is actually on screen

**The finished surface** (the clearest frame, around 0.5 s): a full-bleed dark interface on a monitor, no window chrome, no title bar, no cursor furniture. A faint perspective grid covers the whole frame. Dead centre is a bright vertical pill of light, taller than it is wide, blooming into a soft halo that washes the middle of the screen. Down the left edge, a narrow column of stacked cards, each with a small header row, a dim preview block and a tiny status dot; one dot is green. Top right, a small block of dense mono text, a list of lines that read as telemetry. Along the bottom, a status bar: a segmented pill of icon buttons centred, and under it a thin row of labelled fields with values. Everything except the pill is small, dim and grey-blue.

**The presence** changes through the reel, and the changes are the point:

- a bright pill of light (the idle state, above);
- a **holographic human figure**, violet and translucent, hair and shoulders dissolving into flowing energy lines, standing in a deep indigo field with thin white arcs and arrow-like strokes crossing the frame;
- a **head made of blue particles**, a point cloud that holds a face for a moment and scatters, with a **warm amber-gold cluster inside it** and a small bright blue sphere at the throat, plus one tiny cyan HUD label pinned beside it;
- a **chrome and glass iris disc**, a lens-like object lit cyan, floating over the grid;
- a **particle sphere** seen over the desk, with HUD lines converging on it.

**The making-of frames** show why the look is achievable: a 3D editor viewport with a perspective grid, a wireframe disc with orientation lines, and a floating toolbar at the bottom (a pill of icon buttons, then a properties row with fields and a "30 FPS (Full HD)" dropdown, then Save and Render). The presence is a 3D scene being built, not a web page.

**The cinematic layer**: a shattering-glass transition with chromatic fringing, laid over the desk and the screen, twice. A phone in the foreground mirroring the same presence, framed like a video call. A desk dressed for the part: a printed blueprint mat, a brass ornamental spider, a magnifier, a low-profile keyboard, a monitor arm with a webcam on top.

### The design, said plainly

| Element | What it does |
| --- | --- |
| Layout | Full bleed. One centred presence, two narrow edge rails (cards left, telemetry right), one status bar at the bottom. Nothing overlaps the presence. |
| Typography | No display type at all. Small, wide-tracked, uppercase labels; dense mono for telemetry and values. The presence carries the message, text only annotates. |
| Colour | Near-black navy base, violet-indigo primary, cyan secondary, white at 10-20% for the grid and hairlines. Amber appears once, as the warm core inside the blue head. |
| Light | Bloom and haze, not flat fills. The centre of the frame is brighter than the edges, always. |
| Motion | Slow breathing on the presence, drifting particles, a camera push-in per beat, and a hard cut or a shatter between beats. Nothing bounces. |
| Chrome | Deliberately absent: no menus, no window frame, no buttons with borders. The only controls are a segmented pill and labelled fields. |
| The face | It is the state. Pill, figure, particle head, iris: four looks for what is one entity. |

### Reconciled against our M4 orb

We already had eight states and a rule that the orb is a state display fed by the runner, never an animation that guesses. The reel does not contradict that; it gives it a visual language and one idea we did not have: **the presence itself changes form, not just colour and speed.**

**Adopt:**

- **Full-bleed HUD, no chrome.** The page is the interface: grid, edge rails, bottom bar. Our current plan reads like a page with an orb on it, which is weaker.
- **The layout skeleton.** Presence centred, runs and approvals in the left rail as stacked cards with a status dot, telemetry in the right rail, the state line and controls in the bottom bar. That is a better arrangement for what we actually have (cards that must be read) than a centred orb with cards floating over it.
- **Hairlines, corner ticks, small wide-tracked caps.** Cheap to draw, and they are most of why the reference reads as a instrument rather than a website.
- **Violet primary with cyan secondary, and amber kept for `waiting_approval` only.** The reel confirms the one colour decision we had already made: a warm core inside a cool field reads as "something needs you" without any text.
- **A form change per state, not just a colour change.** `idle` is the closed chrome iris; `listening` is the iris open with the ring tracking input; `thinking` is thin arcs sweeping with no solid form; `acting` is segmented ticks; `waiting_approval` is the amber core; `speaking` ripples the ring; `error` is a red edge; `offline` is the ring broken open. One silhouette per state, so the state is readable at a glance and from across the room.

**Adopt differently:**

- **The presence stays abstract.** No humanoid hologram as the default. A face implies a person with judgement, and the thing we most need him to understand is that this is a policy engine with a model attached, and that a card, not a smile, is what stands between a command and his disk. A figure can be a skin he can turn on later; the iris and the particle core are the default. *Amended 11 December: he asked for a robot face instead. See [the face](#the-face-11-december-2026) for why that does not reverse this, and what the objection turned into.*
- **Readable type for the things that matter.** The reference has no body text, because it never asks the user to read anything. Our cards carry the literal command, the path and the tier, and those must be legible at a glance: mono at a readable size for the command, small caps only for labels.
- **The bottom bar earns its place.** The reference's pill of icons is decoration in a teaser. Ours carries the two controls that exist: push-to-talk and stop. Nothing else goes in it.

**Reject:**

- **The shattered-glass transition.** It reads as damage. A shatter over the interface, in a tool whose whole promise is that nothing happens without approval, is the wrong signal at the wrong moment, and it also hides text while it plays. Cut, or a 120 ms cross-fade.
- **Mirroring the presence onto a phone.** It would mean streaming rendered frames off the laptop, which is the local-first rule broken for a visual effect. The phone surface is Telegram with text and cards.
- **The call framing.** A phone-call UI means an open audio channel and a thing that is always listening. Ours is push-to-talk with the microphone closed, and no wake word in v1.
- **The 3D-editor toolbar as a UI model.** That is his tool, not the product. We do not ship a properties panel.

### Where the rules win

- **Local-first.** The presence is a WebGL scene in the loopback page, drawn on the laptop's own GPU: no cloud rendering, no downloaded 3D assets, no video stream to any other device, no network at all once the page has loaded. If a look cannot be drawn locally and cheaply, it does not ship.
- **The approval gate.** The reference has no approval concept anywhere in it, which is the gap that matters most: a beautiful presence with no gate is exactly the failure this design exists to prevent. So the presence can show `waiting_approval`, and it can never approve anything. Cards are minted by the runner, hashed, single-use, and decided on the page or the phone, never by the orb and never by the model.
- **Battery and a laptop GPU.** Target 60 fps at 1080p with the whole scene under about 2 ms of GPU time: one fragment shader for the grid and bloom, instanced points for the particles, no post-processing stack. Idle drops to 15 fps, a hidden tab stops rendering entirely, and `prefers-reduced-motion` swaps the breathing and drift for a static frame with the state colour. A fan spinning up while eva waits for a message would be its own kind of wrong.

## Third reference: the Kalmex teaser, read frame by frame

A third reel, sent 10 December 2026, this time about the homescreen: <https://www.facebook.com/share/r/1AAKCca1sw/>. Downloaded and read the same way: 15.2 s, 1440x2560, 30 fps, AV1, 30 frames at 2 fps plus full-resolution stills and crops of the ring, the login card and the wordmark. The frames are not committed, for the same reason as before.

Unlike the second reel, this one is a **product teaser**, not a build log: its own login card reads "Log in to Kalmex", and it ends on a wordmark and a call to action ("that's the next build"). That matters for what follows, because most of what is on screen is marketing rather than interface.

### What is actually on screen

**The homescreen (0 to 3 s).** A cyan point-cloud core inside two dashed orbit circles, inside a thick gold ring with a soft bloom, on a dark navy field with a horizon line, a sparse starfield and thin gold and cyan light streaks crossing the frame. A vertical dashed axis runs down the centre. Top right, in small mono caps: `DAY 12/100`. Underneath, in large white sans, the caption "My AI assistant started with one HUD". The caption is teaser copy on black; the interface is only the top third.

**The montage (3 to 7 s).** A blue particle head with a warm amber core over an audio-waveform landscape, with a tiny `STATUS: LISTENING` pinned beside it, then a violet holographic female figure. These are cuts, not screens.

**The ring as a container (7 to 11 s).** The presence gives way to a form inside the same circle: "WELCOME BACK / Log in to Kalmex", an email field and a password field with glowing cyan borders, "Forgot your password?", a gold "Log in" button, "New to Kalmex? Sign up". Captions "Now I'm", "going bigger".

**The brand (11 to 15 s).** The ring opens into a wider composition, the wordmark appears, then a particle sphere in a ring, captions "one for your business", "that's the next build".

### What it adds that we do not already have

Five things, and only one of them is structural:

| Idea | Ours today |
| --- | --- |
| The ring as the frame for content that needs you | we have a ring, but content lives in the left rail |
| A particle core instead of a smooth bloom | a smooth bloom with drifting points around it |
| Dashed orbit rings around the presence | one closed ring, no orbit |
| A long-horizon counter (`DAY 12/100`) | per-run telemetry in the right rail |
| A space backdrop with light streaks | a workspace grid and a receding floor |

Everything else in it we already have: full-bleed HUD, hairlines, corner ticks, one centred presence, small mono telemetry, a state label (ours sits under the orb, theirs pins it beside the face).

### What we take

**Nothing structural.** Two candidates, and each fails for a reason rather than a taste:

- **The ring as the approval card's frame.** It works for the login form because a login is two fields and two buttons. Our card has to show a literal command, a path, a tier and a rule, and the command has to be readable exactly. A circle throws away the width monospace needs, and it covers the orb while the card is up, which is the one moment the state must stay visible. The card stays in the rail, where a rectangle suits what it carries.
- **The particle core.** Held, not rejected. It is a change inside an existing state rather than new surface, it is cheap on a 2D canvas, and it would make `idle` read as computed rather than as a lamp. What it is waiting for is the frame-cost measurement on his GPU: adding particles before measuring the budget is how a quiet page starts a fan.

### What we reject, and why

- **Gold as permanent chrome.** Amber is the one colour that means "this needs you" (`waiting_approval`). Spending it on a decorative ring would weaken the single colour decision that carries meaning, and the reel uses it as brand furniture.
- **The space backdrop and the light streaks.** They are what make it read as a film. Ours has to read as an instrument on a laptop, and the grid is doing work the starfield would not.
- **The humanoid and the face.** Rejected in the second reference for the same reason, and more so here: the face in this reel carries `STATUS: LISTENING` beside it, which is the always-on assistant idiom we have spent the whole design avoiding. *Amended 11 December: the face he asked for carries no status of its own, no expression and no gaze at the person; see [the face](#the-face-11-december-2026).*
- **The login and sign-up form.** An accounts surface we do not have. The page is loopback with a session token; a login inside the presence would imply both an account and that the presence is the thing you authenticate to.
- **The captions and "that's the next build".** Teaser copy. It is the one thing in the reel that is definitely not for us.

### Where the holds apply

Both, and the second one is the sharper conflict. The reel's core idiom is an assistant that is always present, always listening and something you log into. Our second hold says nothing in the page may imply the microphone is open or that the presence can approve anything. So the parts we would most want to copy, the pinned `LISTENING` label and the face that holds a conversation, are exactly the parts we must not.

### What this reference actually says to him

That the homescreen could be a single presence with almost nothing around it. It already is: our page has one centred presence, two narrow rails and a status bar, and the rails are empty most of the time. What the reel shows that is genuinely different is the *absence* of everything else, which is a teaser's luxury: it never has to show a command, a tier, a failure or a card. We do, and those are the things that make the page useful.

**Verdict: it adds surface without adding use.** He has not used the page yet, so a redesign built from this would be a guess about what is missing rather than a fix for something he hit. If he wants one thing out of it, the honest candidate is the particle core, and that waits on a measurement.

### What the reel does not answer

- What it looks like with real text on it: cards, a command, an error. The reference never shows a word he has to read.
- What any state other than "present" looks like. There is no failure, no waiting, no permission anywhere in it.
- How it behaves at 60 fps on a laptop on battery, which is the only place ours runs.

## The face, 11 December 2026

He asked for the pulsing circle to be replaced with a robot face that moves. That
reverses the "the presence stays abstract" line above, so it is worth saying
exactly what changed and what did not.

**What the objection actually was.** Not "no face". Two things: a face that
implies a person with judgement, and the always-on assistant idiom (a face with
`STATUS: LISTENING` pinned to it, looking at you, waiting). A face that is
plainly an instrument, has no expression, and shows a state it was told answers
neither of those. It shows what the runner is doing; it does not look at him, and
it cannot approve anything. The approval card stays in the rail, where the
literal command is readable, and the page still carries no microphone control.

**What it is.** `apps/ui/face.js` and `apps/ui/face.css`, one swappable component
in the same box the orb had, drawn as SVG: a rounded-square head with a hairline
outline and an inner bezel, corner ticks outside it, two narrow capsule eyes with
a small aperture in each, and a mouth of six thin bars. 90px on the page, in the
same slot, so nothing around it moves.

**Why the eye is hollow.** A filled eye with a dark dot in it is the cartoon
eyeball idiom, and no amount of squaring the dot fixes that. The eye is a stroke
and the pupil is a fill, the same way the head is a stroke and the mouth is a
fill; the pupil carries most of the gaze travel and is clamped so it stays inside
the outline. That is what reads as a sensor rather than as a face.

**What makes it read as alive.** Three things, none of them a fixed loop:

- the eyes blink on an interval between three and seven seconds, 120ms a blink,
  because a metronome reads as a loading spinner;
- the eyes follow the pointer, eased: the pupil moves about 4px inside its
  outline and the eye about 5px with it, and both wander slowly when nobody has
  moved the cursor for four seconds;
- the bars move on the text as it streams in: the energy decays when the stream
  pauses and the phase advances with the characters, so the mouth is driven by
  the answer rather than by a timer.

**Per state.** `idle` blinks and looks around with a slow breathing glow;
`listening` widens the eyes and brightens the outline and ticks, with a faster
pulse; `thinking` narrows the eyes and sweeps a bright scanline down the head;
`acting` lights the corner ticks in sequence and brightens the head once per tool
event; `waiting` looks up and aside; `waiting_approval` locks the gaze forward and
takes the apricot tint with a double pulse; `speaking` moves the bars;
`error` squints and goes red; `offline` keeps the outline and puts the eyes out.

**Colour.** Only the palette tokens: cream for the ink, wine for the glow, the
lighter wine tint for the thinking and listening glow, apricot for a card,
red for a failure, the dim tone for a dead stream.

**Motion off.** `prefers-reduced-motion` draws one static frame: no blink, no
sweep, pupils centred, no glow animation.

**What is proven, and how.** Chrome only, by screenshot on the real page at
150px. The blink was measured rather than caught: the eye group's `scaleY` goes
from 1 to 0.165 and back inside about 125ms, on an interval redrawn each time
between three and seven seconds. The gaze was measured the same way: with the
pointer at the right edge the eye group sits at +3.6 units and the pupil at the
right of its outline, and at the left edge both mirror it. `prefers-reduced-motion`
was checked by emulating it: no blink, no sweep, pupils centred, no glow
animation.

**What is not proven.** His laptop, so the frame cost is still unmeasured, and no
other browser. The pointer following was exercised with synthetic pointer events,
not by hand. The scanline reads as a highlight rather than as a sweep in a still
image; only motion shows it. `idle` and `listening` differ mainly in glow cadence
and outline brightness, which a still barely shows.
