# 01 · Project setup

Status: done

<!-- review → approved → done, or dropped. Only the owner approves. -->

**Request:** Read AGENTS.md first. Plan feature 01: project setup.

Goal: an empty but working pnpm monorepo with three packages: packages/engine, packages/cli and packages/dashboard (Vite + React). TypeScript strict, lint, and Vitest with one sample test in each package. The commands listed in AGENTS.md must work from the root.

Out of scope: rules, hook, secrets, scan, replay, real dashboard screens, publishing. Do not use Next.js. Keep skills-lock.json, .claude and prompts as they are.

Write the plan in prompts/01-project-setup.md from prompts/TEMPLATE.md, then stop and wait for my approval. Explain each new term in one simple sentence.

## Goal

A developer who clones the repo can run `pnpm install`, `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` from the root, and all five pass. There are three empty packages (`engine`, `cli`, `dashboard`), each with one sample test, ready for the feature plans that follow. Nothing in this plan checks a tool call yet.

## Terms

New words used in this plan, one sentence each.

- **Monorepo:** one git repository that holds several packages that are built and tested together.
- **Workspace:** pnpm's name for a monorepo; `pnpm-workspace.yaml` lists which folders are packages.
- **`workspace:*`:** a dependency version that means "use the package from this repo, not from npm".
- **Lockfile:** `pnpm-lock.yaml`, the exact version and checksum of every installed package, so every install gets the same bytes.
- **Peer dependency:** a package a library expects you to install yourself, at a version it supports.
- **Release age:** a pnpm setting that refuses package versions published less than a day ago, because most malicious releases are found and removed within hours.
- **Trust policy:** a pnpm setting that fails the install if a package used to be published with proof of origin and a newer version is not.
- **Install scripts:** code a package runs on your machine when it is installed; pnpm blocks them unless you approve each package.
- **Strict mode (TypeScript):** compiler settings that reject code where a value might be missing or of the wrong type.
- **Flat config:** ESLint's config format, one `eslint.config.js` file that exports a list of rule sets.
- **Project references:** a TypeScript feature that lets one package's type check use another package's types in the right order.
- **Export condition:** a named entry in a package's `exports` that tools can choose; we add one called `source` that points at the `.ts` files.
- **Vitest projects:** one `vitest run` at the root that runs each package's tests with that package's own settings.
- **jsdom:** a fake browser for tests; this plan avoids it.

## Out of scope

- Rules, the hook, secrets, scan, replay, real dashboard screens. No code that makes a decision.
- Publishing, release, GitHub Actions CI, npm names and versions beyond `0.0.0`.
- A CLI command (`init` and the rest come with the hook plan). The `cli` package has no `bin` yet.
- Formatting with Prettier, git hooks (husky, lint-staged), Next.js.
- Any change to `skills-lock.json`, `.claude/` or existing files in `prompts/`, other than adding this plan and its line in `prompts/README.md`.

## Decisions

Defaults I picked. Each is open to change at approval.

- **TypeScript `~6.0.3`, not 7.** npm's latest is 7.1.2 (the new Go compiler), but typescript-eslint 8.79 supports only `>=4.8.4 <6.1.0`. 6.0 keeps type-aware lint working. Trade-off: we skip TS 7's faster checks until typescript-eslint supports it; the move is one version bump later. The other way, TS 7 with a different linter such as oxlint, is one more new dependency and fewer type-aware rules.
- **Node `>=24.12` in `engines`, pinned pnpm `12.9.1` in `packageManager`.** These are the versions on the owner's Mac (Node 24.17.0, pnpm 12.9.1). Vitest 5 needs Node `^22.12 || ^24 || >=26`. Supporting only 24+ keeps one Node line to test.
- **Package names:** `@agent-checkpost/engine`, `agent-checkpost` (the cli, so `npx agent-checkpost` matches later), `@agent-checkpost/dashboard`. All three are `"private": true`, so `pnpm publish` refuses them. Publishing is its own plan and needs approval.
- **ES modules only** (`"type": "module"`). Node 24 and Vite both expect it; no CommonJS build.
- **Dev and test use the TypeScript source, not built output.** Each library package has an export condition named `source` pointing at `src/index.ts`. TypeScript (`customConditions`) and Vitest (`resolve.conditions`) look for it. Then `pnpm typecheck` and `pnpm test` work on a fresh clone without running `pnpm build` first. Trade-off: one extra line in three configs, in exchange for no "build before you test" ordering bugs.
- **Typecheck with `tsc -b`.** It reads project references (cli → engine) and checks the packages in order. The dashboard has its own `tsconfig` for browser code.
- **Build:** `engine` and `cli` with `tsc` to `dist/` (plain JavaScript and `.d.ts` files). `dashboard` with `vite build` to `dist/`. No bundler for the CLI yet; the hook plan decides that after measuring start-up time.
- **Lint:** ESLint 10 flat config with typescript-eslint's type-aware recommended rules, and the React hooks rules for the dashboard only.
- **The engine is pure, and lint checks it.** In `packages/engine`, ESLint bans imports of `node:*` modules (and their bare names such as `fs`) and the globals `fetch`, `process` and `Date`. This turns the "no file, network or clock access" rule from AGENTS.md into an error a reviewer cannot miss. Trade-off: a determined edit can still get around it (for example through `globalThis`). It is a guard rail, not a proof, and the engine's tests remain the real check.
- **Dashboard sample test runs in the node environment** using `react-dom/server`'s `renderToString`. No jsdom and no Testing Library yet. The dashboard plan adds them if real screens need them.
- **Vite dev and preview servers bind to `127.0.0.1`, with a fixed port and `strictPort: true`.** See Invariants.
- **pnpm safety settings** in `pnpm-workspace.yaml`:
  - Keep the default release age (one day).
  - Add `trustPolicy: no-downgrade`.
  - Keep `strictDepBuilds` on, so a package with install scripts we have not reviewed fails the install. I never use `dangerouslyAllowAllBuilds`. If a package asks to run install scripts, I stop and list it for you to approve or deny.
  - `skills: { dirs: [] }`. pnpm 12 links agent skills shipped inside dependencies into `.claude/skills` and writes a `.gitignore` there. You asked that `.claude` stay as it is, so this is turned off.
- **Version ranges, not exact latest numbers,** with the lockfile pinning exact versions. Because of the release-age setting, pnpm may choose a version a day or two older than the latest, which is what we want.
- **The sample tests are real but tiny.** Each package exports one function, for example `version()` returning `"0.0.0"`, and its test checks the return value. The engine sample also checks that it returns the same answer twice, as a first small example of "same input, same output". No decision logic.

## Context

- Read: `AGENTS.md`, `README.md`, `SECURITY.md`, `.gitignore`, `prompts/README.md`, `prompts/TEMPLATE.md`, `skills-lock.json`.
- Skills loaded: `pnpm` (workspaces, supply-chain security: release age, trust policy, install-script approval, agent-skill linking), `vitest` (projects, config inheritance in v5).
- Versions checked on this Mac: Node 24.17.0, pnpm 12.9.1, Claude Code 2.1.285, macOS 27.0.1 on arm64.
- npm registry versions read on 2026-12-29: typescript 7.1.2 (latest) and 6.0.3, typescript-eslint 8.79.0 (peer `typescript <6.1.0`), eslint 10.17.0, @eslint/js 10.0.1, vitest 5.1.2 (peer `vite ^6.4 || ^7 || ^8`), vite 8.4.6, @vitejs/plugin-react 6.4.0 (peer `vite ^8`), react and react-dom 19.3.1, @types/react 19.3.4, @types/react-dom 19.3.0, @types/node 26.6.12, eslint-plugin-react-hooks 7.1.1, globals 17.15.1.
- Earlier plans: none. This is the first.

## Design

- **Principle:** one way to run each check, from the root, the same on every machine. Every package uses the same commands, and the lockfile makes installs repeatable.
- **Data:** none. No YAML rules, log lines, SQLite or Keychain items.
- **Flow:**
  1. `pnpm install` [reads disk] [writes disk]. It reads `pnpm-workspace.yaml` and the lockfile and writes `node_modules`. It downloads from the npm registry (pnpm does this, not our code).
  2. `pnpm lint` [starts a process]. ESLint over all packages.
  3. `pnpm typecheck` [starts a process]. `tsc -b` for `engine` and `cli`, then `tsc` for the dashboard. It writes nothing except `.tsbuildinfo` cache files, which are already git-ignored.
  4. `pnpm test` [starts a process]. `vitest run` at the root runs the three package projects.
  5. `pnpm build` [writes disk]. `pnpm -r build` runs each package's build in dependency order and writes `packages/*/dist/`, which is git-ignored.
- **Invariants:**
  - **1 (no LLM)** and the engine ownership rule hold, and the engine lint ban starts enforcing them.
  - **4 (nothing leaves the machine)** is touched by the Vite dev server. Vite's default host `localhost` can resolve to `::1` (IPv6) on macOS, so the config sets `host: '127.0.0.1'` for both `server` and `preview`. `strictPort: true` means Vite fails instead of silently moving to another port. Our code makes no network calls. Package downloads are done by pnpm during install, not by Checkpost at run time.
  - **8 (never damage the user's setup):** nothing touches `~/.claude` or any user file.
  - All other invariants are unaffected. There is no decision path yet.
- **Failure modes:** there is no hook, so no tool call can be wrongly allowed. Failures here are developer-facing: a check exits non-zero and prints why. An install that needs an unreviewed install script fails (`strictDepBuilds`) instead of running it.
- **Ways around it:** not applicable; nothing is guarded yet. The one guard added, the engine import ban, can be bypassed as noted in Decisions.
- **Trade-offs:**
  - Chosen: plain `tsc` and `pnpm -r` scripts. Rejected: a task runner (Turborepo, Nx), because it is another dependency and three packages do not need caching.
  - Chosen: one root Vitest run with projects. Rejected: `pnpm -r test`, because that is three separate processes and three separate reports.

## Cost

- **Hook time:** none. There is no hook yet.
- **New dependencies:** all are dev-only except React. All need your approval (AGENTS.md: ask before adding any).

| Package | Where | Why |
|---|---|---|
| `typescript` ~6.0 | root | type check and build for engine and cli |
| `@types/node` | root | Node types for cli and config files |
| `eslint`, `@eslint/js` | root | lint |
| `typescript-eslint` | root | TypeScript rules for ESLint |
| `globals` | root | tells ESLint which globals exist in Node vs the browser |
| `vitest` | root | tests (brings `vite` with it) |
| `eslint-plugin-react-hooks` | root | catches wrong use of React hooks in the dashboard |
| `vite`, `@vitejs/plugin-react` | dashboard | dev server and build for the dashboard |
| `react`, `react-dom` | dashboard (runtime) | the dashboard UI |
| `@types/react`, `@types/react-dom` | dashboard | React types |

That is 13 direct packages. Not added: jsdom, Testing Library, Prettier, a task runner, any runtime dependency in `engine` or `cli`.

## Steps

- [x] 1. Root `package.json` (`private`, `type: module`, `packageManager`, `engines`, scripts `lint`, `typecheck`, `test`, `build`) and `pnpm-workspace.yaml` (`packages/*` and the safety settings above). (check: `pnpm install` succeeds; `git status` shows no change under `.claude/`)
- [x] 2. `tsconfig.base.json` with strict settings (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `module: NodeNext`, `customConditions: ["source"]`) and a root `tsconfig.json` with references. (check: `pnpm typecheck` runs, with nothing to check yet) — changed: no references, see Result
- [x] 3. `packages/engine` with `package.json`, `tsconfig.json`, `src/index.ts`, `src/index.test.ts`, `vitest.config.ts`. (check: `pnpm --filter @agent-checkpost/engine test` passes)
- [x] 4. `packages/cli` depending on `@agent-checkpost/engine` via `workspace:*`; its sample test imports from the engine to prove linking works. (check: cli test passes on a fresh install with no `dist/` present)
- [x] 5. `packages/dashboard` with Vite and React: `index.html`, `src/main.tsx`, `src/App.tsx` showing one line of placeholder text, `src/App.test.tsx` using `renderToString`, `vite.config.ts` bound to `127.0.0.1`. (check: dashboard test passes; `pnpm --filter @agent-checkpost/dashboard dev` prints a `127.0.0.1` URL) — test and build pass; the owner ran the dev-server check and confirmed it
- [x] 6. Root `vitest.config.ts` with `projects: ['packages/*']`. (check: `pnpm test` shows 3 projects and 4 passing tests; the engine has two)
- [x] 7. `eslint.config.js` with TS rules, React hooks rules for the dashboard, and the engine import and global bans. (check: `pnpm lint` passes; a temporary `import fs from 'node:fs'` in the engine fails lint, then is removed)
- [x] 8. Build scripts. (check: `pnpm build` writes `packages/engine/dist`, `packages/cli/dist`, `packages/dashboard/dist`; `git status` shows none of them)
- [x] 9. Update the Commands block in `AGENTS.md` (remove "Nothing is built yet") and add the dashboard dev command. This is proposed at close-out, and I ask before saving it.

## Files

- Create:
  - `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`
  - `tsconfig.base.json`, `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`
  - `packages/engine/{package.json,tsconfig.json,vitest.config.ts,src/index.ts,src/index.test.ts}`
  - `packages/cli/{package.json,tsconfig.json,vitest.config.ts,src/index.ts,src/index.test.ts}`
  - `packages/dashboard/{package.json,tsconfig.json,vite.config.ts,index.html,src/main.tsx,src/App.tsx,src/App.test.tsx}`
- Change: `prompts/README.md` (one line). `AGENTS.md` Commands block at close-out, after you approve.
- Untouched: `skills-lock.json`, `.claude/`, `README.md`, `SECURITY.md`, `LICENSE`, `.gitignore` (it already ignores `dist/`, `node_modules/`, `coverage/`, `*.tsbuildinfo`).

## Acceptance criteria

- WHEN the owner runs `pnpm install` on a fresh clone, CHECKPOST SHALL install without running any unapproved install script and without changing anything under `.claude/`.
- WHEN the owner runs `pnpm lint`, `pnpm typecheck`, `pnpm test` or `pnpm build` from the root, CHECKPOST SHALL exit 0.
- WHEN `pnpm test` runs, CHECKPOST SHALL run one passing test in each of `engine`, `cli` and `dashboard`.
- WHEN `pnpm typecheck` or `pnpm test` runs before any build, CHECKPOST SHALL still pass (no `dist/` needed).
- WHEN engine code imports a `node:` module or uses `fetch`, `process` or `Date`, `pnpm lint` SHALL fail with a message naming the rule.
- WHEN the dashboard dev server starts, it SHALL listen on `127.0.0.1` only.
- WHEN anyone runs `pnpm publish` in a package, pnpm SHALL refuse because the package is private.

## Verification

```bash
rm -rf node_modules packages/*/node_modules packages/*/dist
pnpm install
pnpm lint && pnpm typecheck && pnpm test && pnpm build
git status --short           # only the new files; nothing under .claude/ or dist/
git diff --quiet skills-lock.json .claude && echo untouched
```

- **Principle check (engine purity):** add `import { readFileSync } from 'node:fs'` to `packages/engine/src/index.ts`, run `pnpm lint`, and expect an error naming `no-restricted-imports`. Remove the line, then expect lint to pass.
- **Network check:** start the dashboard dev server, then run `lsof -iTCP -sTCP:LISTEN -P | grep node`. Expect `127.0.0.1:<port>` and no `*:` or `[::1]` entry.
- **Secrets:** no secret exists yet. `git diff` must contain no tokens or keys.

## Risks and open questions

- **TypeScript 6 vs 7** (see Decisions). This is the one choice I most want your eye on.
- **Release age with brand-new versions:** typescript-eslint 8.79.0 is about a day old. pnpm may resolve 8.78.x instead. That is expected, not a bug.
- **Install scripts:** I don't expect any of the listed packages to need one (Vite 8 uses Rolldown, which ships prebuilt binaries). If one does, install fails and I stop to ask.
- **npm scope `@agent-checkpost`:** I have not checked who owns it. It does not matter while packages are private, but the release plan must check it.
- **For the hook plan, not this one:** Claude Code here is 2.1.285. `"onFailure": "block"` needs 2.1.295 or later (AGENTS.md, Known gotchas). You will need to update Claude Code before the hook plan.

## Result

Shipped: a pnpm workspace with `engine`, `cli` (package name `agent-checkpost`) and `dashboard`. All three are private. Each has one sample test (4 tests in all), and `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` pass from the root on a clean install. An engine lint rule bans `node:` imports, bare built-in names, `fetch`, `process`, `Date` and timers. `.claude/` and `skills-lock.json` are unchanged.

How it differed from the plan, and why:

- **No `skills: { dirs: [] }`.** pnpm 12.9.1 rejects the key (`ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS`), because skill linking arrived in 12.11. 12.9 does not link skills, so `.claude` is safe. A comment in `pnpm-workspace.yaml` says to add the key when pnpm is upgraded.
- **Typecheck uses `tsc -p` per package, not `tsc -b`.** Build mode refuses `noEmit` when packages reference each other (`TS6310`), and emitting during typecheck would write `dist/`. Each package now has `tsconfig.json`, which checks without writing and includes the tests, and `tsconfig.build.json`, which writes `dist/` and leaves the tests out. The build config sets `customConditions: []`, so cli builds against the engine's built types and not its source. The root `tsconfig.json` checks the root config files.
- **Vitest needs `ssr.resolve.conditions`, not `resolve.conditions`.** Tests in the node environment use Vite's server-side resolver. Setting conditions replaces Vite's defaults, so the config lists them too (`module`, `node`, `development|production`, read from Vite 8.4.6's source).
- **The ESLint config uses `defineConfig` from `eslint/config`.** typescript-eslint marks its own `tseslint.config` as deprecated. The React hooks rules come in through the plugin's `configs.flat.recommended`.
- **Resolved versions:** typescript 6.0.3, typescript-eslint 8.77.0 (the one-day release age skipped 8.78 and 8.79), eslint 10.17.0, vitest 5.1.2, vite 8.4.6, @vitejs/plugin-react 6.4.0, react 19.3.1. `@types/node` is `^24` (24.19.5), to match the Node we run, not 26.
- **No package asked to run an install script.** Install passed with `strictDepBuilds` on.
- **Additions not in the plan:** two `tsconfig.build.json` files; the root `tsconfig.json` now checks the root config files; the engine ban also covers `setTimeout`, `setInterval` and `require`.
- **Not verified by me:** the dashboard dev server binding to `127.0.0.1`. The step that starts and stops the server was blocked by this session's permission mode. The config sets it. The owner ran the Network check on 2026-12-29 and confirmed it.

## What we learned

- The newest version is not always usable. TypeScript 7 is out, but the lint tool cannot read it yet, so we stayed on 6 and wrote down why.
- A safety setting can work against you in a good way. Refusing day-old packages made pnpm pick a slightly older typescript-eslint, and that is the point of the setting.
- A lint rule turns a written rule into a check. "The engine never touches files or the clock" is now an error in the editor, not only a line in AGENTS.md.
