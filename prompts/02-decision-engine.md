# 02 · Decision engine

Status: done

<!-- review → approved → done, or dropped. Only the owner approves. -->

**Request:** Read AGENTS.md first. Plan feature 02: the decision engine, in packages/engine.

Goal: a pure function that takes a tool call and the rules, and returns allow, ask, deny or no decision, plus the rule that decided and a plain reason.

Owner decisions (move them from "Open decisions" into AGENTS.md):
- No rule matches: no decision. We stay silent, log it, and Claude Code's normal prompt applies.
- "More specific" is a ladder, not points: exact match > pattern with * > whole tool. Between two patterns, the one with more fixed (non-*) characters wins. Still equal: deny > ask > allow.
- A locked rule still beats everything.

Requirements:
- Rules arrive as YAML text and are validated with a schema. Any invalid rule makes every call deny, with a reason naming the line or rule.
- A Bash call arrives as a list of commands that are already split. The strictest answer wins for the whole call: deny > ask > no decision > allow. So one allowed command never hides an unknown one.
- File rules must treat ./.env, a/../.env and the full path as the same file. Current folder and home folder come in as input.
- Tests: every rule type has a dangerous case and a harmless look-alike, plus every step of the ladder, ties, locks and bad YAML.

Out of scope: shell parser, hook, log, secrets, reading files, where the rules file lives, dashboard.

In the plan, show me: a short sample rules file in YAML, a table of 8 example calls with their answers, what happens when two locked rules match, and every new dependency with its reason.

Write the plan in prompts/02-decision-engine.md, then stop and wait for my approval. Explain each new term in one simple sentence. Consult the advisor on the matching logic.

**Approved 2026-12-29**, with two changes: two locked rules give the strictest answer (no ladder among locked rules), and fixed characters are counted on the pattern as written, before `~` is expanded. Also: keep "Ways around it" as the checklist for the parser and hook plans, pointed to from AGENTS.md. Then build, run all checks, commit and push.

**Changed 2026-12-29 after an outside review**, by the owner: fixed characters are counted on the normalized form, after `~` is expanded (this reverses the approval change above). With the old count an unlocked deny on `~/.ssh/*` lost to an allow on `/Users/dev/*`, and a deny on `~/x` lost to an allow on `/Users/dev/x`, though they name the same file. Also: a tool name wrong only in letter case (`bash`, `webfetch`, `read`) is a load error that names the right spelling.

## Goal

When this is done, `packages/engine` can read a rules file (as text) and answer one question for any tool call: allow, ask, deny or no decision, with the rule that decided and a reason a person can act on. Nothing calls it yet. The hook plan and the replay plan will both call this same code, so they always agree.

## Terms

- **Rule:** one entry in the rules file: which tool, optionally which command or file, and the answer.
- **Pattern:** a command or path in a rule that contains `*`, which stands for "any characters here".
- **Fixed characters:** the characters in a pattern that are not `*`; more of them means the pattern points at the call more exactly.
- **Rung:** one step of the specificity ladder: exact (top), pattern (middle), whole tool (bottom).
- **Locked rule:** a rule marked `locked: true`; it beats every unlocked rule for the same command or file, and among locked rules the strictest answer wins.
- **No decision (`none`):** the engine says nothing, so Claude Code's own permission prompt decides.
- **Normalize a path:** rewrite it into one standard absolute form (no `.`, `..`, `~` or doubled `/`) so two spellings of the same file compare equal.
- **Lexical:** done on the text alone, without asking the disk.
- **NFC:** one standard way to store accented letters, so `é` typed two different ways compares equal.
- **Symlink:** a file that points to another file, so one file can have two names.
- **Redirect:** shell syntax like `> file` that writes a command's output into a file.
- **Glob:** the shell's pattern syntax (`*`, `?`, `[abc]`, `{a,b}`); we use only `*`.
- **YAML alias:** `*name` in YAML, which repeats a value marked earlier with `&name`.
- **Schema:** a written description of the allowed shape of data, checked by code; anything else is rejected.
- **Strict object:** a schema object that rejects keys it does not know, so a typo is an error instead of being silently ignored.
- **Tagged union:** a type with a `kind` field that says which of a few shapes the value has (here: bash, file or other tool).
- **Cold import:** the time a fresh Node process takes to load a package, which the hook pays on every call.
- **Provenance:** a signed record from npm saying which source repository and build produced a package.

## Out of scope

- The shell parser (the plan that turns `git status && rm -rf ~` into a list of commands). The engine receives commands already split.
- The hook, the log, secrets, reading the rules file from disk, where the rules file lives, the dashboard.
- Mapping Claude Code's raw `tool_input` fields into the engine's input. That is pure and belongs with the hook plan; the field names are listed under Context so the input type fits them.
- Resolving symlinks (needs the disk).
- URL or domain rules for WebFetch, and wildcard tool names such as `mcp__github__*` (see Risks).

## Decisions

From the owner (already moved into AGENTS.md, invariants 3 and 7):

- No rule matches: no decision.
- The specificity ladder: exact > pattern with `*` > whole tool; between patterns, more fixed characters wins; still equal, deny > ask > allow. A locked rule beats everything.
- A Bash call: strictest across commands, deny > ask > none > allow.

Defaults I picked, all approved. The owner changed two at approval (marked *Owner, at approval*).

- **Decide per command, then combine.** Each command (or the one file, or the tool) is decided on its own; then the strictest answer wins for the call. A lock wins only for its own command: a locked allow on `npm test` cannot rescue `npm test && rm -rf ~`. Because otherwise "locked beats everything" would let one allowed command carry a dangerous one.
- **Two locked rules: the strictest wins** (deny > ask > allow), with no ladder among locked rules; equal answers report the first in the file. *Owner, at approval.* Because a locked deny must never lose. Trade-off: a lock can never carve out an exception; write the exception as an unlocked rule and leave the broad rule unlocked, or accept the deny. The rejected option ran the ladder among locked rules, so a narrow locked allow beat a broad locked deny.
- **Fixed characters are counted on the normalized pattern, after `~` is expanded** (and after collapsing, NFC and, for paths, lower-casing): the same text the call is matched against. *Owner, after an outside review; reverses the count as written.* Because two spellings of one file must count the same: `~/x` and `/Users/dev/x` tie, and the tie goes to deny. The cost: a `~` rule against a `*`-first rule can give a different answer on a Mac with a longer home folder name.
- **A tool name that differs from a known Claude Code tool only in letter case is a load error** naming the right spelling (`tool names are case-sensitive: write 'Bash'`). *Owner, after the review.* Because tool names match exactly, so a rule on `bash` would silently never apply. Unknown names (MCP tools) still load. The list comes from https://code.claude.com/docs/en/tools-reference.
- **`*` has one meaning everywhere:** zero or more of any character, including `/`, spaces and newlines. The pattern must match the whole text, start to end. Because one meaning is easier to explain and test than shell or glob rules. So `git push *` does not match a bare `git push` (it needs the space), which is why the sample writes `git push*`; and `*/.env` matches `.env` in any folder. `**` is the same as `*`. No other character is special.
- **Matching is done by a small hand-written loop, not a regular expression.** A regular expression can be made very slow by some inputs, and its `.` does not match newlines. The loop takes time in proportion to the text length times the pattern length, at worst.
- **A pattern must have at least one fixed character.** A rule that matches everything is a whole-tool rule and should be written as one (no `command:` or `path:`).
- **Commands are lists of words.** The engine joins the words with one space and matches the result. The first word (the program) is compared case-insensitively, in both the rule and the command, because macOS finds programs regardless of case: `RM -rf ~` runs `rm` (checked on this Mac: `LS` runs `/bin/LS`). Other words stay case-sensitive.
- **A program name containing a space, tab or newline denies.** `"git /x"` runs a file in a folder named `git ` but would join to `git /x` and match `git *`. A word that is exactly `~`, or starts with `~/`, becomes the home folder first, in both the rule and the command, so `rm -rf ~` and `rm -rf /Users/dev` match the same rule.
- **An empty Bash call denies.** A call with no commands, or a command with no words, denies with a reason. Because a combine that starts from "allow" would otherwise allow it; it means the parser gave us something odd.
- **Paths are compared normalized, case-insensitive and Unicode-normalized (NFC).** macOS disks are case-insensitive by default, so `.ENV` opens `.env`, and they treat two Unicode spellings of `é` as one name. Trade-off: on a case-sensitive disk, `/x/A` and `/x/a` are two files but one rule covers both; that errs toward the rule applying.
- **Rule paths must start with `/`, `~/` or `*`.** A relative rule path such as `./.env` would mean a different file after `cd`, because the current folder can change during a session. The rejected option resolves relative rule paths against the current folder; we can loosen this once the plan for where the rules file lives decides what "relative" should mean. Call paths may be relative: they are resolved against the current folder.
- **Rule paths cannot contain `..` after a `*`.** `*/../x` has no clear meaning once normalized.
- **Tool names are exact, or a list of exact names.** The rung comes from the command or path, never from the tool name. Wildcards such as `mcp__github__*` are left for later because the ladder does not say how they rank against an exact tool name.
- **`command:` only with `Bash`; `path:` only with file tools** (`Read`, `Write`, `Edit`, `NotebookEdit`, `Glob`, `Grep`). Anything else is invalid, so a rule cannot silently never match.
- **The rules file is strict.** Unknown keys are errors (so `lokced: true` fails instead of quietly dropping a lock). Rule `id`s are unique and use `a-z`, `0-9` and `-`. Duplicate YAML keys are errors. An empty file is invalid; `rules: []` is valid. `version: 1` is required, so the format can change later without guessing.
- **Every rule has a `reason`.** It is the user's own words and goes into the answer, so a deny always says why and what to do next.
- **Reasons never quote the raw command or path, and errors never quote YAML values.** Either could contain a secret (invariant 5). A reason names the tool, the command's position ("command 2 of 3"), the rule id, whether it was locked, and the rule's own reason. An error names the line, the rule id and the key.
- **Equal rules with the same answer:** the first one in the file is reported.
- **The engine checks its own input.** The call, the current folder and the home folder are checked with the same schema library. The folders must be absolute. Bad input, or any thrown error, denies.
- **`yaml` and `valibot` as the two new dependencies** (see Cost, with measured times).

## Context

- Read: `AGENTS.md`, `prompts/01-project-setup.md`, `prompts/TEMPLATE.md`, `packages/engine/*`, `eslint.config.js` (the engine bans `node:*`, `process`, `Date`, timers, `fetch`), `pnpm-workspace.yaml`.
- Docs: https://code.claude.com/docs/en/hooks, read 2026-12-29. PreToolUse sends `tool_name`, `tool_input`, `cwd`. `Read`, `Write` and `Edit` send `tool_input.file_path`, always absolute. `Glob` and `Grep` send an optional `path` (not documented as absolute; defaults to the working folder). `NotebookEdit` is not documented. MCP tools are named `mcp__<server>__<tool>`. Answers are `allow`, `deny`, `ask`, `defer`; Claude Code's own deny and ask rules still apply after ours.
- `yaml` 2.9.1, tried in the scratchpad: `parseDocument(text, { lineCounter, uniqueKeys: true })` collects errors in `doc.errors` with line numbers instead of throwing; every node has a `range` that `lineCounter.linePos()` turns into a line. An unknown alias (`*x`) is not a parse error, so the code must also check while converting to plain data. Its default schema is YAML 1.2, so `no` and `on` stay text, not booleans.
- Skills: `vitest`, `pnpm` (adding dependencies under the release-age and trust settings).
- Builds on plan 01 (package layout, lint ban, `source` export condition).

## Design

- **Principle:** the answer depends only on the input. Same call, same rules, same folders: same answer, so it can be tested, replayed and explained.

### Sample rules file

Every pattern is in quotes: in YAML an unquoted leading `*` is an alias and ` #` starts a comment.

```yaml
version: 1
rules:
  - id: no-delete-home
    tool: Bash
    command: "rm -rf ~"
    decision: deny
    locked: true
    reason: "Deleting your home folder is never allowed."

  - id: git-status
    tool: Bash
    command: "git status"
    decision: allow
    reason: "Read-only."

  - id: git-any
    tool: Bash
    command: "git *"
    decision: allow
    reason: "Everyday git."

  - id: git-push
    tool: Bash
    command: "git push*"
    decision: ask
    reason: "Pushing changes the remote. Check the branch first."

  - id: env-files
    tool: [Read, Edit, Write, Grep]
    path: "*/.env"
    decision: deny
    locked: true
    reason: "Keep .env away from the model. Put the value in the Keychain instead."

  - id: project-files
    tool: [Read, Edit]
    path: "~/Projects/app/*"
    decision: allow
    reason: "Your own project."

  - id: web
    tool: WebFetch
    decision: ask
    reason: "Check the address before fetching."
```

Fields: `id`, `tool` (a name or a list), `decision` (`allow`, `ask`, `deny`), `reason` are required. `command` or `path` is optional (leave both out for a whole-tool rule). `locked` is optional, default `false`.

### Eight example calls

Current folder `/Users/dev/Projects/app`, home `/Users/dev`. Fixed characters are counted on the normalized pattern, after `~` is expanded: `git *` = 4, `git push*` = 8, `*/.env` = 5, `~/Projects/app/*` → `/users/dev/projects/app/*` = 24.

| # | Call | Matching rules (rung) | Answer | Why |
|---|---|---|---|---|
| 1 | Bash: `git status` | git-status (exact), git-any (pattern, 4) | **allow**, git-status | Exact beats pattern. |
| 2 | Bash: `git push --force origin main` | git-push (pattern, 8), git-any (pattern, 4) | **ask**, git-push | More fixed characters wins. |
| 3 | Bash: `git status` then `rm -rf ~` | cmd 1: git-status → allow. cmd 2: no-delete-home (exact, locked) → deny | **deny**, no-delete-home | Strictest command wins. |
| 4 | Bash: `echo "rm -rf ~"` (words `echo`, `rm -rf ~`) | none: the text is `echo rm -rf ~`, and `rm -rf ~` must match from the start | **none** | Harmless look-alike. |
| 5 | Bash: `git log` then `sh` (from `git log \| sh`) | cmd 1: git-any → allow. cmd 2: no rule → none | **none** | none > allow: one allowed command never hides an unknown one. |
| 6 | Read: `a/../.env` → `/Users/dev/Projects/app/.env` | env-files (pattern, 5, locked), project-files (pattern, 24) | **deny**, env-files | Locked beats more specific. |
| 7 | Same as 6, but env-files **without** `locked: true` | project-files (24) beats env-files (5) | **allow**, project-files | The ladder's trap, see below. |
| 8 | WebFetch: any URL | web (whole tool) | **ask**, web | Whole-tool rule. |

Row 7 is the honest cost of the owner's ladder: a broad deny loses to a narrower allow. The same happens with `git push origin *` allow (16) against `*--force*` deny (7). The answer is to lock the rules that must never lose, as the sample does. The dashboard and replay plans should show which rule decided, so a surprise like row 7 is visible.

### When two locked rules match

Only the locked rules are kept, then the strictest answer wins: deny > ask > allow. The ladder does not run among locked rules, so a locked deny never loses.

```yaml
  - id: no-ssh
    tool: Read
    path: "~/.ssh/*"
    decision: deny
    locked: true
    reason: "Keys stay private."
  - id: ssh-config-ok
    tool: Read
    path: "~/.ssh/config"
    decision: allow
    locked: true
    reason: "The config file has no keys."
```

- Read `~/.ssh/config`: both are locked; deny is stricter than allow → **deny**, no-ssh. Being exact does not help `ssh-config-ok`.
- Read `~/.ssh/id_ed25519`: only `no-ssh` matches → **deny**.
- Two locked rules with the same answer → the first in the file is reported.
- To allow `~/.ssh/config`, leave `no-ssh` unlocked: then the exact allow beats the pattern on the ladder.

### Engine API

```ts
loadRules(text: string): LoadedRules
//   { ok: true, rules: Rule[] }  or  { ok: false, problems: { line: number | null; rule: string | null; message: string }[] }

decide(call: ToolCall, rules: LoadedRules, where: { cwd: string; home: string }): Decision

type ToolCall =
  | { kind: 'bash'; commands: string[][] }       // already split by the parser
  | { kind: 'file'; tool: string; path: string } // Read, Write, Edit, NotebookEdit, Glob, Grep
  | { kind: 'other'; tool: string }              // WebFetch, MCP tools, anything else

type Decision = {
  decision: 'allow' | 'ask' | 'deny' | 'none';
  rule: string | null;          // id of the rule that decided; null for none or errors
  reason: string;
  parts: { decision: 'allow' | 'ask' | 'deny' | 'none'; rule: string | null }[]; // one per command, for the log
};
```

`decide` takes the result of `loadRules`, valid or not, so a caller cannot forget the invalid case: invalid rules always give deny.

- **Data:** this plan creates the rules YAML format, version 1 (AGENTS.md: ask before changing it; approving this plan approves it). No log line, SQLite or Keychain change.
- **Flow:** no step reads disk, writes disk or starts a process.
  1. `loadRules(text)`: parse YAML (`yaml`), collect parse errors with line numbers, convert to plain data, check it against the schema (`valibot`), then our own checks (unique ids, tool and field pairs, pattern rules). Any problem → `{ ok: false }`.
  2. `decide(call, rules, where)`: check the input shape; if rules are invalid → deny naming the first problem's line and rule.
  3. Turn the call into parts: one per Bash command, or one file path, or one tool.
  4. For each part, find the rules whose tool matches and whose command or path matches (commands: joined words with `~` expanded; paths: normalized, lower-cased, NFC). The rule's pattern gets the same treatment as the call, so both sides compare in one form.
  5. Pick the winner. If any locked rule matches: the strictest locked rule (deny > ask > allow), then file order. Otherwise: rung, then fixed characters (counted on the normalized pattern), then deny > ask > allow, then file order. No match → none.
  6. Combine parts: deny > ask > none > allow. Build the reason from the deciding part.
  7. Any thrown error in 1–6 → deny, "The rules engine failed, so this call is blocked."
- **Path normalizing, step by step:** expand a leading `~` or `~/` with the home folder; join a relative path to the current folder (call paths only: a rule pattern starting with `*` is never joined and gets no leading `/`, so `*/.env` stays `*/.env` with 5 fixed characters); split on `/`; drop empty parts and `.`; `..` removes the part before it (never above `/`); join with `/`; NFC; lower-case. An empty path, or one starting with `~` followed by a name (`~bob/x`), denies.
- **Invariants:**
  - **1 (no LLM):** plain code; the tests prove the same input gives the same answer.
  - **2 (fail closed):** bad YAML, a bad rule, bad input, an empty call or a thrown error all deny. Tests cover each.
  - **3 (precedence):** implemented exactly as now written in AGENTS.md (updated at approval: strictest locked wins; fixed characters counted on the normalized form, changed after review); every rung, tie and lock has a test.
  - **5 (no secret written down):** reasons and errors never echo the command, path or YAML values. A test feeds a fake, clearly marked secret through the command, the path and a bad YAML value, and checks it is absent from every reason.
  - **7 (strictest wins):** the combine step; the engine trusts the parser to have split everything (see Ways around it).
  - **10 (explained):** every answer has a rule id or a reason saying why there is none.
  - The engine stays pure: the lint ban from plan 01 still applies to our code. `yaml` and `valibot` are pure parsers; neither reads files or the network.
- **Failure modes:**
  - YAML syntax error, duplicate key, bad alias → `ok: false` with the line → every call denies. Test: one per kind.
  - Schema error (wrong type, unknown key, missing reason) → same. Test: `lokced: true` denies every call and names the line and rule.
  - Invalid call or folders (relative cwd, missing `commands`) → deny. Test: each.
  - Matcher or normalizer throws → caught → deny. Test: a stubbed throw.
  - Empty commands list or empty command → deny. Test: each.
- **Ways around it:** how an agent could reach the same file or command another way, and what covers it. This list is the checklist for the parser and hook plans (AGENTS.md points here).
  - `cat .env` in Bash avoids a `Read` rule, and `Grep` or `Glob` over the folder reads it too. The engine does not link commands to files. A later plan can have the parser report file arguments as file parts; until then the sample rules must cover Bash separately.
  - Different spellings: `rm -fr ~`, `rm -r -f ~`, `rm -rf ~/`, `/bin/rm -rf ~`, `sudo rm`, `env rm`, `command rm`, `PATH=/tmp/evil git status`. The engine matches text as given. The parser plan must hand over **both forms as separate commands**: as written, and with wrappers and variable prefixes stripped and the program path reduced to its name. Strictest-wins then does the right thing: `sudo rm -rf ~` denies (the stripped form matches), while `sudo npm test` is none (the as-written form matches no allow), and `/tmp/evil/git status` is none, not allowed by `git *`. Flag order stays a rule-writing problem (write `rm *` ask). The tests include these spellings to show which ones the engine alone catches.
  - Broad allows cover more than they look: `git *` also allows `git -C other-folder push` and `git -c alias.x='!cmd' x`, which runs any command. Prefer narrow allows (`git status`, `git log*`).
  - Redirects: `echo x > ~/.zshrc` would match an `echo *` allow. The parser must report each redirect target as a separate `Write` file part. Today's `ToolCall` cannot hold that (a bash call is only `string[][]`); the parser plan will extend the type. Not done here.
  - `$HOME`, `$(...)`, backticks: the parser must expand what it can and mark what it cannot; a command it cannot read denies (invariant 2), before the engine runs.
  - Folder rules miss the folder itself: `~/.ssh/*` does not match a `Grep` or `Glob` whose path is `~/.ssh`. Write a second rule for the folder (`path: "~/.ssh"`).
  - Symlinks: `ln -s .env notes.txt`, then `Read notes.txt`. The engine cannot see this. The hook plan must resolve real paths before calling the engine.
  - Firmlinks: `/System/Volumes/Data/Users/...` names the same file as `/Users/...` (checked on this Mac, macOS 27.0.1: same inode for `/Users` and the home folder). The engine answers none for `/System/Volumes/Data/Users/dev/.ssh/config` against a `~/.ssh/*` deny. `fs.realpathSync.native` keeps the prefix, so the hook must also strip `/System/Volumes/Data` from a resolved path.
  - Case folding beyond `toLowerCase`: `~/.ſsh` (long s, U+017F) opens `~/.ssh` (checked on this Mac with scratch files: same inode, same contents; the Kelvin sign K, U+212A, folds to `k` too). The engine answers none for `~/.ſsh/config` against a `~/.ssh/*` deny. `fs.realpathSync.native` returns the on-disk spelling (`.ssh`), and the plain JS `fs.realpathSync` does not, so the hook must use the native one.
  - "No decision" prompts only if Claude Code would prompt. In a bypass permission mode, or with its own allow rules, the call may just run. Users who want a hard stop must write a deny rule.
  - Editing the rules file itself: still an open decision in AGENTS.md; not solved here.
- **Trade-offs:**
  - Chosen: `*` as the only wildcard, one meaning. Rejected: full glob syntax (`?`, `[...]`, `{a,b}`, `**` versus `*`) through picomatch, because it is another dependency with its own dotfile rules, and more syntax is more ways to write a rule that does not do what it says.
  - Chosen: commands as joined text. Rejected: matching word by word with `*` meaning "any words", because it gives `*` two meanings. The cost: `["echo", "a b"]` and `["echo", "a", "b"]` look the same to a rule. For arguments that is acceptable; for the program name it is not, which is why a program name with a space in it denies.
  - Chosen: valibot. Rejected: zod, the most used schema library, because it costs about 8× more start-up time on every hook call (measured below).
  - Chosen: the `yaml` package. Rejected: writing our own YAML reader, because YAML has many edge cases and a home-made parser is a bigger risk than a well-known one.

## Cost

**Hook time.** Nothing calls the engine yet. I measured cold imports on this Mac (Node 24.17.0, 10 fresh `node` processes each, average):

| What | Time | Added over empty Node |
|---|---|---|
| empty `node` | 47.5 ms | — |
| `yaml` | 56.0 ms | ~8.5 ms |
| `zod` | 63.4 ms | ~16 ms |
| `zod/mini` | 62.5 ms | ~15 ms |
| `valibot` | 49.4 ms | ~2 ms |

So `yaml` plus `valibot` adds about 10–11 ms per call before any rule is checked. Step 9 measures `loadRules` + `decide` on a 50-rule file and reports it; bundling (an open decision in AGENTS.md) may lower the import cost later.

**New dependencies** (both runtime dependencies of `packages/engine`, both with no dependencies of their own; both need your approval):

| Package | Version | Licence | Why | Supply-chain notes |
|---|---|---|---|---|
| `yaml` | 2.9.1 | ISC | Parses the rules file and gives a line number for every error and every rule, so a deny can say "line 7". YAML 1.2 by default, duplicate keys rejected, alias count limited. | One maintainer. No npm provenance record. 1.2 MB installed. |
| `valibot` | 1.6.0 | MIT | Checks the rules and the engine's input against a schema (AGENTS.md: validate every outside input). Smallest start-up cost measured. | One maintainer. Has npm provenance. 1.8 MB installed. |

No other new package. Tests use Vitest from plan 01.

## Steps

- [x] 1. Add `yaml` and `valibot` to `packages/engine`. (check: `pnpm install` passes with `strictDepBuilds` and `trustPolicy`; no install script asked to run)
- [x] 2. `src/match.ts`: the `*` matcher and fixed-character count. (check: tests for start, end, middle, `**`, empty text, newlines, a 10 000-character text with many `*` finishing fast)
- [x] 3. `src/paths.ts`: path normalizing. (check: `./.env`, `a/../.env`, `//x//.env`, `~/x`, `../../../..`, trailing `/`, `.ENV`, NFC versus NFD, `~bob`, empty → all as the table above; the pattern `*/.env` stays `*/.env` and matches `/users/dev/projects/app/.env`)
- [x] 4. `src/schema.ts` + `src/load.ts`: `loadRules` with line numbers. (check: tests for each bad-YAML kind, unknown key, duplicate id, `command` on Read, `path` on Bash, relative rule path, `*/../x`, pattern of only `*`, empty file, `rules: []`)
- [x] 5. `src/decide.ts`: parts, winner, combine, reasons. (check: the 8 table rows and the two-locked cases as tests, word for word)
- [x] 6. Ladder tests: exact > pattern > whole tool; pattern versus pattern by fixed characters; ties deny > ask > allow; same answer reports the first rule; locked beats a more specific unlocked; two locked rules: strictest wins even against an exact locked allow; lock only applies to its own command; a `~` rule and the same file written out in full count the same (changed after review). (check: each test fails if its rule of the ladder is swapped)
- [x] 7. Rule-type pairs: for Bash commands, file paths and whole tools, one dangerous case and one harmless look-alike each (`rm -rf ~` / `echo "rm -rf ~"`; `.env` / `.env.example`; `WebFetch` / a tool named `WebFetcher`). Plus the spellings from "Ways around it", recorded as caught or not caught. (check: tests pass)
- [x] 8. Fail-closed and secret tests: invalid rules, invalid input, empty call, thrown error, and a fake marked secret absent from every reason. (check: tests pass)
- [x] 9. Time: a Vitest bench, or a script in the scratchpad, for `loadRules` + `decide` on 50 rules and a 5-command call. (check: number reported in Result, not guessed)
- [x] 10. `src/index.ts` exports `loadRules`, `decide` and the types, and keeps `version()`, which the cli uses today (`packages/cli/src/index.ts`). (check: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` all pass)
- [x] 11. After review: count fixed characters on the normalized pattern; case-only tool name mistakes are load errors; firmlink and long-s items added to Ways around it. (check: new tests fail with the old count or without the case check)

## Files

- Create: `packages/engine/src/{match,paths,schema,load,decide}.ts` and a `.test.ts` next to each.
- Change: `packages/engine/src/index.ts`, `packages/engine/src/index.test.ts`, `packages/engine/package.json` (two dependencies), `pnpm-lock.yaml`, `prompts/README.md` (one line). The cli is not changed.
- Already changed, as you asked: `AGENTS.md` (the two owner decisions moved into invariants 3 and 7, removed from Open decisions).

## Acceptance criteria

- WHEN the rules file has any invalid rule, YAML error or unknown key, CHECKPOST SHALL deny every call with a reason naming the line and, if known, the rule id.
- WHEN no rule matches a part, CHECKPOST SHALL answer none for it, with a reason saying Claude Code's own prompt decides.
- WHEN several locked rules match one part, CHECKPOST SHALL pick the strictest (deny > ask > allow), then the first in the file, whatever their rung.
- WHEN several rules match one part and none is locked, CHECKPOST SHALL pick by: exact > pattern > whole tool, then more fixed characters, then deny > ask > allow, then file order.
- WHEN two rules name the same file or command, one with `~` and one written out in full, CHECKPOST SHALL count their fixed characters the same, after `~` is expanded, so an unlocked deny is not beaten by an equal allow.
- WHEN a rule's tool differs from a known Claude Code tool only in letter case, CHECKPOST SHALL report a load error that names the right spelling.
- WHEN a Bash call has several commands, CHECKPOST SHALL answer the strictest of deny > ask > none > allow.
- WHEN a Bash call has no commands or an empty command, CHECKPOST SHALL deny.
- WHEN a command's program is written in another case (`RM -rf ~`), CHECKPOST SHALL match it like the lower-case rule; WHEN the program name contains whitespace, CHECKPOST SHALL deny.
- WHEN a file path is written as `./.env`, `a/../.env`, `.ENV` or the full path, CHECKPOST SHALL treat it as the same file.
- WHEN the input is malformed or the engine throws, CHECKPOST SHALL deny with a reason.
- WHEN any reason or error is built, CHECKPOST SHALL NOT include the command text, the path or a YAML value.

## Verification

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm vitest run --project engine --reporter verbose   # every case listed by name
```

- **Principle check (look-alike):** `echo "rm -rf ~"` answers none while `rm -rf ~` answers deny, with the same rules.
- **Principle check (crash):** a test forces the matcher to throw; the answer is deny with the engine-failed reason.
- **Principle check (typo):** a rules file with `lokced: true` denies `git status` and names the line.
- **Secrets:** `git diff` and test output contain only the fake marked test secret, never a real one.

## Risks and open questions

- **Locked versus locked:** strictest wins, so a lock cannot carve out an exception (owner's choice).
- **Rule paths must be absolute, `~/` or start with `*`.** Revisit when the rules-file location is decided.
- **No wildcard tool names yet** (`mcp__github__*`). They need a place on the ladder first.
- **The ladder's trap (row 7)** is by design; it makes `locked` important. Worth a line in the user docs later.
- **The engine is only as good as the parser's split.** Wrappers, redirects, variables and file arguments are listed above as the parser plan's job.
- **Fixed characters are counted on the normalized form,** so a `~` rule against a `*`-first rule can depend on the home folder's length (`~/app/*` is 7 under `/u`, 33 under a long home; `*/app/.env` is 9). Lock a rule that must hold on every Mac.
- **Case-insensitive paths** are right for the default macOS disk, slightly broad for a case-sensitive one.
- **NotebookEdit's input field** is not documented; the hook plan must check it before mapping it to a file part.
- **`yaml` has no provenance record.** If that matters to you, the alternative is pinning the exact version and reviewing its diff on each update.
- **Shipping:** the engine now has runtime dependencies, which matters for the open "how the engine ships" decision (bundle or publish).

## Result

- `packages/engine` exports `loadRules(text)` and `decide(call, rules, { cwd, home })`, plus the types, and keeps `version()`. Nothing calls them yet.
- Files: `src/match.ts` (the `*` loop), `src/paths.ts` (normalizing), `src/schema.ts` (types and valibot schemas), `src/load.ts`, `src/decide.ts`, with tests next to each, and `src/decide.crash.test.ts` (a broken matcher, in its own file).
- Tests: 102 in the repo, 100 in the engine. The 8 example calls and the two-locked cases are tests, word for word. Two locked rules give the strictest answer. After the review: fixed characters are counted on the normalized form (tests: `~/.ssh/*` deny against `/Users/dev/*` allow, `~/x` against `/Users/dev/x`, `rm -rf ~` against `rm -rf /Users/dev`, all deny; homes `/u` and `/Users/averyveryverylongname` now differ, as documented), and case-only tool name mistakes are load errors. 106 engine tests.
- Mutation check: each precedence rule was undone on purpose, one at a time (locked uses the ladder, fixed characters counted after `~`, lock ignored, rungs swapped, fewer fixed characters wins, tie order flipped, tie keeps the last rule, allow beats none, ask beats deny, no case folding, no whitespace check). Every one made at least one test fail. After the review: counting as written again fails 5 tests; skipping the tool-name case check fails 1.
- Time on this Mac (Node 24.17.0, built `dist`, 50 rules, 5-command call): importing the engine 12.7 ms, the first `loadRules` + `decide` in a fresh process 7.8 ms (10-run averages); warm, 1.05 ms per call (2 000 calls). A whole cold run was 70.1 ms against 43.5 ms for an empty `node`, so about 27 ms added per hook call today.
- Dependencies added: `yaml` 2.9.1, `valibot` 1.6.0 (pinned exactly). `pnpm install` passed the supply-chain checks; no install script.

## What we learned

- Both libraries quote the input in their messages (valibot: `received "…"`; yaml: alias names and source text). Every problem message is our own text, mapped from the error code and the key path; a test puts a fake secret in each kind of error.
- valibot reports a missing key and an unknown key both as key issues; only `expected: 'never'` marks an unknown key. It also accepts a YAML list where a map is expected and then reports the missing keys.
- An alias with no anchor is not a parse error in `yaml`; it throws only when converting to plain data, so that step needs its own catch.
- Lower-casing a pattern's "first word" breaks patterns like `git*-D*`, whose first word runs into the arguments. Folding case by position in the call's text works for both exact rules and patterns.
- Counting "as written" to keep every Mac the same let a short `~` rule lose to the same file written out in full. Specificity has to be measured on the text that is actually matched.
- Most of the ~27 ms is starting up: import plus a cold first call. Bundling, or caching the parsed rules, are options for the first hook plan.
