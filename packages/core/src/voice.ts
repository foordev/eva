/**
 * Voice, both directions, local by default.
 *
 * Speech in: the browser records one clip per push-to-talk gesture, the runner
 * turns it into 16 kHz mono wav with ffmpeg and posts it to whisper.cpp's own
 * http server. Speech out: piper reads the text on stdin and writes a wav on
 * stdout. Neither path has a hosted fallback, because a fallback is what gets
 * used at 2am and the audio is the thing that must not leave the machine.
 *
 * `none` is a real configuration, not an error: it means the page gets no
 * microphone control, which is honest, where a button that does nothing is not.
 */
import type { EvaConfig } from "@eva/config";

export type Transcript = { text: string; ms: number };
export type Speech = { audio: Uint8Array; mime: string; ms: number };

export type Transcriber = (audio: Uint8Array, mime: string) => Promise<Transcript>;
export type Speaker = (text: string) => Promise<Speech>;

export type Voice = {
  /** What the page may offer. Both false means it offers neither. */
  available: { stt: boolean; tts: boolean };
  transcribe?: Transcriber;
  speak?: Speaker;
};

export class VoiceError extends Error {
  constructor(
    message: string,
    readonly kind: "unavailable" | "input" | "failed" | "timeout",
  ) {
    super(message);
    this.name = "VoiceError";
  }
}

const run = async (argv: string[], stdin?: Uint8Array, timeoutMs = 60_000) => {
  const child = Bun.spawn(argv, {
    stdin: stdin ? new Blob([stdin]) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).arrayBuffer(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0) {
      throw new VoiceError(`${argv[0]} exited ${code}: ${stderr.slice(0, 300)}`, "failed");
    }
    return new Uint8Array(stdout);
  } finally {
    clearTimeout(timer);
  }
};

export function createVoice(options: { config: EvaConfig }): Voice {
  const settings = options.config.voice;
  const stt = settings.stt;
  const tts = settings.tts;

  const transcribe: Transcriber | undefined =
    stt.kind === "whisper-server"
      ? async (audio, mime) => {
          const started = performance.now();
          // whisper.cpp wants 16 kHz mono wav, and the browser gives webm/opus.
          const wav = await run([
            stt.ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            "pipe:0",
            "-ar",
            "16000",
            "-ac",
            "1",
            "-f",
            "wav",
            "pipe:1",
          ], audio);
          const form = new FormData();
          form.append("file", new Blob([wav], { type: "audio/wav" }), "clip.wav");
          form.append("language", stt.language);
          form.append("response_format", "json");
          const response = await fetch(`${stt.url.replace(/\/$/, "")}/inference`, {
            method: "POST",
            body: form,
            signal: AbortSignal.timeout(30_000),
          }).catch((error: unknown) => {
            throw new VoiceError(
              `the local recogniser did not answer at ${stt.url}: ${(error as Error).message}`,
              "failed",
            );
          });
          if (!response.ok) {
            throw new VoiceError(`the local recogniser answered ${response.status}`, "failed");
          }
          const body = (await response.json().catch(() => ({}))) as { text?: unknown };
          const text = typeof body.text === "string" ? body.text.trim() : "";
          return { text, ms: Math.round(performance.now() - started) };
        }
      : undefined;

  const speak: Speaker | undefined =
    tts.kind === "piper"
      ? async (text) => {
          const started = performance.now();
          const argv = [tts.command, ...tts.args];
          const audio = await run(argv, new TextEncoder().encode(text));
          if (audio.byteLength === 0) throw new VoiceError("piper produced no audio", "failed");
          return { audio, mime: "audio/wav", ms: Math.round(performance.now() - started) };
        }
      : undefined;

  return {
    available: { stt: transcribe !== undefined, tts: speak !== undefined },
    ...(transcribe ? { transcribe } : {}),
    ...(speak ? { speak } : {}),
  };
}
