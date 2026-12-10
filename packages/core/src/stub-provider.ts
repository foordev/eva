/**
 * A stub model, so the loop, the tools and the approval flow can be exercised
 * with no API key and no network. It is a real AI SDK language model (the
 * SDK's own mock), so the code path is the same one a provider takes.
 *
 * Rules of the stub, deliberately dumb and predictable:
 *  - a prompt containing "list files" or "ls" calls fs.list once;
 *  - a prompt containing "write file" calls fs.write once;
 *  - a prompt starting with "run " calls shell.exec with that command;
 *  - anything else is answered with text that echoes the question.
 * After a tool result is in the prompt it answers with text, so the loop ends.
 */
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";

type PromptMessage = { role: string; content: unknown };

/** The stream chunk shape the SDK's own mock expects, derived rather than guessed. */
type MockInit = NonNullable<ConstructorParameters<typeof MockLanguageModelV4>[0]>;
type DoStreamFn = Extract<NonNullable<MockInit["doStream"]>, (...args: never[]) => unknown>;
type StreamChunk = Awaited<ReturnType<DoStreamFn>> extends { stream: ReadableStream<infer Chunk> }
  ? Chunk
  : never;

const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part && typeof part === "object" && "text" in part ? String((part as { text: unknown }).text) : "",
      )
      .join(" ");
  }
  return "";
};

const lastUserText = (prompt: PromptMessage[]): string => {
  const users = prompt.filter((message) => message.role === "user");
  const last = users.at(-1);
  return last ? textOf(last.content) : "";
};

const usage = (input: number, output: number) => ({
  inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: output, text: output, reasoning: 0 },
});

export type StubScript = {
  /** Force a tool call for this step, whatever the prompt says. */
  tool?: { name: string; input: Record<string, unknown> };
  /** Force this text instead of the heuristic. */
  text?: string;
};

export function createStubModel(modelId = "echo", script: StubScript[] = []) {
  let call = 0;
  return new MockLanguageModelV4({
    provider: "stub",
    modelId,
    doStream: async (options: { prompt: PromptMessage[] }) => {
      // "boom" exists so the fallback path can be tested with a real failure.
      if (modelId === "boom") throw new Error("stub provider exploded on purpose");
      const step = script[call++] ?? {};
      const promptText = lastUserText(options.prompt);
      const hasToolResult = options.prompt.some((message) => message.role === "tool");
      const chunks: StreamChunk[] = [{ type: "stream-start", warnings: [] }];

      const wanted =
        step.tool ??
        (hasToolResult
          ? undefined
          : promptText.toLowerCase().includes("list files") || promptText.trim() === "ls"
            ? { name: "fs.list", input: { path: "." } }
            : promptText.toLowerCase().includes("write file")
              ? { name: "fs.write", input: { path: "notes/stub.md", content: "# written by the stub\n" } }
              : /^run /i.test(promptText.trim())
                ? { name: "shell.exec", input: { argv: promptText.trim().slice(4).split(/\s+/) } }
                : undefined);

      if (wanted) {
        chunks.push({
          type: "tool-call",
          toolCallId: `stub_${call}`,
          toolName: wanted.name,
          input: JSON.stringify(wanted.input),
        });
        chunks.push({
          type: "finish",
          finishReason: { unified: "tool-calls", raw: "tool-calls" },
          usage: usage(12, 8),
        });
      } else {
        const text =
          step.text ??
          (hasToolResult
            ? "Done. The tool result is above."
            : `stub model (${modelId}) heard: ${promptText.slice(0, 200)}`);
        chunks.push({ type: "text-start", id: `t${call}` });
        for (const word of text.split(/(\s+)/).filter(Boolean)) {
          chunks.push({ type: "text-delta", id: `t${call}`, delta: word });
        }
        chunks.push({ type: "text-end", id: `t${call}` });
        chunks.push({
          type: "finish",
          finishReason: { unified: "stop", raw: "stop" },
          usage: usage(20, text.length),
        });
      }

      return { stream: simulateReadableStream({ chunks, chunkDelayInMs: 0 }) };
    },
  });
}
