/**
 * The tier table and the engine that reads it.
 *
 * The rule the whole design rests on: the model proposes, this decides. Nothing
 * a model says can raise a tier, and nothing a tool's input claims about itself
 * is trusted. Deny beats ask beats auto.
 */
import { homedir } from "node:os";
import { isAbsolute, resolve, sep } from "node:path";
import type { Channel, Decision, PolicyVerdict, ToolTier } from "@eva/protocol";
import { TOOL_DEFINITIONS } from "./definitions";

export type PolicyContext = {
  channel: Channel;
  /** Absolute path. Nothing outside it is touched without an approval. */
  workspaceRoot: string;
  /** The table says medium is auto at the keyboard. This can tighten it to ask. */
  mediumAtKeyboard: "auto" | "ask";
  shellAllowlist: string[];
};

export type PolicyInput = Record<string, unknown>;

/** Paths the agent may never read or write, whatever anyone approves. */
export const DENIED_PATHS = [
  "~/.ssh",
  "~/.aws",
  "~/.gnupg",
  "~/.config/gh",
  "~/.config/gcloud",
  "~/.local/share/keyrings",
];

/**
 * The files that decide what eva may do, and how it is reached. A change to any
 * of them is a change to the rules, so no tool writes one and no approval lifts
 * the refusal: the component that proposes changes must not be the component
 * that decides which changes are allowed.
 */
export const PROTECTED_FILES = [
  "packages/tools/src/policy.ts",
  "packages/config/src/index.ts",
  "packages/secrets/src/index.ts",
  "packages/core/src/subagents.ts",
  "eva.config.ts",
] as const;

const looksProtected = (value: string): boolean => {
  const normalised = value.replace(/\\/g, "/");
  if (PROTECTED_FILES.some((name) => normalised === name || normalised.endsWith(`/${name}`))) return true;
  // The store's own directory, including the encrypted fallback's key file.
  return normalised.includes("/.eva/secrets") || normalised.includes("/.vault/");
};

const deny = (rule: string, reason: string): PolicyVerdict => ({
  tier: "denied",
  decision: "deny",
  rule,
  reason,
});

const decide = (tier: ToolTier, ctx: PolicyContext, rule: string, reason: string): PolicyVerdict => {
  let decision: Decision;
  switch (tier) {
    case "low":
      decision = "auto";
      break;
    case "medium":
      decision =
        ctx.channel === "remote" ? "ask" : ctx.mediumAtKeyboard === "ask" ? "ask" : "auto";
      break;
    case "high":
      decision = "ask";
      break;
    case "denied":
      decision = "deny";
      break;
  }
  return { tier, decision, rule, reason };
};

const expand = (path: string): string =>
  path === "~" ? homedir() : path.startsWith("~/") ? homedir() + path.slice(1) : path;

const isInside = (root: string, candidate: string): boolean => {
  const rel = candidate === root ? "" : candidate.slice(root.length + 1);
  return (candidate === root || candidate.startsWith(root + sep)) && !rel.startsWith("..");
};

export type PathVerdict = {
  /** Absolute, normalised path. */
  absolute: string;
  insideWorkspace: boolean;
  denied: boolean;
  deniedBy?: string;
};

/** Where a tool's path argument really points, and whether it is allowed at all. */
export function inspectPath(path: unknown, ctx: PolicyContext): PathVerdict {
  if (typeof path !== "string" || path.length === 0) {
    return { absolute: "", insideWorkspace: false, denied: true, deniedBy: "path.missing" };
  }
  const absolute = resolve(ctx.workspaceRoot, expand(path));
  const deniedBy = DENIED_PATHS.map(expand).find(
    (deniedPath) => absolute === deniedPath || absolute.startsWith(deniedPath + sep),
  );
  return {
    absolute,
    insideWorkspace: isInside(ctx.workspaceRoot, absolute),
    denied: deniedBy !== undefined,
    ...(deniedBy ? { deniedBy } : {}),
  };
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "fish", "ksh"]);
const PRIVILEGE = new Set(["sudo", "su", "doas", "pkexec"]);

const baseName = (command: string): string => command.split("/").pop() ?? command;

/** Every shell check that has no exceptions, run before any tier is assigned. */
function inspectShell(input: PolicyInput): PolicyVerdict | undefined {
  const argv = input.argv;
  if (!Array.isArray(argv) || argv.length === 0 || argv.some((part) => typeof part !== "string")) {
    return deny("shell.argv", "shell.exec needs a non-empty argv array of strings.");
  }
  const parts = argv as string[];
  const command = baseName(parts[0] ?? "");
  if (PRIVILEGE.has(command) || parts.some((part) => PRIVILEGE.has(baseName(part)))) {
    return deny("shell.privilege", "Privilege escalation is never allowed, and no approval can allow it.");
  }
  if (SHELLS.has(command) && parts.some((part) => part === "-c" || part.startsWith("-c"))) {
    return deny(
      "shell.string",
      "Shell strings are refused: commands run as an argv array so the policy engine sees every word.",
    );
  }
  const removesRoot = parts.some((part, index) => {
    if (baseName(part) !== "rm") return false;
    const flags = parts.slice(index + 1).filter((next) => next.startsWith("-"));
    const targets = parts.slice(index + 1).filter((next) => !next.startsWith("-"));
    const recursive = flags.some((flag) => flag.includes("r") || flag.includes("R"));
    return recursive && targets.some((target) => target === "/" || target === "/*");
  });
  if (removesRoot) {
    return deny("shell.rm-root", "Recursive delete of the filesystem root is refused, whatever is approved.");
  }
  return undefined;
}

/**
 * The one entry point. `tool` is the registry name, `input` is the model's
 * arguments. The verdict is the whole answer: tier, decision, rule and reason.
 */
export function evaluate(tool: string, input: PolicyInput, ctx: PolicyContext): PolicyVerdict {
  switch (tool) {
    case "system.info":
      return decide("low", ctx, "system.info", "Reads a few facts about the machine.");

    case "fs.list": {
      const path = inspectPath(input.path ?? ".", ctx);
      if (path.denied) return deny(path.deniedBy ?? "path.denied", `${input.path} is on the never-touch list.`);
      return path.insideWorkspace
        ? decide("low", ctx, "fs.list.workspace", "Lists a directory inside the workspace.")
        : decide("high", ctx, "fs.list.outside", `Lists ${path.absolute}, which is outside the workspace.`);
    }

    case "fs.read": {
      const path = inspectPath(input.path, ctx);
      if (path.denied) return deny(path.deniedBy ?? "path.denied", `${input.path} is on the never-touch list.`);
      return path.insideWorkspace
        ? decide("low", ctx, "fs.read.workspace", "Reads a file inside the workspace.")
        : decide("high", ctx, "fs.read.outside", `Reads ${path.absolute}, which is outside the workspace.`);
    }

    case "fs.write": {
      const path = inspectPath(input.path, ctx);
      if (path.denied) {
        return deny(path.deniedBy ?? "path.denied", `${input.path} is on the never-touch list.`);
      }
      if (looksProtected(path.absolute)) {
        return deny(
          "fs.write.protected",
          `${path.absolute} is one of the files that decide what eva may do, so no tool writes it and no approval lifts this.`,
        );
      }
      if (path.absolute.endsWith(`${sep}.env`) || path.absolute.includes(`${sep}.env${sep}`)) {
        return deny("fs.write.dotenv", "Writing a .env file is refused: secrets do not belong in the workspace.");
      }
      return path.insideWorkspace
        ? decide("medium", ctx, "fs.write.workspace", `Writes ${path.absolute} inside the workspace.`)
        : decide("high", ctx, "fs.write.outside", `Writes ${path.absolute}, which is outside the workspace.`);
    }

    case "shell.exec": {
      const hard = inspectShell(input);
      if (hard) return hard;
      // A command that names one of the protected files is refused for the same
      // reason a write is. This catches the direct form, not a script that builds
      // the path from pieces, and the docs say so.
      const named = (input.argv as string[]).find((part) => looksProtected(part));
      if (named !== undefined) {
        return deny(
          "shell.protected",
          `That command names ${named}, which decides what eva may do, so it is refused whatever is approved.`,
        );
      }
      const command = baseName(String((input.argv as string[])[0]));
      return ctx.shellAllowlist.includes(command)
        ? decide("medium", ctx, "shell.allowlisted", `Runs ${command}, which is on the allowlist.`)
        : decide("high", ctx, "shell.unknown", `Runs ${command}, which is not on the allowlist.`);
    }

    case "agent.spawn":
      // Medium, because it spends tokens rather than because it touches a file.
      // The caps that decide whether it may run at all live in the runner, and
      // a refusal there is a row, the same as a refusal here.
      return decide(
        "medium",
        ctx,
        "agent.spawn",
        `Runs a sub-agent on "${String(input.job ?? "").slice(0, 80)}", which spends tokens.`,
      );

    case "memory.remember":
      // Low when it adds a row. Medium when it names an id, because that is a
      // rewrite of something that already exists and the old text is evidence.
      return input.id
        ? decide("medium", ctx, "memory.rewrite", `Rewrites fact ${String(input.id)}, replacing what it said.`)
        : decide("low", ctx, "memory.remember", "Keeps one short fact about him.");

    case "memory.search":
      return decide("low", ctx, "memory.search", "Reads back facts eva already kept.");

    case "memory.forget":
      // High, always. Deleting what was said is the one memory action that is
      // hard to undo, so it is a card with the exact text on it every time.
      return decide(
        "high",
        ctx,
        "memory.forget",
        input.id ? `Deletes fact ${String(input.id)} for good.` : `Deletes every fact matching "${String(input.match ?? "")}".`,
      );

    case "wake.create":
      return decide(
        "medium",
        ctx,
        "wake.create",
        `Schedules "${String(input.prompt ?? "").slice(0, 60)}" to run later, on its own.`,
      );

    case "wake.list":
      return decide("low", ctx, "wake.list", "Lists pending wakes.");

    case "wake.cancel":
      return decide("medium", ctx, "wake.cancel", `Cancels wake ${String(input.id)}.`);

    default:
      return deny("tool.unknown", `No tool named ${tool} is in the registry, so nothing may run it.`);
  }
}

/**
 * Every tool the registry knows, derived from the registry itself.
 *
 * This was a hand-written list of twelve names beside `TOOL_DEFINITIONS`, which
 * is the exact failure mode this repo keeps hitting: two lists of the same thing
 * that drift the first time someone adds a tool to one of them. `eva tools` and
 * the sub-agents' allowed-tool narrowing read this, so a tool missing here is a
 * tool the CLI does not show and a child may not be given.
 */
export const KNOWN_TOOLS: readonly string[] = TOOL_DEFINITIONS.map((definition) => definition.name);
export type KnownTool = string;
