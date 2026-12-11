/**
 * One prompt, one answer, no tools and no loop.
 *
 * This exists for the proof command: it has to go through the same model
 * resolution, the same provider wiring and the same token accounting as a real
 * run, or it would prove a path eva does not use. It is deliberately not the
 * agent: no tools, no approvals, no retries, one step.
 */
import { streamText } from "ai";
import type { EvaConfig } from "@eva/config";
import type { SecretStore } from "@eva/secrets";
import { resolveModel } from "./models";

export type OneShotOptions = {
  ref: string;
  config: EvaConfig;
  secrets?: SecretStore;
  prompt: string;
  maxOutputTokens?: number;
};

export type OneShotResult = { text: string; tokensIn: number; tokensOut: number; error?: string };

export async function oneShot(options: OneShotOptions): Promise<OneShotResult> {
  let tokensIn = 0;
  let tokensOut = 0;
  let failure: string | undefined;
  try {
    const { model } = resolveModel(options.ref, options.config, options.secrets ? { secrets: options.secrets } : {});
    const result = streamText({
      model,
      prompt: options.prompt,
      // Retries belong to the agent loop; a proof run wants the first answer or
      // the first error, with nothing hidden behind a silent retry.
      maxRetries: 0,
      ...(options.maxOutputTokens ? { maxOutputTokens: options.maxOutputTokens } : {}),
      onError: ({ error }) => {
        failure = error instanceof Error ? error.message : String(error);
      },
      onStepEnd: (step) => {
        tokensIn += step.usage.inputTokens ?? 0;
        tokensOut += step.usage.outputTokens ?? 0;
      },
    });
    const text = (await result.text).trim();
    return failure ? { text, tokensIn, tokensOut, error: failure } : { text, tokensIn, tokensOut };
  } catch (error: unknown) {
    return { text: "", tokensIn, tokensOut, error: (error as Error).message };
  }
}
