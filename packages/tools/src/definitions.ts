/**
 * The M1 tool set. Each definition is dumb on purpose: it does the work and
 * throws a clear error when it cannot. Tiering, approvals and the audit trail
 * are applied by the caller, in one place, so no tool can opt itself out.
 */
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { z } from "zod";

export type ToolRunContext = {
  /** Absolute workspace root. Paths are resolved against it. */
  workspaceRoot: string;
  /** Ceiling for a shell call, in milliseconds. */
  timeoutMs: number;
};

export type ToolDefinition = {
  name: string;
  description: string;
  schema: z.ZodType;
  run: (input: never, ctx: ToolRunContext) => Promise<unknown>;
};

/** A refusal the model can read and act on, rather than a crash. */
export class ToolError extends Error {
  constructor(
    message: string,
    readonly kind: "input" | "refused" | "failed" | "timeout",
  ) {
    super(message);
    this.name = "ToolError";
  }
}

const MAX_READ_BYTES = 200_000;

export const fsList: ToolDefinition = {
  name: "fs.list",
  description:
    "List a directory inside the workspace. Returns names, types and sizes. Use this before reading a file you have not seen.",
  schema: z.object({
    path: z.string().default(".").describe("Directory, relative to the workspace root."),
  }),
  run: (async (input: { path?: string }, ctx: ToolRunContext) => {
    const target = resolve(ctx.workspaceRoot, input.path ?? ".");
    const entries = await readdir(target, { withFileTypes: true });
    const rows = await Promise.all(
      entries.slice(0, 500).map(async (entry) => {
        const full = resolve(target, entry.name);
        const info = await stat(full).catch(() => undefined);
        return {
          name: entry.name,
          type: entry.isDirectory() ? "dir" : entry.isFile() ? "file" : "other",
          bytes: info?.isFile() ? info.size : null,
        };
      }),
    );
    return { path: relative(ctx.workspaceRoot, target) || ".", entries: rows };
  }) as ToolDefinition["run"],
};

export const fsRead: ToolDefinition = {
  name: "fs.read",
  description:
    "Read a UTF-8 text file. Large files are truncated at maxBytes. Returns the content and whether it was cut.",
  schema: z.object({
    path: z.string().describe("File path, relative to the workspace root."),
    maxBytes: z.number().int().positive().max(MAX_READ_BYTES).default(50_000),
  }),
  run: (async (input: { path: string; maxBytes?: number }, ctx: ToolRunContext) => {
    const target = resolve(ctx.workspaceRoot, input.path);
    const info = await stat(target);
    if (info.isDirectory()) throw new ToolError(`${input.path} is a directory, not a file.`, "input");
    const buffer = await readFile(target);
    const limit = input.maxBytes ?? 50_000;
    const truncated = buffer.byteLength > limit;
    return {
      path: relative(ctx.workspaceRoot, target),
      content: buffer.subarray(0, limit).toString("utf8"),
      bytes: buffer.byteLength,
      truncated,
    };
  }) as ToolDefinition["run"],
};

export const fsWrite: ToolDefinition = {
  name: "fs.write",
  description:
    "Write a UTF-8 text file, creating parent directories. Overwrites an existing file. Returns the path and the byte count.",
  schema: z.object({
    path: z.string().describe("File path, relative to the workspace root."),
    content: z.string().describe("The whole file content. This replaces the file."),
  }),
  run: (async (input: { path: string; content: string }, ctx: ToolRunContext) => {
    const target = resolve(ctx.workspaceRoot, input.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, input.content, "utf8");
    return { path: relative(ctx.workspaceRoot, target), bytes: Buffer.byteLength(input.content) };
  }) as ToolDefinition["run"],
};

export const systemInfo: ToolDefinition = {
  name: "system.info",
  description: "Facts about the machine eva is running on: OS, kernel, CPU count, memory, Bun version.",
  schema: z.object({}),
  run: (async (_input: Record<string, never>, _ctx: ToolRunContext) => ({
    platform: process.platform,
    arch: process.arch,
    bun: Bun.version,
    cpus: navigator.hardwareConcurrency ?? null,
    memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    cwd: process.cwd(),
    pid: process.pid,
  })) as ToolDefinition["run"],
};

export type ShellResult = {
  code: number;
  output: string;
  durationMs: number;
  timedOut: boolean;
};

/**
 * Run a command through a real pseudo-terminal. Bun.Terminal is why there is no
 * node-pty here: the child sees a TTY, so colours and isatty() behave, and a
 * kill takes the process group with it.
 */
export async function runShell(
  argv: string[],
  ctx: Pick<ToolRunContext, "workspaceRoot" | "timeoutMs">,
): Promise<ShellResult> {
  const started = performance.now();
  const chunks: Uint8Array[] = [];
  let timedOut = false;
  const proc = Bun.spawn(argv, {
    cwd: ctx.workspaceRoot,
    env: process.env,
    terminal: {
      cols: 120,
      rows: 40,
      data(_terminal, data) {
        chunks.push(new Uint8Array(data));
      },
    },
  });
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, ctx.timeoutMs);
  const code = await proc.exited;
  clearTimeout(timer);
  const output = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
  return {
    code: timedOut ? 124 : code,
    output: output.length > 200_000 ? output.slice(0, 200_000) : output,
    durationMs: Math.round(performance.now() - started),
    timedOut,
  };
}

export const shellExec: ToolDefinition = {
  name: "shell.exec",
  description:
    "Run one command as an argv array (no shell string, no pipes). Returns exit code, output and duration. A non-zero exit is a normal result, not a crash.",
  schema: z.object({
    argv: z.array(z.string()).min(1).describe("The command and its arguments, for example [\"git\",\"status\",\"--short\"]."),
  }),
  run: (async (input: { argv: string[] }, ctx: ToolRunContext) => runShell(input.argv, ctx)) as ToolDefinition["run"],
};

/** What a parent asks for when it hands work to a child. Never a model. */
export type SpawnInput = {
  job: string;
  role?: string;
  tools?: string[];
  maxSteps?: number;
};

/**
 * `agent.spawn` is a tool like any other, and its executor lives in the runner
 * because that is where the caps, the database and the approver are. What is
 * fixed here is the input shape and the fact that it is a tool at all, so the
 * tier table sees it and no model can call it behind the policy engine's back.
 */
export const agentSpawn: ToolDefinition = {
  name: "agent.spawn",
  description:
    "Hand one self-contained job to a sub-agent with its own context and a narrow tool set. " +
    "The job text is everything the child knows: it never sees this conversation, so put what it needs in the job. " +
    "Returns a short summary, not a transcript, which is what makes it worth using when the work is large.",
  schema: z.object({
    job: z
      .string()
      .min(1)
      .describe("The whole job, in plain language, including anything the child needs to know to do it alone."),
    role: z
      .string()
      .min(1)
      .optional()
      .describe("The role to run on. Only roles the config allows are accepted, and a model never picks a model."),
    tools: z.array(z.string()).optional().describe("Narrow the child's tool set to these tool names."),
    maxSteps: z.number().int().positive().max(24).optional().describe("Step ceiling for the child."),
  }),
  run: (async () => {
    throw new ToolError(
      "agent.spawn is executed by the runner, which holds the caps and the audit trail. " +
        "Reaching this line means the build did not wire a spawn handler.",
      "refused",
    );
  }) as ToolDefinition["run"],
};

export const TOOL_DEFINITIONS: ToolDefinition[] = [fsList, fsRead, fsWrite, systemInfo, shellExec, agentSpawn];

export function findTool(name: string): ToolDefinition | undefined {
  return TOOL_DEFINITIONS.find((definition) => definition.name === name);
}
