/**
 * The rolling summary. Everything older than the recent window becomes a short
 * paragraph, so a long conversation keeps its shape without keeping its length.
 *
 * It runs after a turn, is allowed to fail, and never blocks an answer: a
 * summary that did not get written is a slightly more expensive next turn, not a
 * lost message.
 */
import { streamText } from "ai";
import type { EvaConfig } from "@eva/config";
import {
  countMessages,
  getConversationSummary,
  messageRowsAfter,
  setConversationSummary,
  type EvaDatabase,
} from "@eva/memory";
import type { SecretStore } from "@eva/secrets";
import { resolveModel, type ModelOptions } from "./models";
import { SUMMARY_PROMPT } from "./prompt";

export type SummariseResult = {
  summarised: boolean;
  upto: number;
  chars: number;
};

export async function maybeSummarise(options: {
  db: EvaDatabase;
  config: EvaConfig;
  conversationId: string;
  secrets?: SecretStore;
  modelOptions?: ModelOptions;
  /** Summarise even when the threshold has not been reached. Used by the tests. */
  force?: boolean;
}): Promise<SummariseResult> {
  const { db, config, conversationId } = options;
  const current = getConversationSummary(db, conversationId);
  const total = countMessages(db, conversationId);
  const pending = total - current.upto;
  const threshold = config.memory.summariseAfter;
  if (!options.force && pending <= threshold) {
    return { summarised: false, upto: current.upto, chars: current.summary.length };
  }
  if (pending <= config.memory.recentMessages) {
    return { summarised: false, upto: current.upto, chars: current.summary.length };
  }

  const take = pending - config.memory.recentMessages;
  const rows = messageRowsAfter(db, conversationId, current.upto, take);
  if (rows.length === 0) return { summarised: false, upto: current.upto, chars: current.summary.length };

  const transcript = rows
    .map((row) => `${row.role === "user" ? "him" : "eva"}: ${row.content}`)
    .join("\n");
  const prompt = [
    current.summary ? `Summary so far:\n${current.summary}` : "",
    "Conversation to fold in:",
    transcript,
  ]
    .filter(Boolean)
    .join("\n\n");

  // A dedicated role when config has one, otherwise the chat role. Either way it
  // is a config line, not a hardcoded model.
  const role = config.roles.summary ? "summary" : "chat";
  const { model } = resolveModel(config.roles[role]?.model ?? config.roles.chat!.model, config, {
    ...options.modelOptions,
    secrets: options.secrets,
  });
  // Streamed and joined, rather than a one-shot generate call: it is the same
  // path the agent takes, so the stub provider and every real provider behave
  // the same here, and a provider that only streams is not a special case.
  const result = streamText({ model, system: SUMMARY_PROMPT, prompt });
  let text = "";
  for await (const delta of result.textStream) text += delta;
  const summary = text.trim();
  if (!summary) return { summarised: false, upto: current.upto, chars: current.summary.length };

  const upto = rows.at(-1)?.rowid ?? current.upto;
  setConversationSummary(db, conversationId, summary, upto);
  return { summarised: true, upto, chars: summary.length };
}
