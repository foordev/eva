/**
 * Shared shapes for every boundary in eva. Nothing here talks to a provider or
 * to the disk: it is the vocabulary the other packages agree on.
 */
import { z } from "zod";

/** How dangerous a tool call is, before any decision is made about it. */
export const ToolTierSchema = z.enum(["low", "medium", "high", "denied"]);
export type ToolTier = z.infer<typeof ToolTierSchema>;

/** What the policy engine decided to do with a call. */
export const DecisionSchema = z.enum(["auto", "ask", "deny"]);
export type Decision = z.infer<typeof DecisionSchema>;

/** Where the request came from. The keyboard is trusted more than the phone. */
export const ChannelSchema = z.enum(["cli", "remote"]);
export type Channel = z.infer<typeof ChannelSchema>;

/** The full verdict, including why, so the audit log can explain itself. */
export const PolicyVerdictSchema = z.object({
  tier: ToolTierSchema,
  decision: DecisionSchema,
  /** The rule that fired, as a short stable id, for the audit trail. */
  rule: z.string(),
  /** A sentence a human can read in an approval card. */
  reason: z.string(),
});
export type PolicyVerdict = z.infer<typeof PolicyVerdictSchema>;

/** How a tool call ended. `denied` and `expired` are not errors in the run. */
export const ToolCallStatusSchema = z.enum(["ok", "error", "denied", "expired"]);
export type ToolCallStatus = z.infer<typeof ToolCallStatusSchema>;

/** One row of the audit trail. */
export const ToolCallRecordSchema = z.object({
  id: z.string(),
  runId: z.string(),
  tool: z.string(),
  input: z.unknown(),
  output: z.unknown().nullable(),
  status: ToolCallStatusSchema,
  durationMs: z.number().int().nonnegative(),
  approvedBy: z.string().nullable(),
  tier: ToolTierSchema,
  reason: z.string(),
});
export type ToolCallRecord = z.infer<typeof ToolCallRecordSchema>;

/** A message as stored. `tool` carries the JSON the model and the runner exchanged. */
export const StoredMessageSchema = z.object({
  id: z.string(),
  conversationId: z.string(),
  role: z.enum(["user", "assistant", "tool"]),
  content: z.string(),
  model: z.string().nullable(),
  tokensIn: z.number().int().nonnegative().nullable(),
  tokensOut: z.number().int().nonnegative().nullable(),
  createdAt: z.string(),
});
export type StoredMessage = z.infer<typeof StoredMessageSchema>;
