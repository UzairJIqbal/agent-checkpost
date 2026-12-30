# Agent Checkpost

A local policy layer for AI coding agents. A developer runs `npx agent-checkpost init`; from then on, every tool call Claude Code makes is checked against a rules file before it runs. The answer is allow, ask or deny, always with a reason. Every decision is logged, secrets stay hidden from the model, new rules can be replayed on past sessions before they go live, and a local dashboard shows it all.

Keep code plain and readable. When you make a design choice, name the principle and the trade-off in simple words, and explain a new term the first time you use it.

This file is the project's memory: every decision that is still true, one line each, with its reason. Plans in `prompts/` are history (`prompts/README.md` indexes them).

## Product limits

- v1 is Claude Code only, macOS only. Codex, Linux and Windows come later.
- Five parts: check (the hook), secrets, scan (plugins, skills, MCP servers), replay, dashboard.
- Not in v1: accounts, login, cloud sync, hosted database, telemetry, team features, a Claude Code plugin, any LLM call. If a request needs one, say so and ask.
- Never describe it as "the first" or invent users, stars, testimonials or benchmark numbers. Similar tools exist.

## Look

Not decided yet. The dashboard gets its own look in its own plan. Voice: short, plain, honest. A deny reason says what was blocked, by which rule, and what to do next.

## Commands

Run from the root. Update this list if a name changes.

```bash
pnpm install
pnpm lint
pnpm typecheck
pnpm test          # Vitest, all packages
DIFFERENTIAL=all SEED=18 pnpm vitest run packages/engine/test/differential.test.ts   # full shell comparison, about 2.5 minutes
pnpm build
pnpm --filter @agent-checkpost/dashboard dev   # 127.0.0.1:5173 only
```

## Docs first

Never assume a version or a field name: read `package.json`, then the docs for that version. Hook details change often.

- **Claude Code hooks:** https://code.claude.com/docs/en/hooks (run `claude --version` first)
- **Parser:** `web-tree-sitter` and `tree-sitter-bash` READMEs. No good skill exists for these.
- **Tests and repo:** skills `vitest`, `pnpm`.
- **Dashboard:** skills `frontend-design`, `vercel-react-best-practices` (skip its Next.js parts; we use Vite).
- **CI and release:** skill `github-actions-hardening`, and https://docs.npmjs.com/trusted-publishers
- When a skill and the installed package disagree, trust the package.

## Who owns what

Each kind of data has one source of truth. Ask before moving a responsibility.

- **Rules:** one YAML file. Humans write it; code only reads and validates it.
- **Decisions:** `packages/engine`. A pure function: tool call plus rules in, decision plus reason out. No file, network or clock access, so the hook and replay share the same code and always agree.
- **Hook:** `packages/cli`. A command hook, one short process per tool call. Reads JSON on stdin, calls the engine, writes one log line, prints the decision. No background server: nothing to keep alive.
- **Log:** an append-only JSONL file is the truth. SQLite is a copy built from it for the dashboard and can be deleted and rebuilt at any time.
- **Secrets:** macOS Keychain, reached only through the `SecretStore` interface, so other systems can be added later without touching the hook.
- **Past sessions:** Claude Code owns its transcripts in `~/.claude/projects`. We only read them.
- **Hook registration:** Claude Code's `~/.claude/settings.json`. We add and remove our own entry and nothing else.
- **Dashboard:** `packages/dashboard`, Vite and React, served by a small local server started from the CLI. It shows data and makes no decisions.
- **Release:** GitHub Actions publishes to npm with trusted publishing. No npm token is stored anywhere.

## Design invariants

Safety rests on these. Never break one without asking; every plan says which it touches.

1. **No LLM in the decision path.** The same call with the same rules always gives the same answer, so it can be tested and explained.
   - **Limits are counts we choose,** never a clock or a stack overflow, so the hook and replay agree.
2. **Fail closed.** Any error (bad YAML, crash, timeout, a command we cannot parse) denies with a clear reason. A broken guard must not open the gate.
3. **One order of precedence:** a locked rule wins; then the more specific rule; on a tie, deny > ask > allow. Specific means it identifies the call more exactly, not that it is more dangerous. Specific is a ladder, not points: exact match > pattern with `*` > whole tool; between two patterns, more fixed (non-`*`) characters wins.
   - **Locked against locked: the strictest wins** (deny > ask > allow), with no ladder, so a locked deny never loses.
   - **Fixed characters are counted on the normalized form,** after `~` is expanded, so `~/x` and `/Users/dev/x` name the same file and count the same. The cost: a `~` rule against a `*`-first rule can depend on the home folder's length; lock a rule that must hold everywhere.
   - **No rule matches: no decision.** We stay silent, log it, and Claude Code's own permission prompt applies.
4. **Nothing leaves the machine.** Our code makes no network calls. Any local server listens on 127.0.0.1 only.
5. **A real secret is never written down:** not in logs, reasons, errors, SQLite, test fixtures, or the command text handed back to Claude Code.
6. **Redact before output leaves us.** A known secret value in tool output becomes `*****` before the model sees it, and before anything is logged.
7. **Parse commands, never regex them.** Every command inside `&&`, `|`, `$( )` and `bash -c` is checked. The strictest answer wins for the whole call: deny > ask > no decision > allow, so one allowed command never hides an unknown one.
   - **A value we cannot know before the command runs** (`$FOLDER`, `$(...)`, a glob like `.e*`) answers ask, unless a rule denies it. An allow rule cannot cover it, because we cannot say what it would allow. `$HOME`, `$PWD` and `~` are known.
   - **A variable or git setting that holds code, and code in a quoted array index,** answers ask unless a rule denies it.
   - **A line the parser cannot parse still denies** (invariant 2).
   - **A file named as an argument can only make the answer stricter.** Only a redirect's file must be allowed too.
   - **An ask or deny on Edit also applies to files written from Bash.**
   - **The parser and hook plans must cover the checklist** in "Ways around it" in `prompts/02-decision-engine.md` (wrappers, redirects, file arguments, symlinks).
8. **Never damage the user's setup.** Back up `settings.json` before writing, change only our entry, and make `init` safe to run twice.
9. **Scanning only reads.** It never runs, installs or imports what it scans.
10. **Every decision is recorded and explained:** the call, the answer, the rule that decided, and the reason.

## Open decisions

Not settled. Do not pick one silently: ask the owner when a plan needs it, then move the answer into the sections above.

- Where the rules file lives, and whether a project's own file may loosen the user's rules. A cloned repo could ship a file that allows everything.
- How to stop the agent from editing the rules file, the log or our hook entry.
- Which SQLite library. `node:sqlite` needs no install but was still a release candidate in Node 26.13.
- How the engine ships. The published cli depends on `@agent-checkpost/engine`, so before release we either bundle the engine into the cli or publish it too. Both WASM files must ship with it.

## Cost safety

- The hook runs on every tool call, so its time is the main cost. Every plan that touches it reports the measured time per call. The limit is set in the first hook plan, after measuring on the owner's Mac.
- Free tools only. Ask before adding any service or dependency; each dependency is also a supply-chain risk in a security tool.

## Rules

- TypeScript 6.0, strict. It stays below 7 until typescript-eslint supports 7 (it needs `<6.1`). Validate every outside input with a schema: hook JSON, YAML, transcripts, files being scanned.
- Test secrets are fake and clearly marked. Never read the owner's real `.env`, Keychain items or transcripts in a test.
- Secret patterns copied from Gitleaks or Betterleaks keep their license notice and a README credit.
- Every engine rule has a test for the dangerous case and one for a harmless look-alike (`rm -rf ~` and `echo "rm -rf ~"`).
- Ask before deleting data, changing the YAML format, publishing, tagging or pushing.
- When you need input, use the question panel: two to four options, recommended first.

## Building from designs

If a design image is attached, match its layout, spacing, colors and copy, and list what it leaves unclear. Data that has no source yet is a decision in the plan, never faked. Every screen handles loading, empty and error states.

## Known gotchas

- **A failing hook lets the call through.** Any exit code except 0 or 2, invalid JSON, a missing Node or a timeout counts as a non-blocking error by default. Register the hook with `"onFailure": "block"` (Claude Code 2.1.295 or later) and still catch errors in our code, so the user gets a useful reason.
- **`allow` skips Claude Code's own prompt.** Printing nothing with exit 0 means "no decision" and the normal prompt still appears. They are not the same.
- **Our `allow` is not final.** Claude Code's own deny and ask rules still apply after it.
- **`updatedInput` replaces the whole input,** so send back the unchanged fields too. Never put a real secret in it.
- **`PostToolUse` can replace output with `updatedToolOutput`,** but that changes only what the model sees; the tool has already run.
- **A string inside `bash -c "..."` is plain text to the parser.** Parse it again.
- **`AGENTS.md` is ignored if a `CLAUDE.md` exists** here or in a folder above. Do not create one unless it imports this file.
- **pnpm 12.11+ links dependency skills into `.claude/skills`.** On upgrade, add `skills: { dirs: [] }` to `pnpm-workspace.yaml` (12.9 rejects the key).
- **valibot and yaml error messages quote input values.** Map them to our own text by code; never forward a library message.
- **Startup is most of the engine's cost** (about 27 ms cold against 1 ms warm). Keep imports small in the hook.
- **Tool names are case-sensitive.** A rule on `bash` would never match, so a case-only mistake is a load error.
- **Tests read workspace packages from source** via the `source` export condition, set in `ssr.resolve.conditions` with Vite's defaults listed again. Builds use `dist/`.
- **The hook must start Node with `--no-wasm-tier-up` and `--no-wasm-dynamic-tiering`.** Without both, each Bash call takes far longer. Replay should not use them.
- **Real shells run only through `test/shell.ts`:** harmless lines, an empty temporary folder, a short timeout.
- **The grammar can be wrong without an error.** Syntax not on the allowlist denies; run the full comparison after any parser change.

## How we build features

**Design session** ("plan with me", "walk me through"): write no code. Start from zero and ask one or two simple questions per turn, each with a recommended answer and its trade-off. Save the hard ones for last. Push back when an answer breaks an invariant. End with a summary to approve, then save it.

**Small change** (one sentence, no invariant touched), or a prompt starting with "just do it": do it, run the checks, report.

**Anything bigger:**

1. **Understand.** Read this file, the code involved, the matching skills and the docs.
2. **Ask** about anything unclear in scope, behavior or safety. Pick sensible defaults for the rest and list them.
3. **Plan.** Copy `prompts/TEMPLATE.md` to `prompts/NN-feature-name.md`, fill it in, set `Status: review`, and add it to `prompts/README.md`.
4. **IMPORTANT: stop for approval.** Write no code until the owner approves. Summarize the plan in five lines and ask: approve, or change something.
5. **Build** step by step. Tick a step only when its check passes. If something new comes up that the plan did not approve, stop and ask.
6. **Verify.** Run every check in the plan and show the output.
7. **Close out.** Fill in `Result` and `What we learned`, set `Status: done`, and propose edits to this file. Keep it under 170 lines. Ask before saving them.

## Reporting

End every code change with these headings, leaving out empty ones:

- **Done:** the outcome, then each file changed and why.
- **Verified:** each check with ✅ or ❌ and its output. Never ✅ without running it.
- **Design:** the principle used and the invariants touched.
- **Spent:** hook time per call if it changed, new dependencies, and session usage if the tool shows it. Never guess a number.
- **You need to:** what only the owner can do.
- **Test it yourself:** numbered steps ending with `Expected:`.

## Checks

- `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` pass.
- Any change to a decision has a test that fails without it.
- No real secret appears in the diff, the logs or the test output.
