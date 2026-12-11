/**
 * Tool names at the provider boundary.
 *
 * Our registry names tools with dots: `fs.read`, `agent.spawn`, `memory.remember`.
 * That is the name in the tier table, the audit row and the docs, and it stays
 * that way. Several providers will not accept it: OpenAI's function-name pattern
 * is `^[a-zA-Z0-9_-]+$`, Anthropic's is the same shape, and DeepSeek enforces it
 * by rejecting the request with "Invalid 'tools[0].function.name'". So the names
 * are translated here, on the way out, and translated back on the way in, before
 * the SDK matches the call to a tool.
 *
 * The rule is general rather than a DeepSeek special case: everything that leaves
 * this process gets a name made only of characters every provider accepts. A name
 * that comes back and is not in the map it was sent is refused, never guessed at,
 * because guessing would mean running a tool the model did not ask for.
 */
import { wrapLanguageModel, type LanguageModel } from "ai";

/** The characters OpenAI, Anthropic and DeepSeek all accept in a function name. */
export const PROVIDER_SAFE_NAME = /^[a-zA-Z0-9_-]+$/;

/** OpenAI's ceiling; Anthropic allows 128, so the smaller one is the rule. */
export const PROVIDER_MAX_NAME_LENGTH = 64;

export class ToolNameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolNameError";
  }
}

/**
 * `fs.read` becomes `fs__read`: a dot becomes a double underscore, which is
 * reversible. The first version of this used a single underscore and a map held
 * in the middleware, and the map went stale when two calls shared one wrapped
 * model, which produced the worst possible error: a refusal naming a tool that
 * was in the list it printed. The name is now its own inverse, so nothing has to
 * be remembered between the request and the reply.
 */
export function providerSafeName(name: string): string {
  if (name.includes("__")) {
    throw new ToolNameError(
      `"${name}" contains "__", which is the escape this uses for a dot. Rename the tool.`,
    );
  }
  return name.replace(/\./g, "__").replace(/[^a-zA-Z0-9_-]/g, "_");
}

/** The inverse. `fs__read` is `fs.read` again, with nothing remembered. */
export function internalToolName(safe: string): string {
  return safe.replace(/__/g, ".");
}

type ToolLike = { name: string };

/** Just enough of the SDK's shapes to stay typed without importing its internals. */
type LanguageModelV4Params = { tools?: ToolLike[] } & Record<string, unknown>;
type StreamPart = { type: string; toolName?: string } & Record<string, unknown>;
type StreamResult = { stream: ReadableStream<StreamPart> } & Record<string, unknown>;
type GenerateResult = { content: Array<{ type: string; toolName?: string }> } & Record<string, unknown>;

/**
 * Wrap a model so that tool names cross the boundary in a provider-safe form.
 * The map is built from the tools of each call and used to translate the reply
 * back, so an unknown name in the reply is a refusal rather than a lookup miss.
 */
export function withProviderSafeToolNames(model: LanguageModel): LanguageModel {
  const namesOf = (params: { tools?: ToolLike[] }): string[] =>
    (params.tools ?? []).map((tool) => tool.name);

  /**
   * Every tool name the reply is allowed to use, derived from the parameters of
   * the same call. The middleware is handed the transformed parameters, so their
   * names are safe ones and the inverse gives back exactly the set that was sent.
   */
  const known = (params: { tools?: ToolLike[] }): Set<string> =>
    new Set(namesOf(params).map(internalToolName));

  const renameBack = (part: Record<string, unknown>, allowed: Set<string>): Record<string, unknown> => {
    const name = part.toolName;
    if (typeof name !== "string") return part;
    const internal = internalToolName(name);
    if (allowed.size > 0 && !allowed.has(internal)) {
      throw new ToolNameError(
        `the provider returned a tool call named "${name}", which is not one of the ` +
          `${allowed.size} tools it was given (${[...allowed].join(", ")}). It was refused rather than mapped to a guess.`,
      );
    }
    return { ...part, toolName: internal };
  };

  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }: { params: LanguageModelV4Params }) => {
        const tools = params.tools;
        if (!Array.isArray(tools) || tools.length === 0) return params;
        // Refuse a collision before anything is sent: two tools that serialise to
        // the same name could not be told apart in a reply.
        const seen = new Map<string, string>();
        for (const tool of tools) {
          const safe = providerSafeName(tool.name);
          if (safe.length > PROVIDER_MAX_NAME_LENGTH) {
            throw new ToolNameError(
              `"${tool.name}" is ${safe.length} characters once serialised, over the ` +
                `${PROVIDER_MAX_NAME_LENGTH} that OpenAI allows. Shorten the tool name.`,
            );
          }
          const clash = seen.get(safe);
          if (clash !== undefined) {
            throw new ToolNameError(
              `"${clash}" and "${tool.name}" would both be sent as "${safe}", so a reply could not be ` +
                "told apart. Rename one of them.",
            );
          }
          seen.set(safe, tool.name);
        }
        return { ...params, tools: tools.map((tool) => ({ ...tool, name: providerSafeName(tool.name) })) };
      },
      wrapStream: async ({
        doStream,
        params,
      }: {
        doStream: () => Promise<StreamResult>;
        params: LanguageModelV4Params;
      }) => {
        const allowed = known(params);
        const result = await doStream();
        const mapped = result.stream.pipeThrough(
          new TransformStream({
            transform(part, controller) {
              try {
                if (part.type === "tool-call" || part.type === "tool-input-start") {
                  controller.enqueue(renameBack(part as Record<string, unknown>, allowed));
                  return;
                }
                controller.enqueue(part);
              } catch (error) {
                controller.error(error);
              }
            },
          }),
        );
        return { ...result, stream: mapped };
      },
      wrapGenerate: async ({
        doGenerate,
        params,
      }: {
        doGenerate: () => Promise<GenerateResult>;
        params: LanguageModelV4Params;
      }) => {
        const allowed = known(params);
        const result = await doGenerate();
        return {
          ...result,
          content: result.content.map((part: { type: string }) =>
            part.type === "tool-call"
              ? (renameBack(part as unknown as Record<string, unknown>, allowed) as typeof part)
              : part,
          ),
        };
      },
    },
  } as never) as LanguageModel;
}
