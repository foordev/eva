import { describe, expect, test } from "bun:test";
import { simulateReadableStream, streamText, tool } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { z } from "zod";
import {
  PROVIDER_SAFE_NAME,
  ToolNameError,
  internalToolName,
  providerSafeName,
  withProviderSafeToolNames,
} from "../src/index";

/** The pattern DeepSeek enforces, quoted from its own error message. */
const CONSTRAINED = /^[a-zA-Z0-9_-]+$/;

type StreamChunk = Parameters<typeof simulateReadableStream>[0]["chunks"][number];

const usage = (input: number, output: number) => ({
  inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: output, text: output, reasoning: 0 },
});

/**
 * A provider that behaves like DeepSeek: it refuses the request outright if a
 * tool name has a dot in it, and it answers with whatever tool name it is told
 * to answer with, in the safe form.
 */
function constrainedProvider(answers: Array<string | undefined>) {
  let call = 0;
  const seen: string[] = [];
  const model = new MockLanguageModelV4({
    provider: "constrained",
    modelId: "mock",
    doStream: async (options: { tools?: Array<{ name: string }> }) => {
      for (const entry of options.tools ?? []) {
        if (!CONSTRAINED.test(entry.name)) {
          throw new Error(`Invalid 'tools[0].function.name': string does not match pattern '${CONSTRAINED.source}'`);
        }
        seen.push(entry.name);
      }
      const answer = answers[call++];
      const chunks: StreamChunk[] = [{ type: "stream-start", warnings: [] }];
      if (answer !== undefined) {
        chunks.push({
          type: "tool-call",
          toolCallId: `call_${call}`,
          toolName: answer,
          input: JSON.stringify({ path: "." }),
        } as StreamChunk);
        chunks.push({
          type: "finish",
          finishReason: { unified: "tool-calls", raw: "tool-calls" },
          usage: usage(10, 5),
        } as StreamChunk);
      } else {
        chunks.push({ type: "text-start", id: "t" } as StreamChunk);
        chunks.push({ type: "text-delta", id: "t", delta: "done" } as StreamChunk);
        chunks.push({ type: "text-end", id: "t" } as StreamChunk);
        chunks.push({
          type: "finish",
          finishReason: { unified: "stop", raw: "stop" },
          usage: usage(10, 5),
        } as StreamChunk);
      }
      return { stream: simulateReadableStream({ chunks, chunkDelayInMs: 0 }) };
    },
  } as never);
  return { model, seen };
}

describe("tool names at the provider boundary", () => {
  test("a dotted name has a safe form, and the form is its own inverse", () => {
    expect(providerSafeName("fs.read")).toBe("fs__read");
    expect(providerSafeName("agent.spawn")).toBe("agent__spawn");
    expect(providerSafeName("shell-exec")).toBe("shell-exec");
    expect(PROVIDER_SAFE_NAME.test(providerSafeName("wake.create"))).toBe(true);
    // Nothing is remembered between the request and the reply: the name carries
    // the mapping, so a second call in flight cannot confuse the first.
    for (const name of ["fs.read", "agent.spawn", "memory.remember", "wake.cancel"]) {
      expect(internalToolName(providerSafeName(name))).toBe(name);
    }
  });

  test("a name over the provider's length ceiling is refused, not truncated", async () => {
    const { model } = constrainedProvider([]);
    const wrapped = withProviderSafeToolNames(model as never);
    const long = `x.${"y".repeat(70)}`;
    let caught: Error | undefined;
    const attempt = streamText({
      model: wrapped,
      prompt: "hi",
      onError: ({ error }) => {
        caught = error instanceof Error ? error : new Error(String(error));
      },
      tools: { [long]: tool({ inputSchema: z.object({}), execute: async () => "a" }) },
    });
    for await (const _ of attempt.textStream) void _;
    expect(caught?.message).toMatch(/over the 64/);
  });

  test("a name that would collide with the escape is refused, so two tools can never collide", async () => {
    // `__` is the escape, so a tool whose own name contains it cannot be
    // serialised unambiguously. Refusing it here is what makes a collision
    // impossible rather than something to detect later.
    const { model } = constrainedProvider([]);
    const wrapped = withProviderSafeToolNames(model as never);
    let caught: Error | undefined;
    let ran = 0;
    const attempt = streamText({
      model: wrapped,
      prompt: "hi",
      onError: ({ error }) => {
        caught = error instanceof Error ? error : new Error(String(error));
      },
      tools: {
        "fs.read": tool({ inputSchema: z.object({}), execute: async () => { ran += 1; return "a"; } }),
        "fs__read": tool({ inputSchema: z.object({}), execute: async () => { ran += 1; return "b"; } }),
      },
    });
    for await (const _ of attempt.textStream) void _;
    expect(caught?.message).toMatch(/contains "__"/);
    expect(ran).toBe(0);
  });

  test("a dotted tool round-trips: the provider sees the safe name, the run sees the internal one", async () => {
    const { model, seen } = constrainedProvider(["fs__list", undefined]);
    const wrapped = withProviderSafeToolNames(model as never);
    let executed = 0;
    const result = streamText({
      model: wrapped,
      prompt: "list the files",
      tools: {
        "fs.list": tool({
          inputSchema: z.object({ path: z.string() }),
          execute: async () => {
            executed += 1;
            return "a.txt";
          },
        }),
      },
      stopWhen: ({ steps }) => steps.length >= 3,
    });
    for await (const _ of result.textStream) void _;

    // What left the process never had a dot in it.
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((name) => CONSTRAINED.test(name))).toBe(true);
    expect(seen).toContain("fs__list");
    expect(seen).not.toContain("fs.list");

    // The tool the SDK matched is the internal one, and it ran.
    const calls = await result.toolCalls;
    expect(calls[0]?.toolName).toBe("fs.list");
    expect(executed).toBe(1);
  });

  test("a name that was never sent is refused, not guessed at", async () => {
    const { model } = constrainedProvider(["fs_delete", undefined]);
    const wrapped = withProviderSafeToolNames(model as never);
    let executed = 0;
    const result = streamText({
      model: wrapped,
      prompt: "list the files",
      tools: {
        "fs.list": tool({
          inputSchema: z.object({ path: z.string() }),
          execute: async () => {
            executed += 1;
            return "a.txt";
          },
        }),
      },
      stopWhen: ({ steps }) => steps.length >= 3,
    });
    const collect = async () => {
      for await (const _ of result.textStream) void _;
    };
    await expect(collect()).rejects.toThrow(/fs_delete/);
    expect(executed).toBe(0);
  });

  test("the refusal is a named error, so a caller can tell it apart from a provider fault", () => {
    const error = new ToolNameError("x");
    expect(error.name).toBe("ToolNameError");
  });
});

describe("two calls in flight on one wrapped model", () => {
  test("each reply is translated with its own tool set, so neither is refused", async () => {
    // This is the failure that reached the page: a stale map from a second call
    // made the first one refuse a tool it had just sent. The name is now its own
    // inverse, so there is nothing to go stale.
    let call = 0;
    const model = new MockLanguageModelV4({
      provider: "constrained",
      modelId: "mock",
      doStream: async () => {
        call += 1;
        const mine = call;
        const chunks: StreamChunk[] = [
          { type: "stream-start", warnings: [] },
          {
            type: "tool-call",
            toolCallId: `call_${mine}`,
            toolName: mine === 1 ? "fs__list" : "shell__exec",
            input: JSON.stringify({ path: "." }),
          } as StreamChunk,
          { type: "finish", finishReason: { unified: "tool-calls", raw: "tool-calls" }, usage: usage(1, 1) } as StreamChunk,
        ];
        return { stream: simulateReadableStream({ chunks, chunkDelayInMs: 5 }) };
      },
    } as never);

    const wrapped = withProviderSafeToolNames(model as never);
    const tools = {
      "fs.list": tool({ inputSchema: z.object({}), execute: async () => "a" }),
      "shell.exec": tool({ inputSchema: z.object({ argv: z.array(z.string()) }), execute: async () => "b" }),
    };
    const first = streamText({ model: wrapped, prompt: "one", tools });
    const second = streamText({ model: wrapped, prompt: "two", tools });
    for await (const _ of first.textStream) void _;
    for await (const _ of second.textStream) void _;

    const [a, b] = [await first.toolCalls, await second.toolCalls];
    expect([a[0]?.toolName, b[0]?.toolName].sort()).toEqual(["fs.list", "shell.exec"]);
  });
});
