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

- **States:** `offline`, `idle`, `listening`, `thinking`, `acting`, `waiting_approval`, `speaking`, `error`. The orb renders the state and nothing decorative beyond it. If a state does not change behaviour, it does not get a look.
- **Wake line:** generated once per session from the time of day and the last thread we were on, and it stays short. "I'm here" is the floor, not the goal.
- **Voice:** speech out through a TTS provider behind the same role config as the models, so it can be swapped or run locally. Speech in through push to talk, never always-on in v1.
- **Personality:** one prompt fragment that sets tone: direct, brief, admits when it does not know, no filler. It lives in the model layer, so the character does not drift between providers.
- **Name:** eva everywhere. No codename plus a product name.

## What we do not copy

- The follow-to-get-the-free-version funnel. This is a personal tool, not a launch.
- A brand-first teaser before anything works. Our demo is the audit log: real runs, real approvals, reconstructable afterwards.
