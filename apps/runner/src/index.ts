#!/usr/bin/env bun
/**
 * The CLI. This is the M1 surface: one process, no relay, no UI. It loads the
 * config, opens the database, wires the approval card to the terminal and runs
 * the loop.
 *
 *   eva chat "what is in this directory"     one shot
 *   eva chat                                 a small REPL
 *   eva tools                                the registry and its tiers
 *   eva runs                                 the last runs, from SQLite
 *   eva status
  eva secret set NAME      read a value from stdin and store it (never as an argument)
  eva secret list          names only, never a value
  eva secret rm NAME       delete one
  eva page                 the local page: the face, the cards, the conversation, on 127.0.0.1
  eva ui                   the local dashboard for pasting keys, on 127.0.0.1
  eva prove [provider]     one real call to the chat role, with tokens and cost, and the
                           answer rendered by the page; run it after pasting a key
  eva secrets              who changed which secret, and from where                               what config and workspace it found
 */
import { mkdirSync } from "node:fs";
import { createInterface, type Interface } from "node:readline/promises";
import {
  ConfigError,
  activeModel,
  describeProviders,
  egressHosts,
  expandHome,
  loadConfig,
  roleOverridePath,
  runtimeConfig,
  type EvaConfig,
} from "@eva/config";
import {
  ask,
  createSpawnHandler,
  fireDueWakes,
  wakePrompt,
  type ApprovalRequest,
  type Approver,
} from "@eva/core";
import {
  cancelWake,
  countFacts,
  openDatabase,
  pendingWakes,
  recordSecretChange,
  recoverInterruptedWakes,
  recoverInterruptedRuns,
  runsSummary,
  secretsLog,
  type EvaDatabase,
} from "@eva/memory";
import { openSecretStore, SecretError } from "@eva/secrets";
import { KNOWN_TOOLS, evaluate, type PolicyContext } from "@eva/tools";
import { startPage } from "./page";
import { readProviderFile, mergeProviders } from "./providers";
import { withDiscoveredModels } from "./discovery";
import { runProve } from "./prove";
import { startUi } from "./ui";

/** The files the dashboard writes. Both sit next to roles.json. */
const PROVIDER_FILE = "~/.eva/providers.json";
const MODEL_CACHE = "~/.eva/models.json";

type Flags = {
  config?: string;
  stub: boolean;
  askMedium: boolean;
  json: boolean;
  help: boolean;
};

function parseFlags(argv: string[]): { flags: Flags; rest: string[] } {
  const flags: Flags = { stub: false, askMedium: false, json: false, help: false };
  const rest: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--config") {
      flags.config = argv[index + 1];
      index += 1;
    } else if (arg === "--stub") {
      flags.stub = true;
    } else if (arg === "--ask-medium") {
      flags.askMedium = true;
    } else if (arg === "--json") {
      flags.json = true;
    } else if (arg === "--help" || arg === "-h") {
      flags.help = true;
    } else {
      rest.push(arg);
    }
  }
  return { flags, rest };
}

function help(): void {
  console.log(`eva - personal agent, M1 surface

  eva chat [prompt] [--stub] [--ask-medium] [--config path]
  eva tools
  eva runs [--json]         the last runs, with children indented under their parent
  eva status
  eva secret set NAME      read a value from stdin and store it (never as an argument)
  eva secret list          names only, never a value
  eva secret rm NAME       delete one
  eva page                 the local page: the face, the cards, the conversation, on 127.0.0.1
  eva ui                   the local dashboard for pasting keys, on 127.0.0.1
  eva secrets              who changed which secret, and from where
  eva wakes                the wakes still pending, and when they fire next
  eva wakes cancel <id>    cancel one
  eva wakes run            fire whatever is due now, once, and exit
  eva daemon               stay up and fire wakes as they come due

Flags
  --stub         use the stub provider in the config (no API key, no network)
  --ask-medium   ask for approval on medium-tier calls too, not just high
  --config path  load this config instead of ./eva.config.ts
  --json         machine-readable output where it applies`);
}

function buildPolicy(config: EvaConfig, flags: Flags): PolicyContext {
  return {
    channel: "cli",
    workspaceRoot: expandHome(config.workspaceRoot),
    mediumAtKeyboard: flags.askMedium ? "ask" : config.approvals.mediumAtKeyboard,
    shellAllowlist: config.shell.allowlist,
  };
}

/**
 * Lines from stdin, buffered. readline drops a line that arrives before anyone
 * asks for it, which breaks piped input and a fast typist alike; this keeps the
 * order and hands each line to whoever asks next.
 */
class LineQueue {
  private readonly lines: string[] = [];
  private readonly waiters: Array<(line: string | null) => void> = [];
  private closed = false;

  constructor(rl: Interface) {
    rl.on("line", (line: string) => {
      const waiter = this.waiters.shift();
      if (waiter) waiter(line);
      else this.lines.push(line);
    });
    rl.on("close", () => {
      this.closed = true;
      for (const waiter of this.waiters.splice(0)) waiter(null);
    });
  }

  next(promptText: string): Promise<string | null> {
    if (promptText) process.stdout.write(promptText);
    const buffered = this.lines.shift();
    if (buffered !== undefined) return Promise.resolve(buffered);
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve) => this.waiters.push(resolve));
  }
}

/**
 * The approval card. It shows the literal input, not a summary of it. No answer
 * is a deny: an approval has to be given, never inferred from silence.
 */
function terminalApprover(lines: LineQueue): Approver {
  return async (request: ApprovalRequest) => {
    console.log("");
    console.log(`  approval needed: ${request.tool}  [${request.tier}]`);
    console.log(`  why: ${request.reason}`);
    console.log(`  rule: ${request.rule}`);
    if (request.childRunId) console.log(`  child: ${request.childRunId}`);
    if (request.job) console.log(`  job: ${request.job}`);
    console.log(`  input: ${JSON.stringify(request.input ?? {}, null, 2)}`);
    const answer = await lines.next("  allow this? [y/N] ");
    if (answer === null) {
      console.log("  no answer on stdin, treated as a deny");
      return { approved: false, by: "cli:no-answer" };
    }
    return { approved: /^y(es)?$/i.test(answer.trim()), by: "cli:keyboard" };
  };
}

/** A representative input per tool, only to show a tier in `eva tools`. */
function sampleInput(tool: string): Record<string, unknown> {
  switch (tool) {
    case "fs.list":
    case "fs.read":
      return { path: "notes/todo.md" };
    case "fs.write":
      return { path: "notes/todo.md", content: "x" };
    case "shell.exec":
      return { argv: ["git", "status", "--short"] };
    case "agent.spawn":
      return { job: "summarise every markdown file in docs/" };
    case "memory.remember":
      return { text: "prefers short answers", kind: "preference" };
    case "memory.search":
      return { query: "answers" };
    case "memory.forget":
      return { match: "short answers" };
    case "wake.create":
      return { prompt: "check the build", at: new Date(Date.now() + 3_600_000).toISOString() };
    case "wake.cancel":
      return { id: "wake_..." };
    default:
      return {};
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of Bun.stdin.stream()) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
}

async function main(): Promise<number> {
  const [command = "chat", ...argv] = process.argv.slice(2);
  const { flags, rest } = parseFlags(argv);
  if (flags.help || command === "help" || command === "--help") {
    help();
    return 0;
  }

  const loaded = await loadConfig(flags.config);
  const store = openSecretStore();
  // Providers are data: the catalog, then what the dashboard added, then the
  // config file where it still declares something. Then each provider is asked
  // what it serves, from a 24-hour cache, so no model list is maintained by hand.
  const providerRead = readProviderFile(expandHome(PROVIDER_FILE));
  if (providerRead.error) console.error(`note: ${providerRead.error}`);
  const merged = mergeProviders(loaded, providerRead.file);
  const discovered = await withDiscoveredModels(merged.config, {
    store,
    path: expandHome(MODEL_CACHE),
    ...(command === "ui" || command === "status" ? { refresh: false } : {}),
  });
  const config = discovered.config;
  const workspaceRoot = expandHome(config.workspaceRoot);
  mkdirSync(workspaceRoot, { recursive: true });
  const db: EvaDatabase = openDatabase(expandHome(config.database));
  // Nothing critical lives only in memory, so a hard stop is repaired here
  // rather than by a shutdown hook that a dead battery never runs.
  const interrupted = recoverInterruptedRuns(db);
  const stuckWakes = recoverInterruptedWakes(db);
  if (interrupted > 0 && (command === "status" || command === "chat")) {
    console.log(`note: ${interrupted} run(s) were interrupted when the process stopped, and are now closed as errors`);
  }
  if (stuckWakes > 0 && (command === "status" || command === "wakes" || command === "daemon")) {
    console.log(`note: ${stuckWakes} wake(s) were mid-fire when the process stopped; see eva wakes for what happened`);
  }
  const policy = buildPolicy(config, flags);

  // Before any command that may call a model, so a stub run never needs a key.
  if (flags.stub) {
    config.roles.chat = { model: "stub/echo", fallback: [] };
    config.roles.worker = { model: "stub/echo", fallback: [] };
  }

  if (command === "secret") {
    const [action, name] = rest;
    if (action === undefined || action === "list") {
      const names = store.list();
      if (names.length === 0) console.log(`no secrets in ${store.where()}`);
      for (const entry of names) console.log(entry);
      return 0;
    }
    if (action === "set") {
      if (!name) {
        console.error("usage: eva secret set NAME   (the value is read from stdin)");
        return 2;
      }
      const value = await readStdin();
      if (!value) {
        console.error("no value on stdin. Try: read -rs KEY; printf %s \"$KEY\" | eva secret set " + name);
        return 2;
      }
      try {
        store.set(name, value);
      } catch (error: unknown) {
        if (error instanceof SecretError) {
          console.error(`secret error: ${error.message}`);
          return 2;
        }
        throw error;
      }
      recordSecretChange(db, { name, action: "set", surface: "cli" });
      console.log(`set ${name} in ${store.where()}`);
      return 0;
    }
    if (action === "rm" || action === "delete") {
      if (!name) {
        console.error("usage: eva secret rm NAME");
        return 2;
      }
      store.delete(name);
      recordSecretChange(db, { name, action: "delete", surface: "cli" });
      console.log(`removed ${name}`);
      return 0;
    }
    console.error(`unknown secret action "${action}". Try: set, list, rm`);
    return 2;
  }

  if (command === "secrets") {
    const rows = secretsLog(db, 20);
    if (rows.length === 0) console.log("no secret changes recorded");
    for (const row of rows) {
      console.log(`${row.created_at}  ${row.action.padEnd(6)} ${row.surface.padEnd(3)} ${row.name.padEnd(24)} ${row.rule} by ${row.approved_by ?? "-"}`);
    }
    return 0;
  }

  if (command === "page") {
    const port = Number(rest[0] ?? 7789);
    let page: ReturnType<typeof startPage>;
    try {
      page = startPage({
        config,
        db,
        ...(store ? { store } : {}),
        policy,
        port: Number.isFinite(port) ? port : 7789,
      });
    } catch (error) {
      // One line, the reason, and the command that fixes it. No stack: this is
      // the state a pull leaves behind, not a crash.
      console.error(`eva page: ${(error as Error).message}`);
      return 1;
    }
    console.log(`eva page  ${page.url}`);
    console.log(`  loopback only, one session token, and the token is in the link above`);
    console.log(`  ctrl-c to stop`);
    await new Promise<void>((resolve) => {
      process.on("SIGINT", () => {
        page.stop();
        resolve();
      });
    });
    return 0;
  }

  if (command === "ui") {
    const portFlag = rest.find((arg) => arg.startsWith("--port="));
    const port = portFlag ? Number(portFlag.split("=")[1]) : 7788;
    const expected = Object.values(config.providers)
      .map((entry) => entry.apiKey)
      .filter((ref): ref is string => Boolean(ref))
      .map((ref) => ref.slice(ref.indexOf(":") + 1));
    const ui = startUi({
      store,
      config,
      baseConfig: loaded,
      providerFile: expandHome(PROVIDER_FILE),
      modelCache: expandHome(MODEL_CACHE),
      expected,
      port,
      onWrite: (change) => {
        recordSecretChange(db, { name: change.name, action: change.action, surface: "ui" });
      },
      // A role change goes in the same log as a key change: who, what, when and
      // from where, and never a value.
      onRoleChange: (change) => {
        recordSecretChange(db, {
          name: `role:${change.role}`,
          action: "set",
          surface: "ui",
          tier: "config",
          rule: `model=${change.model}`,
          approvedBy: change.by,
        });
      },
    });
    console.log(`dashboard  ${ui.url}`);
    console.log(`store      ${store.where()}`);
    console.log("open that link once. The token is in the fragment, so it never reaches a log.");
    console.log("ctrl-c to stop.");
    await new Promise<void>((resolve) => {
      process.on("SIGINT", () => {
        ui.stop();
        resolve();
      });
    });
    return 0;
  }

  if (command === "prove") {
    // One command, no arguments: it proves the chat role, or the first provider
    // that has a key, and says which before it calls anything.
    const result = await runProve({
      config,
      store,
      ...(rest[0] ? { provider: rest[0] } : {}),
    });
    return result.ok ? 0 : 2;
  }

  if (command === "tools") {
    for (const name of KNOWN_TOOLS) {
      const verdict = evaluate(name, sampleInput(name), policy);
      console.log(`${name.padEnd(12)} ${verdict.tier.padEnd(7)} ${verdict.decision.padEnd(5)} ${verdict.reason}`);
    }
    return 0;
  }

  if (command === "runs") {
    const rows = runsSummary(db, 40);
    if (flags.json) {
      console.log(JSON.stringify(rows, null, 2));
      return 0;
    }
    if (rows.length === 0) console.log("no runs yet");
    const line = (row: (typeof rows)[number], depth: number) => {
      const who = `${(row.role ?? "-").padEnd(7)} ${row.model ?? "-"}`;
      const cost = `$${(row.cost_usd ?? 0).toFixed(4)}`;
      const stopped = row.stopped_by && row.stopped_by !== "model" ? `  stopped: ${row.stopped_by}` : "";
      const indent = depth === 0 ? "" : `${"    ".repeat(depth)}└ `;
      console.log(
        `${indent}${row.started_at}  ${row.status.padEnd(8)} ${String(row.steps).padStart(2)} steps  ${who}  ${cost}  ${row.id}${stopped}`,
      );
    };
    const byParent = new Map<string, typeof rows>();
    for (const row of rows) {
      if (!row.parent_run_id) continue;
      const list = byParent.get(row.parent_run_id) ?? [];
      list.push(row);
      byParent.set(row.parent_run_id, list);
    }
    const shown = new Set<string>();
    const walk = (row: (typeof rows)[number], depth: number) => {
      if (shown.has(row.id)) return;
      shown.add(row.id);
      line(row, depth);
      for (const child of byParent.get(row.id) ?? []) walk(child, depth + 1);
    };
    for (const row of rows) if (!row.parent_run_id) walk(row, 0);
    // A child whose parent fell outside the window still gets printed.
    for (const row of rows) if (!shown.has(row.id)) line(row, 1);
    return 0;
  }

  if (command === "status") {
    console.log(`workspace  ${workspaceRoot}`);
    console.log(`database   ${expandHome(config.database)}`);
    console.log(`roles      ${Object.keys(config.roles).join(", ")}`);
    const runtime = runtimeConfig(config, store);
    const overridden = Object.keys(runtime.override).filter((key) => key !== "updatedAt" && key !== "by");
    console.log(
      `chat model ${activeModel(config, "chat", store)} fallback: ${runtime.config.roles.chat?.fallback.join(", ") || "none"}`,
    );
    console.log(`worker     ${activeModel(config, "worker", store)}`);
    console.log(
      `override   ${overridden.length > 0 ? `${overridden.join(", ")} from ${roleOverridePath(config)}` : `none (${roleOverridePath(config)})`}`,
    );
    if (runtime.error) console.log(`override!  ${runtime.error}`);
    console.log(`approvals  medium at keyboard: ${policy.mediumAtKeyboard}`);
    console.log(`shell      ${config.shell.allowlist.join(" ")}`);
    console.log(`secrets    ${store.where()}`);
    const wakes = pendingWakes(db);
    const nextWake = wakes
      .map((wake) => wake.next_due_at)
      .filter((value): value is string => Boolean(value))
      .sort()[0];
    console.log(
      `memory     ${countFacts(db)} facts, knowledge in ${expandHome(config.memory.knowledgeDir)}`,
    );
    console.log(
      `wakes      ${wakes.length} pending${nextWake ? `, next ${nextWake}` : ""}${wakes.length ? " (eva wakes)" : ""}`,
    );
    const providers = describeProviders(config, store);
    console.log(`providers  ${providers.length === 0 ? "none configured" : ""}`);
    for (const line of providers) console.log(`  ${line}`);
    console.log(`egress     ${egressHosts(config).join(", ") || "no model host"}`);
    const sub = config.subagents;
    console.log(
      `subagents  worker role ${sub.workerRole}, depth ${sub.maxDepth}, ${sub.maxConcurrent} at once, ` +
        `${sub.maxPerJob} per job, $${sub.jobSpendCeilingUsd}/job, $${sub.daySpendCeilingUsd}/day`,
    );
    console.log(`runtime    bun ${Bun.version} on ${process.platform}/${process.arch}`);
    return 0;
  }

  if (command === "wakes" || command === "daemon") {
    const [action, wakeId] = rest;

    if (action === "cancel") {
      if (!wakeId) {
        console.error("eva wakes cancel needs an id; eva wakes lists them");
        return 2;
      }
      const cancelled = cancelWake(db, wakeId);
      console.log(cancelled ? `cancelled ${wakeId}` : `no pending wake with id ${wakeId}`);
      return cancelled ? 0 : 1;
    }

    if (action === undefined) {
      const rows = pendingWakes(db);
      if (flags.json) {
        console.log(JSON.stringify(rows, null, 2));
        return 0;
      }
      if (rows.length === 0) {
        console.log("no pending wakes");
        return 0;
      }
      for (const wake of rows) {
        const every = wake.interval_minutes ? ` every ${wake.interval_minutes}m` : "";
        console.log(`${wake.id}  ${wake.kind}${every}  due ${wake.next_due_at}`);
        console.log(`  ${wake.prompt.replace(/\s+/g, " ").slice(0, 120)}`);
      }
      return 0;
    }

    if (action !== "run" && command !== "daemon") {
      console.error(`unknown action "${action}"; try eva wakes, eva wakes cancel <id>, eva wakes run`);
      return 2;
    }

    // A wake fires through the same ask() as anything he types: same tools, same
    // tiers, same approval card. Nothing about it being scheduled lowers a bar.
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: Boolean(process.stdin.isTTY),
    });
    const lines = new LineQueue(rl);
    const approve = terminalApprover(lines);
    const spawn = createSpawnHandler({ config, db, approve, policy, secrets: store });

    const tick = async () => {
      const outcomes = await fireDueWakes(
        db,
        async (wake, info) => {
          const prompt = wakePrompt(wake, info.lateBySeconds, config);
          console.log(`\n  [wake ${wake.id} firing${info.lateBySeconds > config.wakes.lateGraceSeconds ? `, ${Math.round(info.lateBySeconds / 60)}m late` : ""}]`);
          const result = await ask(
            {
              config,
              db,
              approve,
              policy,
              secrets: store,
              spawn,
              channel: "cli",
              ...(wake.conversation_id ? { conversationId: wake.conversation_id } : {}),
              onText: (delta) => process.stdout.write(delta),
            },
            prompt,
          );
          process.stdout.write("\n");
          return { runId: result.runId };
        },
        { limit: 5 },
      );
      for (const outcome of outcomes) {
        if (outcome.error) console.log(`  [wake ${outcome.wake.id} failed: ${outcome.error}]`);
      }
      return outcomes.length;
    };

    try {
      if (command === "daemon") {
        console.log(`eva daemon - ticking every ${config.wakes.tickSeconds}s - ctrl-c to stop`);
        for (;;) {
          await tick();
          await Bun.sleep(config.wakes.tickSeconds * 1000);
        }
      }
      const fired = await tick();
      if (fired === 0) console.log("nothing due");
      return 0;
    } finally {
      rl.close();
    }
  }

  if (command !== "chat") {
    console.error(`unknown command "${command}". Try: eva --help`);
    return 2;
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
  const lines = new LineQueue(rl);
  const approve = terminalApprover(lines);

  // The sub-agent layer. The handler carries the caps, the audit trail and the
  // parent's approver; a child never gets an approver of its own.
  const spawn = createSpawnHandler({
    config,
    db,
    approve,
    policy,
    secrets: store,
    onEvent: (event) => {
      if (event.type === "spawn") console.log(`  [child ${event.runId} started at depth ${event.depth}]`);
    },
  });

  const prompt = rest.join(" ").trim();

  try {
    if (prompt) {
      const result = await ask(
        { config, db, approve, policy, secrets: store, spawn, onText: (delta) => process.stdout.write(delta) },
        prompt,
      );
      process.stdout.write("\n");
      for (const call of result.toolCalls) {
        const who = call.approvedBy ? ` approved by ${call.approvedBy}` : "";
        console.log(`  [${call.tool} ${call.status} ${call.rule}${who}]`);
      }
      console.log(`  [model ${result.model}, ${result.steps} steps, run ${result.runId}]`);
      return 0;
    }

    console.log(`eva - ${config.roles.chat?.model ?? "no model"} - workspace ${workspaceRoot}`);
    console.log("type a message, or \"exit\"");
    let conversationId: string | undefined;
    for (;;) {
      const raw = await lines.next("\nyou> ");
      if (raw === null) break;
      const line = raw.trim();
      if (!line) continue;
      if (line === "exit" || line === "quit") break;
      process.stdout.write("eva> ");
      const result = await ask(
        { config, db, approve, policy, conversationId, secrets: store, spawn, onText: (delta) => process.stdout.write(delta) },
        line,
      );
      conversationId = result.conversationId;
      process.stdout.write("\n");
      for (const call of result.toolCalls) {
        const who = call.approvedBy ? ` approved by ${call.approvedBy}` : "";
        console.log(`  [${call.tool} ${call.status} ${call.rule}${who}]`);
      }
    }
    return 0;
  } finally {
    rl.close();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    if (error instanceof ConfigError) {
      console.error(`config error: ${error.message}`);
    } else {
      console.error(`eva failed: ${(error as Error).message}`);
    }
    process.exit(1);
  });
