# Plans

One line per plan. The agent adds a line when it writes a plan and updates the status at close-out.

<!-- - [01 · Feature name](01-feature-name.md): one-line summary · review -->

- [01 · Project setup](01-project-setup.md): pnpm monorepo with engine, cli and dashboard; strict TypeScript, lint and one Vitest test each · done
- [02 · Decision engine](02-decision-engine.md): pure function, rules YAML plus tool call in, allow/ask/deny/none plus rule and reason out · done
- [03 · Bash parser](03-bash-parser.md): one Bash line in, every command and file inside it out; unknown values ask, unparseable lines deny · approved
