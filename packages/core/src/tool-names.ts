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

/** `fs.read` becomes `fs_read`. Anything else unusual becomes an underscore too. */
export function providerSafeName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_");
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
  // One call at a time per wrapped model: the loop is sequential, and a stale map
  // would only matter if two calls on the same instance were in flight at once.
  let reverse = new Map<string, string>();

  const buildMap = (tools: ToolLike[]): Map<string, string> => {
    const map = new Map<string, string>();
    const bySafe = new Map<string, string>();
    for (const tool of tools) {
      const safe = providerSafeName(tool.name);
      if (!PROVIDER_SAFE_NAME.test(safe)) {
        throw new ToolNameError(`"${tool.name}" cannot be sent to a provider: it has no safe form.`);
      }
      // OpenAI caps a function name at 64 characters, Anthropic at 128. Staying
      // under the smaller one means one serialisation fits every provider we ship.
      if (safe.length > PROVIDER_MAX_NAME_LENGTH) {
        throw new ToolNameError(
          `"${tool.name}" is ${safe.length} characters once serialised, over the ${PROVIDER_MAX_NAME_LENGTH} ` +
            "that OpenAI allows. Shorten the tool name.",
        );
      }
      const clash = bySafe.get(safe);
      if (clash !== undefined) {
        throw new ToolNameError(
          `"${clash}" and "${tool.name}" would both be sent as "${safe}", so a reply could not be ` +
            "told apart. Rename one of them.",
        );
      }
      bySafe.set(safe, tool.name);
      map.set(safe, tool.name);
    }
    return map;
  };

  const renameBack = (part: Record<string, unknown>): Record<string, unknown> => {
    const name = part.toolName;
    if (typeof name !== "string") return part;
    const internal = reverse.get(name);
    if (internal === undefined) {
      throw new ToolNameError(
        `the provider returned a tool call named "${name}", which is not one of the ` +
          `${reverse.size} tools it was given (${[...reverse.keys()].join(", ")}). It was refused rather than mapped to a guess.`,
      );
    }
    return { ...part, toolName: internal };
  };

  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }: { params: LanguageModelV4Params }) => {
        const tools = (params as { tools?: ToolLike[] }).tools;
        if (!Array.isArray(tools) || tools.length === 0) {
          reverse = new Map();
          return params;
        }
        reverse = buildMap(tools);
        return { ...params, tools: tools.map((tool) => ({ ...tool, name: providerSafeName(tool.name) })) };
      },
      wrapStream: async ({ doStream }: { doStream: () => Promise<StreamResult> }) => {
        const result = await doStream();
        const mapped = result.stream.pipeThrough(
          new TransformStream({
            transform(part, controller) {
              try {
                if (part.type === "tool-call" || part.type === "tool-input-start") {
                  controller.enqueue(renameBack(part as unknown as Record<string, unknown>));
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
      wrapGenerate: async ({ doGenerate }: { doGenerate: () => Promise<GenerateResult> }) => {
        const result = await doGenerate();
        return {
          ...result,
          content: result.content.map((part: { type: string }) =>
            part.type === "tool-call" ? (renameBack(part as unknown as Record<string, unknown>) as typeof part) : part,
          ),
        };
      },
    },
  } as never) as LanguageModel;
}
