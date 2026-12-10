# Memory, persistence, and improving itself

Three things that are easy to promise and easy to fake: that it remembers, that
it remembers when the machine dies, and that it gets better without becoming
something I cannot control. This is what each one means in the build.

Sections 1 and 2 are built, on 10 December 2026, and the tests that hold them are
named in [VERIFICATION.md](../VERIFICATION.md) rows B10 and B13 to B19. Section 3
is design: the leash is written down and nothing in the build crosses it yet,
because eva cannot edit its own source at all.

## 1. Write as it goes, never at the end

**The rule: nothing critical is held only in memory.** There is no shutdown hook,
because a lid close, a dead battery or a `kill -9` gives no clean moment to run
one, and an agent that saves its knowledge at exit is an agent that loses the
day's work the first time the power goes.

What that means in practice:

- **Every step is a committed row.** A message, a tool call, a run start, a run
  finish and a secret change each go to SQLite as they happen, in WAL mode. The
  database is the audit trail, not a cache of one.
- **The counters are queries, not variables.** Spend for a job, spend for a day,
  children running now, children per job: all `SELECT`s over `runs`. Restarting
  the process does not reset a budget or forget a refusal.
- **The knowledge file is written when the fact is learned**, not on the way out
  (section 2).
- **One repair at start.** A run left open by a dead process is closed by a sweep
  at start-up (`recoverInterruptedRuns`): status `error`, `stopped_by:
  interrupted`, and a line saying so. The audit trail never claims a run is still
  going when nobody is running it.

What this does not buy, stated plainly:

- A power cut can still lose the last writes that were in flight. WAL commits are
  fast, not magically durable at the nanosecond level. The window is milliseconds,
  not a session.
- A markdown file appended to at the moment of a crash can end in a partial line.
  The knowledge file is therefore rewritten whole and swapped in with an atomic
  rename, and the reader ignores a trailing partial line rather than failing.
- Nothing here is a backup. A corrupted SQLite file is a lost audit trail, and
  backups are M5.

## 2. What it learns about me is an asset, not a side effect

Two stores, one rule: **the database is the record, the files are the readable
copy**, generated from it, never edited by hand and never the other way round.

- `facts` table: `id`, `kind` (`about` | `preference` | `person` | `project`),
  `text`, `source` (the message or run it came from), `created_at`, and an FTS5
  index over `text`.
- `~/.eva/knowledge/about-me.md` and `~/.eva/knowledge/preferences.md`: rendered
  from the table after every write, each line carrying its date and source, so
  the file is something he can read, grep, diff and delete.
- `~/.eva/knowledge/index.md`: one line per fact kind with a count, so a growing
  store is still readable at a glance.

Writing happens through a tool (`memory.remember`, low tier for a fact about the
user, medium for anything that rewrites an existing fact) and by the summary
pass at the end of a long conversation. Reading happens in the prompt assembler:
recent turns verbatim, then the rolling summary, then the facts that match the
current message through FTS5, capped by a token budget. Not everything is
injected, because a memory that floods the context is worse than no memory.

"Forget that" deletes the row, re-renders the files, and the next retrieval
cannot return it. That is a delete, not a tombstone with a nicer name.

What this does not buy: keyword retrieval will feel dumb within a week of real
use. FTS5 finds "prefers short answers" when he asks about answer length, and
misses the same preference phrased as "don't ramble". Embeddings are the answer
and they are not in this milestone (open question in [04](04-open-questions.md)).

## 3. Improving itself, on a leash

He asked for an agent that can improve itself. The version worth building has a
hard boundary, and the boundary is about *applying* a change, not about having
the idea.

**What eva may do:**

- Notice that something about itself is wrong or could be better, and write it
  down: `~/.eva/proposals/<id>.md` with the reasoning, and `proposals/<id>.patch`
  with the change it would make.
- Run the tests against a proposed patch and report the result, so the proposal
  arrives with evidence rather than enthusiasm.
- Ask for it to be applied. That is a card, like any other high-tier call.

**What it can never do:**

- Apply the patch itself. There is no `proposal.apply` tool in the build; the
  apply path is a human running `git apply` and `bun test`, or approving a card
  that runs exactly that, on a patch he has read.
- Touch the rules that decide what it may do. The tier table
  (`packages/tools/src/policy.ts`), the approval defaults in `eva.config.ts`, the
  secrets store, the audit writers and the child-run caps are **denied paths** for
  `fs.write` and `shell.exec`, refused with a rule name, and no approval lifts a
  denial.

**Why that is structural rather than a promise.** Three enforcement points, none
of them a sentence in a prompt:

1. The policy table is code that is read at start-up, not a table in the database
   the agent can write. To change what eva may do, a file on disk changes and the
   process restarts, and both of those are visible to him.
2. Approval decisions are made in the runner, and a child run cannot approve
   anything: it forwards every card to the parent's approver. So a sub-agent
   cannot approve its own proposal either.
3. The apply step is a human action outside the loop. The model proposes; the
   filesystem refuses; he decides.

**What this does not cover**, and it is worth being blunt about:

- A human can approve a bad patch. The leash stops eva from rewriting its own
  rules; it does not stop him from doing it, and it should not.
- Behaviour can change through config without touching code: a new provider, a
  wider shell allowlist, a looser approval setting. That is a config edit and it
  needs the same review as a patch. Nothing here makes a config change safe.
- A dependency can change behaviour underneath a patch that looks innocent.
- Proposing is unrestricted on purpose. A model that can write files can write a
  proposal that is dangerous; the leash is on applying, and the tests are how a
  proposal earns trust.
