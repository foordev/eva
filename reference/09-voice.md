# Voice: what runs where, and why

Voice is the one part of M4 where a local-first rule and a wish pull against each
other: he wants to talk to eva, and he wants it to work from his phone. This is
the split that keeps both without quietly sending his audio somewhere.

## The rule, applied to each direction

The standing constraint is that nothing sends audio or files off the machine
where a local path exists. Read against the two directions, that settles the
harder half by itself:

| Direction | What would leave the machine | Local path exists? | So |
| --- | --- | --- | --- |
| Speech in (microphone to text) | the audio itself | yes: whisper.cpp on the laptop | local by default, and a hosted recogniser is not a fallback but a refusal |
| Speech out (text to audio) | text only, and the text is already going to a model provider for some turns | yes: Piper | local by default; a hosted voice is allowed when he picks one, because it carries words rather than a recording |

That asymmetry is the whole decision. A hosted recogniser receives a recording of
his room; a hosted voice receives a sentence eva was going to send anyway.

## Speech in

**Local, whisper.cpp, as a server the runner calls.** whisper.cpp ships an HTTP
server example (`ggml-org/whisper.cpp`, `examples/server`), which means the
runner can post a WAV and get text back without linking a second runtime, and the
model file lives in `~/.eva/models`. Checked 10 December 2026.

**Darija is the open risk, not the plumbing.** The measurement is a fixed set of
twenty sentences, written down in [10-darija-eval](10-darija-eval.md), so it can
be re-run and compared instead of argued about. Whisper's multilingual models
cover Arabic, and there are community ggml conversions of a Darija-tuned small
model (`unbre4kab1e/whisper-small-darija-ggml`, Hugging Face, seen 10 December
2026), which makes a local Darija path plausible rather than theoretical. Whether
it is good enough on his actual voice, in his actual room, is a test on his
machine and not a claim in this doc. The default stays `large-v3` for Arabic
quality and the Darija small model is the second thing to try; the number that
decides is his own error rate over twenty real sentences.

**Streaming, honestly.** Push to talk means one clip per utterance, so the runner
does not need streaming recognition: record, close the mic, post the clip, get
text. That is also the cheapest thing to get right, and it keeps the mic closed
except while the key is held.

## Speech out

**Local, Piper, behind a `roles.voice` entry.** Piper is packaged for Arch, keeps
working with no network, and is current: the maintained line is
`OHF-Voice/piper1-gpl`, with v1.9.0 released 3 December 2026. It sounds flatter
than a hosted voice, which is a real cost, and it is the one that never leaves
the machine.

**Hosted is a choice for him, not a default for me.** A hosted voice costs money
per character and needs a key, so it is his call, and the shape is already there:
`roles.voice` names a provider the way `roles.chat` does, the key goes in the
dashboard, and the page plays whatever the runner synthesises. If he picks a
hosted voice, the rule is still satisfied, because the audio comes back rather
than going out.

## The phone case

Voice from the phone is where a hosted relay would be needed, and that is M2's
problem rather than this one. Two facts bound it:

- Agora's conversational AI pricing is $0.10 per minute of audio task with 300
  free minutes a month, and BYOK does not change the rate (checked 10 December
  2026, [05-presence](05-presence.md) has the rest). That is a real monthly bill
  for a feature used in bursts.
- The laptop must not be reachable from the internet, so the phone cannot simply
  talk to the laptop's recogniser.

**So: voice from the laptop is local and free, and voice from the phone is a
decision with a bill attached, taken later, with the number in front of him.** It
is not built, and nothing in the build assumes it.

## What is built, on 10 December 2026

The plumbing and the page contract, both directions, with nothing hosted:

- `packages/core/src/voice.ts` builds the two functions from config. Speech in
  spawns ffmpeg to turn the clip into 16 kHz mono wav and posts it to
  whisper.cpp's `/inference`, which returns text. Speech out spawns piper with
  the configured arguments, writes the answer to its stdin and reads a wav from
  its stdout. A missing binary is a named failure, not a silent one.
- The page has the whole gesture: hold to talk opens the mic from the key-down
  event only, reports `listening` to the runner, closes the mic on release, posts
  the clip, and sends the transcript as an ordinary message. The runner keeps the
  state `listening` while transcription is pending and the page says "still
  transcribing" after four seconds. An empty transcript is one line, "didn't
  catch that", and nothing goes to the model. A recogniser that fails puts the
  page in `error` with the reason. Pressing the key while eva is speaking stops
  the audio first, which is barge-in.
- Speech out is played from the runner, on the same session, not from a blob the
  page made. `speaking` is set when playback actually starts and cleared when it
  ends, so the state tracks the sound.
- With `voice.stt.kind: "none"` there is no microphone control on the page at
  all. That is the shipped configuration, and it is what the screenshots show.

What is proven here and what is not: the contract is tested with a fake
recogniser and a fake speaker over the real HTTP routes (`apps/runner/test/page.test.ts`),
so the states, the empty-transcript path, the failure path, the token on the
audio route and the barge-in plumbing are all exercised. **No real recogniser has
run**, because neither whisper.cpp nor piper is installed on this machine, and no
microphone exists here. The first real run is on his laptop.

## What is not built

No microphone control exists on the page yet. When voice lands, the control
appears with the permission path behind it: push to talk only, `getUserMedia`
called from the key-down gesture and never on load, audio dropped when the
request ends, and the state going to `listening` only when the runner says the
stream is open. A button before the feature would imply an open mic, which is the
one thing this design must never imply.
