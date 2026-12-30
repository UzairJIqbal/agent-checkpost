# 03 · Bash parser

Status: done

<!-- review → approved → done, or dropped. Only the owner approves. -->

**Request:** Read AGENTS.md first, then "Ways around it" in prompts/02-decision-engine.md. Plan feature 03: the Bash parser.

Goal: turn one Bash command line into what the engine needs: every simple command inside it, plus every file it reads or writes. Use web-tree-sitter with tree-sitter-bash.

Owner decision (add it to AGENTS.md):
- A command with a value we cannot know before it runs ($FOLDER, $(...), a glob like .e*) answers ask, unless a rule denies it. An allow rule cannot cover it. $HOME, $PWD and ~ are known.
- A line the parser cannot parse still denies (invariant 2).

Requirements:
- Split &&, ||, ;, |, &, new lines, subshells, $( ), backticks, <( ), loops and functions. Parse bash -c and sh -c strings again, and eval when its text is known.
- Send wrapped commands both ways: as written, and with sudo, env, command, xargs, VAR=x and the program's folder removed.
- Files: redirects (> .env, < .env) and file arguments (cat .env, cp .env x) go through the file rules as Read or Write. Extend the engine's input so one call can hold commands and files.
- Follow cd inside the line: cd .. && cat .env must check the right folder. An unknown cd target makes later relative paths unknown.
- git commit -m "$(cat <<'EOF' ... EOF)" is very common in Claude Code and its text is fully known, so it must not become an ask.
- The engine stays pure. If the parser needs a file (WASM), the caller loads it and passes it in. Replay must be able to use the same parser.
- Tests: each case above with a harmless look-alike, such as echo "rm -rf ~" and a commit message that mentions .env.

Out of scope: hook, symlinks, log, dashboard, ready-made rules.

In the plan, show me: a table of 12 example lines with the commands and files found and the final answer; two ways to decide which words are files, with your pick; what we still cannot see (python -c, scripts, make); measured startup time; and every new dependency with its reason.

Write the plan in prompts/03-bash-parser.md, then stop and wait for my approval. Explain each new term in one simple sentence. Consult the advisor on ways to get around the parser.

**Approved 2026-12-29,** including the four choices, both dependencies and the `allowBuilds` line, with these additions from the owner:

1. **A file written from Bash also respects Edit rules.** An ask or deny on Edit for that path counts too, not only Write. Otherwise "deny Edit on X" is bypassed by `echo > X`. It needs a test.
2. **The differential test runs real shells, so it must be safe.** Harmless lines only (echo markers); `HOME` and the current folder are an empty temporary folder; a minimal environment and a short timeout. A line containing `rm`, `sudo`, `curl` or a real path is never executed, only parsed.
3. **One commit after each step whose checks pass,** so each part can be reviewed. Push at the end.

If the grammar surprises us in a way this plan does not cover, that syntax denies and is noted here. Stop and ask only if common everyday commands would be denied.

## Goal

When this is done, `packages/engine` can take a Bash line such as `cd .. && cat .env` and find every command in it and every file those commands name, so the existing rules can judge them. A value it cannot know becomes ask. A line it cannot parse becomes deny. Nothing calls it yet: the hook and replay plans will use this same code.

## Terms

- **Parser:** code that turns text into a structure, so we know which part is a command and which part is just quoted text.
- **Syntax tree:** that structure: a line contains commands, and a command contains words.
- **Grammar:** the description of a language that a parser follows; ours is `tree-sitter-bash`.
- **WASM (WebAssembly):** a compiled program in a portable file that Node can run without installing anything on the system.
- **Simple command:** one program with its words, such as `git status`.
- **Wrapper:** a program whose job is to start another program, such as `sudo` or `xargs`.
- **Form:** one way to write the same command; `sudo /bin/rm x` also has the forms `/bin/rm x` and `rm x`.
- **Unknown piece:** a part of a word whose value exists only when the line runs, such as `$FOLDER`.
- **Subshell:** a copy of the shell, written `( … )`; a `cd` inside it does not affect what comes after.
- **Command substitution:** `$( … )` or backticks, which run a command and paste its output into the line.
- **Process substitution:** `<( … )`, which runs a command and offers its output as if it were a file.
- **Heredoc:** a block of text inside a command, from `<<EOF` to a line that says `EOF`; with quotes (`<<'EOF'`) the shell changes nothing in it.
- **Guess:** a word we treat as a file only because we do not know the program.
- **Subpath export:** a second entry point of a package, so code that does not need the parser never loads it.
- **Differential test:** running the same input through two programs and comparing; here, our parser against the real shells.
- **V8:** the engine inside Node that runs JavaScript and WASM.

## Out of scope

- The hook, the log, the dashboard, ready-made rules, and any change to the YAML format.
- Symlinks and other names that need the disk. The hook plan keeps those lines of the plan 02 checklist (see "Ways around it").
- Working out values we could know with more effort: `X=.env; cat $X` and `{a,b}` answer ask in this version.
- Finding out which shell Claude Code uses. The caller passes it in; the hook plan decides how to learn it.

## Decisions

From the owner (added to AGENTS.md, invariant 7): unknown values answer ask unless a rule denies; an unparseable line denies.

**Four choices need your eye.** The first two change how answers are combined; the last falls short of one requirement in one shell.

1. **An argument file that no rule mentions does not count.** `npm test` has a word `test`, which could be a file. If "no rule" counted there, almost every allowed command would turn into a prompt.
   - A file found in an **argument** can only make the answer stricter: a matching ask or deny counts; allow or no match is ignored.
   - A file found in a **redirect** counts in full, because it is certainly a file: `npm test > out.log` is allowed only if a rule allows writing `out.log`.
   - *Trade-off, and the real risk:* with `cp *` allowed and no rule for `~/.zshrc`, `cp x ~/.zshrc` is allowed, while `echo x > ~/.zshrc` is not. The allow on `cp *` covers whatever `cp` is given, so files that matter need their own rule. This narrows invariant 7's "one allowed command never hides an unknown one": it still holds for commands and redirects, not for argument files.
2. **How ask works with an unknown value.** An unknown piece matches only a `*` in a rule. Allow rules are then dropped, even locked ones, and the normal ladder picks from what is left: deny gives deny, anything else gives ask. So `cd $X && cat .env` is still denied by `*/.env`, because the known end of the path is kept.
   - **Unknown beats ignored:** a file with an unknown piece asks even when it is an argument or a guess. So `cd - && cat notes.txt` asks.
   - *Trade-off:* `for f in *.ts; do wc -l "$f"; done` and `echo $?` will ask, even with `wc *` and `echo *` allowed. That follows from your decision, and I expect it to be the most noticed cost.
3. **The grammar is a development dependency, and we ship only its one file.** See "New dependencies".
4. **Your commit message case never asks in zsh, but can ask in bash.** macOS's `/bin/bash` 3.2 misreads this form when the message has an unmatched `)` or quote. I ran both cases: a crafted `)` ended the text early and ran the rest as a command, and a plain "don't" made bash stop with a syntax error. Balanced text such as `fix(engine):` is fine. So with `shell: 'bash'` such a message asks. zsh, the macOS default, reads both correctly.
   - *Trade-off:* a caller that does not know the shell must pass `bash`, and then "don't" in a commit message asks. The hook plan has to find out the shell.

Defaults I picked. Tell me if one is wrong:

- **The parser lives in `packages/engine`, behind a second entry point** (`@agent-checkpost/engine/bash`). Because the hook and replay must share it. A `Read` or `Edit` call never loads it.
- **Node types are on an allowlist.** Every kind of syntax the code does not explicitly handle denies. Because a new or forgotten kind must fail closed, not be skipped.
- **Every statement produces something to judge.** `X=1`, `export X=1` and `unset X` are sent as commands too. A statement with only assignments is matched as text, so with no rule it gives no decision; the engine denies a command only when both its assignments and its words are empty. So `PATH=/tmp/evil; git status` is not hidden behind an allow on `git *`.
- **An assignment in front stays in the "as written" form.** `PATH=/tmp/evil git status` is sent as written and as `git status`; the first has no matching rule, so the answer is no decision. *Trade-off:* `CI=1 npm test` also prompts until a rule names it.
- **All forms of one command are judged, and the strictest answer wins.** A deny on `rm *` catches `sudo /bin/rm x`. An allow on `rm x` does not cover it, because the `sudo` form has no rule.
- **Wrappers have a small table** of their flags that take a value (`sudo -u bob rm x`). A wrapper flag that is not in the table makes the inner command unknown, so it asks. The full list, with the programs added before the merge, is in "Follow-up" under Result.
- **`xargs rm` and `find -exec rm {}` become `rm` + unknown,** because their files come from somewhere else. So they ask, unless a rule such as `rm *` denies.
- **Text piped or passed into a shell asks** when we cannot read it: `curl … | sh`, `sh < file`, `source <(…)`. If the text is in the line (`sh <<'EOF' … EOF`), it is parsed like `bash -c`.
- **A function's body is always checked,** even if the function is never called. Stricter and simpler than tracking calls.
- **Redirects:** `>`, `>>`, `>|`, `&>`, `&>>` and `>& file` are Write; `<` is Read. `>&` is not a file only when a digit or `-` follows (`2>&1`, `>&-`). `/dev/null` is ignored. The grammar cannot parse `<>`, so it denies.
- **`>!` (also `>>!`, `>&!`, `&>!`) is read both ways:** zsh writes the word after `!`, bash writes a file named `!`. Both files are sent.
- **Limits:** a line over 100,000 characters, or nesting deeper than 8 (`bash -c` inside `bash -c`), denies. Because the time per call must have a ceiling. Step 8 kept both numbers and added the smaller limits listed under "Found by measuring".
- **An empty line or only a comment denies,** as the engine already does for a call with no commands.

## Context

- Read: `AGENTS.md`, plan 02, all of `packages/engine/src`, `eslint.config.js`, `pnpm-workspace.yaml`, and the READMEs and type files of `web-tree-sitter` 0.27.3 and `tree-sitter-bash` 0.25.1.
- Docs, read 2026-12-29: https://code.claude.com/docs/en/hooks (a Bash call sends `tool_input.command` and `cwd`) and https://code.claude.com/docs/en/tools-reference (Claude Code starts a non-interactive shell after loading aliases, functions and options from `~/.zshrc` or `~/.bashrc`). They do not say outright which shell runs a command.
- `claude --version` could not be checked: the command is not on the path of the shell I used. This plan does not depend on it; the hook plan does.
- Tried in a scratch folder, never in the repo: about 50 tricky lines through the parser, real zsh and real `/bin/bash` 3.2, side by side. The findings are in "Ways around it".

## Design

- **Principle:** say "I don't know" out loud. Each word is either known text or marked unknown, and unknown can never become allow. The trade-off is more questions in exchange for no silent mistakes.

### Data: what the engine receives

```ts
type Word = (string | null)[];            // null = an unknown piece; ['/Users/dev/', null] is a known start
type Form = { assign: Word[]; words: Word[] };          // assign: VAR=x in front
type BashCall = {
  kind: 'bash';
  commands: { forms: Form[] }[];          // forms[0] is the command as written
  files: { access: 'Read' | 'Write'; path: Word; from: 'redirect' | 'argument' | 'guess' }[];
  problem?: 'syntax' | 'unsupported' | 'too-long' | 'too-deep';   // set = deny
};
```

- `file` and `other` calls do not change. `commands: string[][]` from plan 02 is replaced; only our tests use it today.
- **The parser never throws.** A line it cannot parse returns a call with `problem` set, and `decide` denies it. The caller cannot forget to check.
- **Paths arrive absolute.** The parser joins them to the followed folder and expands `~`, because only it knows that a quoted `"~/x"` is not the home folder. `decide` therefore stops expanding `~` in a call's words; it still expands `~` in rules.
- **Reasons never quote the line.** They say "command 2 of 3" or "a file it writes", plus the rule. A command and all its forms count as one.

### Flow

1. The caller reads the two WASM files **[reads disk]** and calls `await createBashParser({ runtime, grammar })` once.
2. `parser.parse(line, { cwd, home, shell })` builds the tree and refuses errors, unlisted syntax and control characters.
3. It walks the tree: commands, forms, files and the current folder. Known text for a shell goes back to step 2.
4. `decide(call, rules, { cwd, home })` judges each part; the strictest wins: deny > ask > no decision > allow.

Steps 2 to 4 use no disk, network or clock. `web-tree-sitter` does contain code that can load a file or a URL, but only when it is not given the bytes. With both files passed in, I watched it make 0 file and 0 network calls, and a test will keep checking that.

### Which words are files: two ways

| | A. A table of known programs | B. Every word is a candidate (my pick) |
|---|---|---|
| How | `cat`, `cp`, `rm`… are listed with their file words. A program not listed has no files. | Every word is checked against the path rules. A small table only makes it more exact. |
| `cat .env` | found | found |
| `xxd .env`, `mytool .env` | **missed** | found |
| Work | the table must grow forever | a missing entry is only less exact |
| Goes wrong by | letting a secret file through | blocking a word that only looks like a protected file |

**Pick: B**, because its mistakes are visible and safe. Choice 1 above makes it affordable: a word no rule mentions costs nothing.

- **The table** gives known programs the right access (`cp a b`: Read `a`, Write `b`) and marks words that are never files: `echo` and `printf` text, `git` subcommand names and `git commit -m` text, the pattern given to `grep`, the target of `cd`.
- **An unknown program** has each word checked as both Read and Write. These are guesses, and only rules with a `path:` apply to them. Otherwise one rule "ask for every Write" would make every command ask.
- **Hidden paths** are tried too: after `=`, `@` and `:`, and after a short flag (`--file=.env`, `-d @.env`, `-f.env`).
- **Its cost:** with a broad rule such as "ask before writing `~/app/*`", `mytool build` asks, because `build` could be a file in `~/app`.

### Following `cd`

The parser keeps the set of folders the line could be in, and checks a file in each of them.

- `cd x && …` is in `x`. After `cd x; …` it could be `x` or the old folder, because `cd` may fail. After `cd x || …` it is the old folder.
- A subshell or `$( )` gets a copy. The branches of an `if` are joined.
- `pushd` and zsh's `chdir` count as `cd`. So do `builtin cd` and `command cd`. `env -C dir` changes the folder for its own command only.
- `eval "cd .."` affects what follows; `bash -c "cd .."` does not, because that is a separate process.
- The folder becomes unknown after `cd $X`, `cd -`, `popd`, or a `cd` in a loop or function. Paths starting `~name`, `~+` or `~-` are unknown too.
- `$PWD` follows along. `$HOME`, `$PWD` and `~` become unknown if the line changes `HOME` or `PWD`.

### The commit message case

`"$(cat <<'EOF' … EOF)"` becomes known text only if all of this holds: the substitution holds just `cat` with one heredoc; the heredoc is quoted, or has no `$`, backtick or backslash; its end line is confirmed; and the line does not redefine `cat`. Anything else is unknown, so it asks. In bash, an unmatched `)` or quote in the text also asks (choice 4).

### Twelve examples

Current folder `/Users/dev/app`, home `/Users/dev`. Rules for this table:

| Rule | Answer |
|---|---|
| Bash `rm -rf ~`, locked | deny |
| Read, Write, Edit `*/.env`, locked | deny |
| Bash `cat *`, `cd *`, `echo *`, `git *`, `npm test` | allow |
| Write `~/app/*` | allow |

| # | Line | Commands found | Files found | Answer |
|---|---|---|---|---|
| 1 | `git status && rm -rf ~` | `git status`; `rm -rf /Users/dev` | Write `/Users/dev` | **deny**, rm rule |
| 2 | `echo "rm -rf ~"` | `echo` with one text | none | **allow** |
| 3 | `sudo /bin/rm -rf ~` | one command, three forms: as written, `/bin/rm …`, `rm …` | Write `/Users/dev` | **deny**, rm rule |
| 4 | `bash -c "cd .. && cat .env"` | `bash -c …`; `cd ..`; `cat .env` | Read `/Users/dev/.env` | **deny**, .env rule |
| 5 | `rm >log -rf ~` | `rm -rf /Users/dev` | Write `~/app/log`, Write `/Users/dev` | **deny**, rm rule |
| 6 | `cat .e*` | `cat` + unknown | Read `~/app/.e` + unknown | **ask** |
| 7 | `cd $X && cat .env` | `cd` + unknown; `cat .env` | Read unknown + `/.env` | **deny**, .env rule |
| 8 | `git commit -m "$(cat <<'EOF'`⏎`Stop reading .env`⏎`EOF`⏎`)"` | `git commit -m` with one text | none | **allow** |
| 9 | `npm test 2>/dev/null` | `npm test` | Read and Write `~/app/test` (guess, cannot loosen) | **allow** |
| 10 | `echo x > ~/.zshrc` | `echo x` | Write `/Users/dev/.zshrc` (redirect) | **no decision**: Claude Code decides |
| 11 | `xxd .env` | `xxd .env` | Read and Write `~/app/.env` (guess) | **deny**, .env rule |
| 12 | `echo "hi` | cannot parse: open quote | none | **deny** |

These answers are worked out by hand from the design. Step 7 turns each row into a test. The `.env` rule is locked on purpose: unlocked, `~/app/*` has more fixed characters than `*/.env` and would win for a Write.

### Invariants

- **1, 4:** no LLM, no network. **2:** `problem` denies; so does any crash. **5:** reasons never quote the line.
- **7: narrowed for argument files** (choice 1), and extended with your decision about unknown values.
- **3:** the ladder is unchanged; for an unknown value the allow rules leave before it runs.

### Failure modes

- WASM file missing or damaged: `createBashParser` fails, and the caller must deny. The hook plan tests that.
- A library crash while parsing: caught, returned as a `problem`, denied.
- The grammar accepts something the shell reads differently: the dangerous case, covered next.

## Ways around it

**The parser can be wrong without saying so.** I found these by comparing with real shells. All of them parse with no error:

| Trick | What the tree says | What we do |
|---|---|---|
| `rm >x -rf ~` | `-rf ~` belongs to the redirect | give the words back to `rm` |
| `echo x >! .env` | writes a file named `!` | zsh writes `.env`: send it as a Write too |
| `cd .. && echo x > .env` | the redirect wraps the whole line | attach it to the last command, after `cd` |
| `cat <<EOF \| rm x` | `rm x` sits inside the heredoc | walk into it |
| heredoc end written `EOF ` with a space | the heredoc has ended | find the end ourselves; if the two differ, deny |
| `cat .e\⏎nv` (line break inside a word) | two words, or odd text | join them first, as the shell does |
| nested backticks | plain words | unescape and parse again |
| `$(<.env)` and a bare `< .env` | no command at all | send a Read |
| `$'\x2eenv'` | odd text | decode it to `.env` |
| `=rm x`, `repeat 2 rm x`, `noglob rm x` (zsh) | a program named `=rm` or `repeat` | treat them as wrappers |
| a carriage return in a word | dropped | deny control characters other than tab and newline |

**More found while building,** none of them seen in the first round:

| Trick or surprise | What the tree says | What we do |
|---|---|---|
| `python3 - <<EOF`, `git commit -F - <<EOF` | the lone `-` is missing from the tree | put it back; any other missing character denies |
| `cmd <<EOF 2>&1 \| tail` | a syntax error, though it is common | move the redirect before the heredoc (same meaning) and parse again |
| `[ a > .env ]` | a comparison | the shell writes `.env`: read it as a plain command |
| backticks in a heredoc | plain text | find them ourselves and parse them |
| backticks inside `${X%…}`, or `${X:-…}` in a string | plain text | deny |
| `{ echo x } rm y; }`, `time { rm x; }` | `}` or `{` is an argument | deny |
| `$"hi"`, `` {1..`rm x`} `` | two separate words | pieces that touch are one word |
| `{fd}> f` | a word, then a redirect | deny |
| a heredoc with an indented line that is only the end word | the heredoc has ended there | deny (the text must use another end word) |
| `for PATH in /tmp/evil` | only a loop | also sent as `PATH=/tmp/evil` |

**Found by the differential test in step 7,** after our own tests all passed:

| Trick or surprise | What went wrong | What we do |
|---|---|---|
| `time ! rm x`, `time A=1 rm x` | read as a program named `!` or `A=1` | skip them; the rest is the command |
| zsh `env =rm x` | `=rm` was read as a variable | a variable needs a name before the `=` |
| `cd x && a 2>&1 \| b` (everyday) | the grammar puts the `cd` inside the pipe | run the left part first, then the pipe |
| `cd x && a &`, `cd x && a > f 2>&1 &` | in zsh the `cd` runs in this shell, in bash it does not | both folders count |
| `a <<EOF \|\| cd x && b` | the end folder was taken as certain | both outcomes count |
| `a <<EOF \| cd x && b` | bash runs the piped `cd` in a copy of the shell, zsh does not | ask |
| `echo a >&2-` | read as closing descriptor 2; zsh writes a file named `2-` | also a file |
| `cp a -f`, `touch a -f` | read as a flag; on macOS flags end at the first file | also checked as a file |
| `trap '-a; rm x' EXIT` | read as a flag | parsed as commands |
| `[[a > f ]]`, `[ a` over several lines, `<<'EOF'}`, `{a>b}`, `time else`, `>&-2`, `cp a -2>f`, `>&"a'b'"`, `>! f cmd` | the grammar and the shells disagree | deny, all rare |

**Found by measuring the longest lines in step 8.** A check that takes too long is a failed hook, so each of these needed a fix or a limit. Times are for a line of about 99,000 characters:

| Shape | Time before | What we do |
|---|---|---|
| `cd a; cd a; …` | 98 s, because the folder name kept growing | a folder over 1,024 characters (the macOS limit) is unknown |
| a line full of syntax errors | 55 s, in the grammar's own repair work | stop after a fixed amount of repair and deny; a count, not a clock, so the answer never changes |
| a very long folder, then thousands of files | 44 s, in `decide` | deny when all paths together pass 2,000,000 characters |
| `=~a=~a…` in one word | 15 s | skip what is already unknown |
| a heredoc full of `$a` | 11 s | look pieces up by position |
| `xargs xargs xargs …`, `find -exec find -exec …` | not measured: each level copies the rest of the line | deny more than 15 wrappers, or more than 8 levels |
| very deep nesting | not slow, but the limit was the point where JavaScript ran out of stack: 429 levels of `$( )` in a new process, 955 in a warm one | count tree levels and deny above 400 |

**The plan 02 checklist:**

- **Covered here:** wrappers and the program's folder, redirects, file arguments, `$HOME`, `$( )`, backticks, quoted `~`. Also `find -exec`, `env -S`, `trap` and alias text, which are parsed again.
- **Still up to the person writing rules:** flag order (`rm -r -f` against `rm -rf`), broad allows such as `git *` (which covers `git push -f`), and folders: a rule on `~/.ssh/*` does not cover `rm -rf ~/.ssh` itself.
- **Left for the hook plan:** symlinks, other names for the same disk (`/System/Volumes/Data`), unusual letters the disk treats as equal, and `cd link && cat ../.env`, where the shell and the disk disagree about `..`.

**What we still cannot see:**

- **Code in another language:** `python -c "open('.env')"`, `node -e`, `awk 'system(…)'`. We see the program and its text, not what the text does.
- **Files that contain commands:** `./deploy.sh`, `make`, `npm test`, git hooks. We see the name, not the content.
- **Tools that read whole folders:** `grep -r KEY .`, `cp -r . /tmp/x`, `tar`, `git add -A`. No word says `.env`.
- **The person's own shell setup:** aliases, functions and options from `~/.zshrc`, and `CDPATH`, can change what a word means.
- **`ssh host "cmd"`:** the command runs on another machine, where our folders and file rules mean nothing. The text is not read. A rule on `ssh *` decides.
- **Code written to a file and then run:** `echo "rm x" > a.sh; sh a.sh`. We see a write and a script name, and do not connect them.
- **`csh -c`, `tcsh -c` and `osascript -e`:** macOS ships all three, and their text is not read, so `csh -c 'rm x'` passes under a broad allow. Found in the last check before the merge; not fixed yet.
- **Wrappers not in our table:** judged as written, with their words checked as files. Known ones: `pnpm rimraf x` (pnpm runs an unknown subcommand as a program), `npm explore`, `git bisect run` and `git submodule foreach`.
- **Other settings that run code:** `git config alias.x …` (it stays set for later calls), `GIT_CONFIG_*` variables, git keys such as `diff.external` and `sequence.editor`, and variables such as `VISUAL`, `MANPAGER`, `GIT_EXTERNAL_DIFF` and `PS1`.
- **Other places that do arithmetic:** in zsh `printf '%d' 'a[$(cmd)]'`, `return` and `exit`; in bash 3.2 `declare -a 'x=($(cmd))'`; in newer bash `mapfile -C cmd`, from its manual, not tried here.
- **A value from a file or an earlier call that later reaches arithmetic:** `read x < f; ((x))` runs code in `f`. Nothing in the line shows it.
- **A slow line:** an unquoted heredoc with one very long row full of variables, `cat <<END` and then `$x $x …`, takes 35.7 seconds at 99,000 characters. With rows of 90 characters it takes 0.9 seconds. It was so before this follow-up and is not fixed yet. The hook plan must make a timeout deny.
- **`grep '' .env`:** an empty pattern is skipped, so `.env` is taken for the pattern and not seen as a file.

Ask rules on `python -c*`, `node -e*` and `make*` are the honest answer today. Ready-made rules are a later plan.

## Trade-offs

- **More questions, fewer silent mistakes.** Loops, globs and `$( )` will ask.
- **Valid but rare syntax denies** where the grammar gives up: two heredocs on one line, some zsh-only forms. The reason will say to split the line up.
- **A real parser instead of a hand-written one:** less code of ours and a tested grammar, at the price of a dependency, startup time and the corrections above.

## Cost

Measured on this Mac: Node 24.17.0, a new process each time, medians.

| Process | Time |
|---|---|
| Empty Node | 44 ms |
| Engine today, 50 rules | 65 ms |
| Engine + parser, no tuning | 225 ms |
| Engine + parser, with two V8 settings | **83 ms** |

- **A Bash call costs about 18 ms more if the hook sets two V8 settings, and about 160 ms more if it does not.** Other calls cost nothing more. Parsing one more line in a running process takes about 0.013 ms, which is what replay will pay.
- **Where the 160 ms went:** V8 compiles the WASM a second time to make it faster, and Node waits for that before it exits. A process that parses one line never benefits. Turning it off needs both `--no-wasm-tier-up` and `--no-wasm-dynamic-tiering`; either one alone changed nothing.
- **The caller sets them, not the engine,** since they affect the whole process. The hook should; replay should not. *Risk:* V8 settings can change between Node versions, and the penalty is only time, so the hook plan should measure again.
- These numbers cover loading and parsing only. Step 8 measured the whole check (read the rules, load, parse, walk, decide). By then the Mac was on battery in Low Power Mode, where even an empty Node takes twice as long, so compare the rows with each other and not with the table above. Medians of 30 new processes, 50 rules:

| Process, in Low Power Mode | Time |
|---|---|
| Empty Node | 85 ms |
| A `Read` call | 140 ms |
| `cd packages/engine && pnpm test 2>&1 \| tail -20`, no tuning | 453 ms |
| The same, with two V8 settings | **175 ms** |
| A commit with a 200-line message, with two V8 settings | 169 ms |

### New dependencies

Both are free, MIT licensed, and need your approval. Tests use `@types/node`, which the repo already has, through a separate test config so the engine's own code still cannot see Node.

- **`web-tree-sitter` 0.27.3** (runtime dependency of the engine). It runs the grammar. No dependencies of its own, no install script, has a signed origin record on npm. 4.7 MB unpacked; we use its JavaScript and a 213 KB WASM file.
- **`tree-sitter-bash` 0.25.1** (development dependency). It is the Bash grammar. We need one 1.36 MB file from a 20 MB package that also has an install script, two helper packages (`node-addon-api`, `node-gyp-build`) and no signed origin record. So:
  - `pnpm-workspace.yaml` gets `allowBuilds: { tree-sitter-bash: false }`, which means "never run its install script". Without that line our own safety setting stops the install. Tested in a copy of the repo: install and build pass with it.
  - The build copies the WASM file and its license into `packages/engine/dist`. Users get that file and never the package. A test checks its SHA-256 (a fingerprint of the exact file).
  - *Other option:* commit the WASM file to the repo and skip the package. No install script at all, but updates become manual and nothing ties the file to npm. I prefer the package.

## Steps

- [x] 1. Add both dependencies, the `allowBuilds` line, the copy step and the `./bash` entry point. Check: clean install and `pnpm build` pass; the fingerprint test passes; the main entry point does not import the parser.
- [x] 2. Extend the call schema and `decide`: forms, files, unknown pieces, `problem`. Check: all plan 02 tests pass in the new shape; new tests for choices 1 and 2; `"~/x"` in quotes is not the home folder.
- [x] 3. Parser core: loading, refusing errors and unlisted syntax, words, quotes, unknown pieces. Check: each word type has a test; every unlisted type denies.
- [x] 4. Splitting: all separators, subshells, substitutions, loops, functions, and the redirect and heredoc corrections. Check: each row of the first "Ways around it" table is a test.
- [x] 5. Wrappers and text parsed again: `bash -c`, `eval`, `xargs`, `find -exec`, and the commit message case. Check: each has a dangerous case and a look-alike.
- [x] 6. Files and `cd`. Check: `cd .. && cat .env`, `cd x; cat .env`, `(cd x); cat .env`, `cd $X && cat .env`.
- [x] 7. The twelve examples, and the differential test: harmless lines that print a marker run in real zsh and bash in an empty temporary folder **[starts a process]**. Whenever the marker appears, the parser must have found that command, or the answer must be ask or deny. Check: passes in both shells.
- [x] 8. Measure time per call, the longest allowed line and the deepest nesting. Check: numbers in `Result`.
- [x] 9. Run all checks, fill in `Result`, propose AGENTS.md edits.

## Files

- Create in `packages/engine/src/bash/`: `index.ts` (entry point), `words.ts`, `walk.ts`, `wrappers.ts`, `files.ts`, `folders.ts`, and a test file for each; `packages/engine/scripts/copy-grammar.mjs`.
- *Changed while building:* tests that need the parser live in `packages/engine/test/`, with their own small `tsconfig.json` that knows Node. So `eslint.config.js` and the engine's own rules need no exception, and there is no `tsconfig.test.json`.
- Change: `packages/engine/src/schema.ts`, `decide.ts`, `index.ts` and their tests; `packages/engine/package.json`; `pnpm-workspace.yaml`; `pnpm-lock.yaml`; `packages/engine/tsconfig.json` plus a new `tsconfig.test.json`; `eslint.config.js` (only the parser's tests may read files and start shells).
- Already changed with this plan: `AGENTS.md` (your decision), `prompts/README.md`.

## Acceptance criteria

- WHEN the rules deny any form of any command in a line, CHECKPOST SHALL deny the whole line.
- WHEN a command or file has an unknown piece and no rule denies it, CHECKPOST SHALL ask, even if an allow rule matches.
- WHEN a line cannot be parsed, uses syntax not on the list, or passes a limit, CHECKPOST SHALL deny and say what to do next, without quoting the line.
- WHEN a redirect writes a file that no rule covers, CHECKPOST SHALL NOT answer allow.
- WHEN a protected file is an argument of a program we do not know, CHECKPOST SHALL apply the file rule.
- WHEN dangerous text is only quoted text (`echo "rm -rf ~"`, a commit message that mentions `.env`), CHECKPOST SHALL NOT deny or ask because of it. The one exception is choice 4: in bash, a commit message with an unmatched `)` or quote asks.
- WHEN the same line, rules and folders are given twice, CHECKPOST SHALL give the same answer.

## Verification

- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`.
- **Proof of the principle:** the differential test. The real shells say what runs; the parser must not have missed it.
- Remove one correction (for example the redirect one) and see its test fail.
- Lint still bans file, network and clock access in the engine's own code.

## Risks and open questions

- **More misreadings by the grammar surely exist.** The differential test finds only what we think to try. The allowlist limits the damage.
- **Which shell Claude Code runs** is not stated in the docs. Until the hook plan settles it, a caller that does not know passes `bash`, and zsh-only syntax is handled in both cases.
- **Too many questions?** Replay will show how often real sessions would ask. If it hurts, the first things to add are loop values and `X=…; $X` within one line.
- **How the engine ships** is still open in AGENTS.md. Whichever way we choose, the two WASM files must travel with it.

## Result

- `@agent-checkpost/engine/bash` exports `createBashParser({ runtime, grammar })`; its `parse(line, { cwd, home, shell })` returns the call that `decide` judges. Nothing calls it yet: the hook and replay plans will.
- **Files:** in `packages/engine/src/bash/`, `tree.ts` (parsing, the syntax allowlist), `words.ts` (quotes, unknown pieces), `walk.ts` (the walk through a line), `wrappers.ts`, `wrapper-table.ts` (the wrappers and their flags), `files.ts` (which words are files), `folders.ts` (`cd`) and `index.ts`. `walk.ts` is over 1,000 lines, because most corrections live there; splitting it is a possible later clean-up.
- **Tests:** 706 pass in the whole repo. The twelve examples are tests, word for word. An ask or deny on Edit also stops `echo > X`.
- **Differential test:** the normal test run uses a small set. The full set (about 2.5 minutes, `DIFFERENTIAL=all`) passed on the final code with two new random seeds, 18 and 19, in real zsh and bash. Seeds 15, 16 and 17 passed just before the nesting count was added.
- **Mutation check:** two redirect corrections were removed, one at a time. Not giving words back to `rm >x -rf ~` failed 5 tests; reading only `!` in `>! .env` failed 3. Both were also caught by the real shells, not only by our own examples.
- **Dependencies added:** `web-tree-sitter` 0.27.3 and, for development, `tree-sitter-bash` 0.25.1, as approved. Its install script never runs.
- **Time per call (step 8):** in Low Power Mode a Bash call takes 175 ms in all, 35 ms more than a `Read` call, with the two V8 settings; without them, 313 ms more. See "Cost". Not measured yet: the whole check on mains power.
- **Longest line:** 100,000 characters stays the limit. About 65 kinds of line at 99,000 characters all finish, parse and decide together, in about 2 seconds or less (one kind found later does not: see "A slow line" under the known limits). The slowest is `cd a; cd a; …` at 2.1 seconds. A file or commit message of that size written through a heredoc takes under 10 ms.
- **Deepest nesting:** a line may use 400 levels of its syntax tree, text inside text added up. That is about 130 levels of `$( )`, or 397 commands joined with `&&`. Commands inside text (`eval`, `bash -c`) stop at 8 levels and wrappers at 15. The answer is the same in a new process, a warm one, and one with half the stack.
- **Everyday lines:** 56 typical agent lines (commits, heredocs, `gh pr create`, loops, functions, `python3 -c`, `curl | jq`, dev servers) were parsed, not run, with one rule that allows Bash. None is denied. In zsh 16 ask and in bash 18: the two extra are commit and PR texts with an apostrophe (choice 4).

### Follow-up: programs that start another program

Added before the merge, at the owner's request. The flags are data in `wrapper-table.ts`; `wrappers.ts` reads them.

| Program | What is judged |
|---|---|
| `arch`, `stdbuf`, `setsid`, `xcrun`, `busybox`, `watch -x` | the words after its flags |
| `script file cmd`, `script -c "cmd"` | the command, and the file it writes |
| `npx`, `npm exec`, `pnpm exec`, `pnpm dlx` (also `npm x`, `pnpx`) | the program, without its scope and version: `rimraf@6` is `rimraf`; the text of `-c` |
| `su -c "cmd"` | the text, as `sh -c`; the home folder is unknown |
| `watch`, `git rebase --exec` | the text, read as a line |
| `parallel` | the text, with an unknown piece, because its input fills in words. So it asks or denies |
| `fish -c` | plain commands joined by `;`, `&&`, `\|\|` or `\|`; other fish syntax asks |

- **Asks when we are not sure:** a flag that is not in the table, a URL or folder as a package, flags that npm may take for itself (`npm exec tsc --noEmit`).
- **The folder is unknown** for `git rebase --exec`, `pnpm --filter`, `pnpm -r`, `npm -w` and `su -`. So a command there that names a file asks.
- **Unchanged:** `git rm x`, `npm rm x`, `docker rm x` and `pnpm rm x` are not the `rm` program.
- **Tests:** 882 pass in the whole repo. With the old code, 115 of the 303 tests in `wrappers.test.ts` failed. The new programs are only parsed, never run.
- **Full shell comparison:** passed with seeds 18 and 20. It does not cover the new programs: it checks that the rest of the parser did not change.
- **Longest line:** at about 100,000 characters the slowest new kind, `parallel :::`, takes 1.1 seconds (one run, warm process), under the 2.1 seconds above.

### Follow-up: an outside review of the pull request

Three gaps, fixed before the merge. The array index, `PS4`, `BASH_ENV`, `ENV` and the words after `--` were tried in this Mac's zsh and bash 3.2, with echo markers only. Pager, editor and git settings were only parsed, because the tests never start git. The review had shown the first gap in bash 5.2.

**1. Code in an array index.** The shell expands an index a second time, so `$( )` and backticks in it run even from single quotes. It now asks, and a deny on the inner command applies. Q stands for `'a[$(cmd)]'`.

| Line | zsh | bash 3.2 |
|---|---|---|
| `let Q=1`, `read Q`, `unset Q` (if `a` is an array), `declare Q=1`, `typeset Q=1`, `((Q))` | runs | runs |
| `printf -v Q`, `print -v Q`, `getopts x Q`, `export Q` | runs | does not run |
| `local Q=1` | does not run | runs |
| `test -v Q`, `[ -v Q ]`, `[[ -v Q ]]` | runs if `a` is an array | has no `-v`; the review saw `test -v Q` run in bash 5.2 |
| `[[ Q -eq 0 ]]`, `declare -i x=Q`, `x=Q; ((x))` | runs if `a` is an array | runs |
| `readonly Q`, `[ Q -eq 0 ]` | does not run | does not run |
| `mapfile Q`, `wait -p Q` | has no `mapfile`; `wait -p` not tried | has neither |

- **One answer for both shells:** a line asks if any shell runs it. So `readonly Q`, `mapfile Q` and `wait -p Q` ask too, although we did not see them run.
- **Through a variable** (`x=Q; ((x))`, also through a pipe, a loop, a heredoc or a function): we do not follow the value. If a line does arithmetic and has quoted code anywhere, it asks. The cost: `((i++)); echo 'run $(x)'` asks too, and a deny on `x` denies it. After 32 such texts, or in a row over 2,000 characters, we stop reading and only ask, even if a deny would match inside.

**2. Variables and git settings that run code.** Setting `PS4`, `PROMPT_COMMAND`, `BASH_ENV`, `ENV`, `PAGER`, `EDITOR`, `GIT_PAGER`, `GIT_EDITOR`, `GIT_SSH_COMMAND` or `LESSOPEN` asks, and so does `git -c` with `alias.*`, `core.pager`, `core.editor` or `core.sshCommand`. The value is read as a command, so a deny applies.

- **Harmless values ask too** (`PAGER=cat`, `ENV=production`, `git -c core.pager=cat`): the engine cannot know what a program does.
- **A value that is not valid shell denies** (`PAGER="it's"`), the same as `bash -c "it's"`.

**3. After `--` every word is a file,** even `-f`, for programs in the table and unknown ones. Found on the way: in `chmod -w a` the mode was taken for a flag, so `a` was missed.

- **Tests:** 1,107 pass in the whole repo. On the old code, 33 of the new tests in `files.test.ts` and 113 of the first 160 in `hidden.test.ts` failed.
- **Full shell comparison:** passed with seeds 18 and 31. It now also runs those that were tried, and fails if a real shell runs a marker the parser missed.
- **Longest line:** at about 99,000 characters the slowest new kind takes 2.1 seconds (about 45 kinds, one run, warm process). Two kinds were far slower at first. One, `ENV='$(x) $(x) …'`, first took 22 seconds: we read such text as a heredoc, and the grammar is slow on a heredoc with a very long row. Quoted code with a row over 2,000 characters is now not read: it denies, or only asks when it is prose on a line that does arithmetic. The other, a pager set inside a pager, doubled at each level: 17 seconds at five levels. Now all text read for one line, counting every text inside it, may be 400,000 characters; more denies.

## What we learned

- **Our own examples were not enough.** Every hand-written test passed before the differential test ran, and it still found the ten rows in the second-to-last table. Comparing with the real shell is the only check that does not share our own mistakes.
- **A tree without errors is not a correct tree.** The grammar misplaces words, redirects and heredoc text without saying so. The allowlist of syntax types is what keeps a new surprise from slipping through.
- **Single quotes do not always mean "only text".** They stop the first reading. An array index, a prompt or a pager setting is read again later.
- **zsh and bash disagree more than expected,** even on everyday lines (`cd x && a &`). When they do, both readings are judged.
- **Slow is a kind of failure.** A line within the length limit could take 98 seconds. Test the longest line of every shape, not only one long line.
- **A test that runs real shells needs its own guard.** Random lines are not harmless just because their parts are: a deleted letter turned `exec` into `ex`, an editor. No harm was done. The test's `PATH` now holds only harmless programs, each shell runs in a nested temporary folder, and the whole process group is stopped at the timeout, because `coproc` had left 504 shells running. Before the nested folder, 31 files of 0 to 3 bytes were written beside the test folders in the system's temporary folder. All of it was cleaned up. The guard must also fail loudly: at first it skipped harmless lines without saying so.
- **A limit must be a count we chose.** The nesting limit was first a stack overflow that we caught. It failed closed, but the hook and replay could have answered the same line differently. A review found it after every test had passed.
- **Two V8 settings matter more than our own code.** Without them a Bash call takes 278 ms longer in Low Power Mode.
- **What people will notice when writing rules:** an allow on `./deploy.sh` or `node_modules/.bin/tsc` alone gives no decision, because the form without the folder (`deploy.sh`, `tsc`) needs an allow too. The same holds for wrappers: an allow on `npx *` alone does not allow `npx tsc`, because `tsc` needs an allow too.
