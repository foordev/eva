/**
 * One command that turns "proven against a local server" into "proven against a
 * provider".
 *
 * It makes exactly one small call to the model the chat role is on, and prints
 * everything a verdict needs: what was sent, what came back, the token counts and
 * the cost from the price table the spend ceilings use, and whether the answer
 * carries every shape the transcript has to render. The visual half is checked
 * on the page itself: same prompt, sent through `eva page`.
 *
 * It refuses to run without a key, and says which key, because the alternative is
 * a provider error that reads like a bug in eva.
 */
import { costOf, oneShot } from "@eva/core";
import { checkRoleChoice, providerEntry, runtimeConfig, type EvaConfig } from "@eva/config";
import type { SecretStore } from "@eva/secrets";
import { priceOf } from "./providers";

/** The prompt asks for every shape the transcript has to render, and nothing else. */
export const PROVE_PROMPT = [
  "Answer in markdown and nothing else:",
  "a level-2 heading, then one sentence with a word in **bold** and one `inline code` span,",
  "then a numbered list of exactly three short items,",
  "then a fenced code block tagged ts containing one line of code.",
  "Keep it under 120 words.",
].join(" ");

export type MarkdownCheck = { name: string; ok: boolean };

/** The four shapes the transcript has to render, checked on the text as sent. */
export function markdownChecks(text: string): MarkdownCheck[] {
  const lines = text.split("\n");
  const ordered = lines.filter((line) => /^\s*\d+[.)]\s+\S/.test(line)).length;
  return [
    { name: "heading", ok: /^#{2,3}\s+\S/m.test(text) },
    { name: "inline code", ok: /`[^`\n]+`/.test(text) },
    { name: "numbered list", ok: ordered >= 3 },
    { name: "fenced block", ok: /```[a-z]*\s*\n[\s\S]*?\n```/.test(text) },
  ];
}

export type ProveOptions = {
  config: EvaConfig;
  store?: SecretStore;
  /** A provider name to prove instead of the chat role's model. */
  provider?: string;
  write?: (line: string) => void;
};

export type ProveResult = { ok: boolean; ref: string; reason?: string };

const keyNameOf = (config: EvaConfig, provider: string): string | null => {
  const entry = providerEntry(config, provider);
  if (!entry?.apiKey) return null;
  return entry.apiKey.slice(entry.apiKey.indexOf(":") + 1);
};

/**
 * Write the answer through the page's own renderer: the same bundle, the same
 * stylesheet, the same component. A file he can open, with no server running.
 */
export type ProveTarget = { ref: string; provider: string } | { reason: string };

/**
 * Which model this will call, decided without an argument.
 *
 * The chat role first, because that is the model eva actually answers on. When
 * the role is still on the stub, the first provider that has a key and a priced
 * model: a key he just pasted should be provable in one command, before he has
 * chosen anything in the dashboard.
 */
export function chooseTarget(config: EvaConfig, store?: SecretStore): ProveTarget {
  const hasKey = (provider: string): boolean => {
    const entry = providerEntry(config, provider);
    if (!entry) return false;
    if (!entry.apiKey) return true;
    const name = entry.apiKey.slice(entry.apiKey.indexOf(":") + 1);
    return Boolean(process.env[name]) || (store?.has(name) ?? false);
  };

  const chat = runtimeConfig(config, store).config.roles.chat?.model ?? "";
  const chatProvider = chat.includes("/") ? chat.slice(0, chat.indexOf("/")) : "";
  if (chatProvider && chatProvider !== "stub" && hasKey(chatProvider)) {
    return { ref: chat, provider: chatProvider };
  }

  const missingList: string[] = [];
  const unpriced: string[] = [];
  let usable = 0;
  for (const name of Object.keys(config.providers).sort()) {
    const entry = config.providers[name];
    const models = entry?.models ?? [];
    const local = !entry?.apiKey;
    // A local provider that has never answered has nothing to call, so it is not
    // a candidate and it does not stand in for a missing key.
    if (local && models.length === 0) continue;
    if (!local && !hasKey(name)) continue;
    usable += 1;
    const priced = models.find((model) => priceOf(config, `${name}/${model}`));
    if (priced) return { ref: `${name}/${priced}`, provider: name };
    if (models.length === 0) missingList.push(name);
    else unpriced.push(name);
  }

  if (usable === 0) {
    return { reason: "no provider has a key yet: run `eva ui`, paste one under NAMES, then run this again" };
  }
  if (unpriced.length > 0) {
    return {
      reason: `${unpriced.join(", ")} has a key but no priced model: add one to subagents.prices in eva.config.ts, then run this again`,
    };
  }
  return {
    reason: `${missingList.join(", ")} has a key but no model list yet: run \`eva ui\` and press \`refresh models\`, then run this again`,
  };
}

export async function runProve(options: ProveOptions): Promise<ProveResult> {
  const say = options.write ?? ((line: string) => console.log(line));
  const { config, store } = options;

  // Which model: the one the chat role is on, or a provider named on the command.
  let ref: string;
  if (options.provider) {
    const check = checkRoleChoice(config, { provider: options.provider }, store);
    if (!check.ok) {
      say(`cannot prove ${options.provider}: ${check.reason}`);
      return { ok: false, ref: options.provider, reason: check.reason };
    }
    ref = check.ref;
  } else {
    const target = chooseTarget(config, store);
    if ("reason" in target) {
      say(target.reason);
      return { ok: false, ref: "", reason: target.reason };
    }
    ref = target.ref;
    const roleModel = runtimeConfig(config, store).config.roles.chat?.model ?? "";
    if (roleModel !== ref) {
      say(`the chat role is on ${roleModel || "nothing"}, so this proves ${ref} instead.`);
      say(`choose it in the dashboard (\`eva ui\`, Models) to make it the chat role.`);
    }
  }

  const provider = ref.slice(0, ref.indexOf("/"));
  if (provider === "stub") {
    say(
      "the chat role is on the stub model, which never leaves the machine.\n" +
        "Paste a provider key in the dashboard (`eva ui`), choose a model there, then run this again.\n" +
        "To prove one provider without changing the role: `bun run prove <provider>`.",
    );
    return { ok: false, ref, reason: "stub" };
  }

  const keyName = keyNameOf(config, provider);
  const hasKey = keyName ? Boolean(process.env[keyName]) || (store?.has(keyName) ?? false) : true;
  if (!hasKey && keyName) {
    say(
      `no key for ${provider}: ${keyName} is not set.\n` +
        `Paste it in the dashboard (\`eva ui\`), or set it with:\n` +
        `  read -rs KEY; printf %s "$KEY" | bun run apps/runner/src/index.ts secret set ${keyName}`,
    );
    return { ok: false, ref, reason: "no key" };
  }

  const entry = config.providers[provider];
  say(`proving ${ref}`);
  say(`  endpoint   ${entry?.baseURL ?? "(built in)"}`);
  say(`  model      ${ref}`);
  say(`  prompt     ${PROVE_PROMPT}`);
  say(`  max tokens 600`);
  // What it can cost, before it is spent: the price table the ceilings read, and
  // the worst case at the cap, so nothing here is a surprise on a bill.
  const price = priceOf(config, ref);
  if (price) {
    const worst = (600 / 1_000_000) * price.out + (400 / 1_000_000) * price.in;
    say(`  cost       at most $${worst.toFixed(6)} (600 output and ~400 input tokens at $${price.in}/M in, $${price.out}/M out)`);
  } else {
    say(`  cost       no price line for ${ref}, so the ledger will count this call as free: add one to subagents.prices`);
  }
  say("");

  const result = await oneShot({
    ref,
    config,
    ...(store ? { secrets: store } : {}),
    prompt: PROVE_PROMPT,
    maxOutputTokens: 600,
  });
  const { tokensIn, tokensOut } = result;
  const text = result.text;
  const failure = result.error ?? null;

  if (failure || !text) {
    say(`FAILED: ${failure ?? "the provider returned nothing"}`);
    return { ok: false, ref, reason: failure ?? "empty answer" };
  }

  say("--- what came back -------------------------------------------------");
  say(text);
  say("--------------------------------------------------------------------");
  const cost = costOf(price, { in: tokensIn, out: tokensOut });
  // A provider that reports no usage is not a provider that spent nothing, so the
  // two cases are said differently rather than both printing a cost.
  const measured = tokensIn + tokensOut > 0;
  if (measured) {
    say(`tokens     ${tokensIn} in, ${tokensOut} out`);
  } else {
    say(`tokens     the provider reported no usage, so this run's cost is not measured`);
  }
  say(
    price
      ? measured
        ? `price      $${price.in}/M in, $${price.out}/M out → this call cost $${cost.toFixed(6)}`
        : `price      $${price.in}/M in, $${price.out}/M out (the price table the ceilings read)`
      : `price      no line for ${ref} in subagents.prices, so a ceiling counts it as free: add one`,
  );
  const checks = markdownChecks(text);
  say(`markdown   ${checks.map((check) => `${check.name} ${check.ok ? "yes" : "NO"}`).join(", ")}`);

  say("");
  say("the visual half: open `eva page`, send the same prompt, and the answer renders as markdown there.");
  const allShapes = checks.every((check) => check.ok);
  say("");
  say(allShapes ? "PASS: a real provider answered, and the answer carries every shape the transcript renders." : "PARTIAL: the call worked, but the answer is missing a shape; run it again or choose another model.");
  return { ok: true, ref };
}
