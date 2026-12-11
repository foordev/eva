/**
 * What a model can do, known before the call rather than discovered by failing.
 *
 * The failure this prevents: an image sent to a model that only takes text, and
 * a provider error that reads like a bug in eva. The rule for answering is
 * narrow on purpose:
 *
 *   1. the provider's own `/models` metadata, where it publishes any. That is
 *      the only source that stays true as models come and go;
 *   2. a small map for the families that publish nothing, written down here and
 *      marked as a guess about a family rather than a fact about a model;
 *   3. otherwise "unknown", and unknown always lets the call through. Inventing
 *      a limitation is worse than the provider's own refusal, because it is a
 *      refusal eva cannot explain.
 */
export type Support = "yes" | "no" | "unknown";

export type Capabilities = {
  images: Support;
  tools: Support;
  streaming: Support;
  /** Where the answers came from, so a refusal can say why it is sure. */
  source: "metadata" | "family" | "unknown";
};

const support = (value: unknown): Support => {
  if (value === true) return "yes";
  if (value === false) return "no";
  return "unknown";
};

const list = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/**
 * Read what a provider says about one model. The shapes are the ones in the
 * wild: OpenRouter's `architecture` and `supported_parameters`, a flat
 * `capabilities` object, and the plain `modalities` list some gateways send.
 */
export function fromMetadata(entry: unknown): Partial<Capabilities> {
  if (!entry || typeof entry !== "object") return {};
  const model = entry as Record<string, unknown>;
  const out: Partial<Capabilities> = {};

  const architecture = model.architecture as Record<string, unknown> | undefined;
  const input = [
    ...list(architecture?.input_modalities),
    ...list(model.input_modalities),
    ...list(model.modalities),
  ];
  if (input.length > 0) out.images = input.includes("image") || input.includes("images") ? "yes" : "no";

  const parameters = [...list(model.supported_parameters), ...list(architecture?.supported_parameters)];
  if (parameters.length > 0) out.tools = parameters.some((name) => name === "tools" || name === "tool_choice") ? "yes" : "no";
  if (parameters.length > 0) out.streaming = parameters.includes("stream") ? "yes" : "no";

  const capabilities = model.capabilities as Record<string, unknown> | undefined;
  for (const [key, field] of [
    ["images", "vision"],
    ["images", "images"],
    ["tools", "tools"],
    ["tools", "function_calling"],
    ["streaming", "streaming"],
  ] as const) {
    const value = capabilities?.[field] ?? model[`supports_${field}`];
    const known = support(value);
    if (known !== "unknown" && out[key] === undefined) out[key] = known;
  }
  return out;
}

/**
 * The families that publish nothing. Deliberately short and deliberately
 * conservative: an entry here is a claim about a family that will age, so only
 * families whose behaviour is well known are listed, and anything not listed is
 * "unknown" and allowed.
 */
const FAMILIES: Array<{ match: RegExp; capabilities: Partial<Capabilities> }> = [
  // Text-only families, where sending an image is a certain failure.
  { match: /^(gpt-3\.5|text-davinci|davinci)/i, capabilities: { images: "no", tools: "no" } },
  { match: /^(deepseek-chat|deepseek-reasoner)/i, capabilities: { images: "no" } },
  { match: /^llama-3\.[13]/i, capabilities: { images: "no" } },
  { match: /^(mixtral|mistral-7b|mistral-small)/i, capabilities: { images: "no" } },
  // Families that do take images.
  { match: /^(gpt-4o|gpt-4\.1|gpt-4-turbo|o3|o4)/i, capabilities: { images: "yes", tools: "yes" } },
  { match: /^claude-(3|4)/i, capabilities: { images: "yes", tools: "yes" } },
  { match: /^gemini/i, capabilities: { images: "yes", tools: "yes" } },
  { match: /(llava|qwen.*vl|pixtral|.*-vision)/i, capabilities: { images: "yes" } },
];

export function fromFamily(modelId: string): Partial<Capabilities> {
  for (const family of FAMILIES) {
    if (family.match.test(modelId)) return family.capabilities;
  }
  return {};
}

/**
 * The answer for one model: metadata first, then the family map, then unknown.
 * A field the metadata answers is never overridden by the map.
 */
const compose = (modelId: string, known: Partial<Capabilities>): Capabilities => {
  const guessed = fromFamily(modelId);
  const pick = (field: "images" | "tools" | "streaming"): Support =>
    known[field] ?? guessed[field] ?? "unknown";
  return {
    images: pick("images"),
    tools: pick("tools"),
    streaming: pick("streaming"),
    source: Object.keys(known).length > 0 ? "metadata" : Object.keys(guessed).length > 0 ? "family" : "unknown",
  };
};

export function capabilitiesOf(modelId: string, metadata?: unknown): Capabilities {
  return compose(modelId, fromMetadata(metadata));
}

/**
 * The same answer from capabilities already parsed and cached by discovery, so
 * the dashboard and any caller can read them with no network at all.
 */
export function capabilitiesOfStored(modelId: string, stored?: Record<string, string>): Capabilities {
  const known: Partial<Capabilities> = {};
  for (const field of ["images", "tools", "streaming"] as const) {
    const value = stored?.[field];
    if (value === "yes" || value === "no") known[field] = value;
  }
  return compose(modelId, known);
}

export type Needs = { images?: boolean; tools?: boolean; streaming?: boolean };

/**
 * Why a call should not be made, or null when it should. Only a capability that
 * is known to be absent refuses: "unknown" lets the call through, and the
 * provider's own error is then the honest answer.
 */
export function refusal(modelId: string, capabilities: Capabilities, needs: Needs): string | null {
  const missing = (Object.keys(needs) as Array<keyof Needs>).filter(
    (field) => needs[field] === true && capabilities[field] === "no",
  );
  if (missing.length === 0) return null;
  const names = missing.map((field) => (field === "images" ? "images" : field)).join(" and ");
  const why =
    capabilities.source === "metadata"
      ? "its provider's own model list says so"
      : "it is a family that does not take them";
  return `${modelId} does not take ${names} (${why}), so nothing was sent`;
}
