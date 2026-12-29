# Agent Checkpost

A local checkpoint for AI coding agents: every tool call is checked against your rules before it runs.

> [!WARNING]
> Early development. Nothing here is usable yet. The `0.0.1` package on npm is an empty placeholder.

## The problem

Coding agents such as Claude Code run shell commands and read files on your machine. Most calls are harmless. A few are not: deleting the wrong folder, reading `.env`, or piping a script from the internet into a shell. Those few are easy to miss when you approve prompts all day.

## What it will do

- **Check** each tool call against a YAML rules file and answer allow, ask or deny, with a reason.
- **Hide secrets** from the model by using them only at the moment a command runs.
- **Replay** a new rule on past sessions, so you see what it would have blocked before you turn it on.
- **Scan** plugins, skills and MCP servers before you install them, without running them.
- **Show** every decision in a local dashboard.

## How it works

```mermaid
flowchart LR
    A[Claude Code<br/>wants to run a tool] --> B[Checkpost hook]
    B --> C{Your rules}
    C -->|allow| D[Runs]
    C -->|ask| E[You decide]
    C -->|deny| F[Blocked, with a reason]
    B --> G[(Local log)]
    G --> H[Dashboard and replay]
```

## Principles

- **No AI in the decision.** The same call with the same rules always gets the same answer.
- **Fail closed.** If the check breaks, the call is denied.
- **Local only.** No account, no telemetry, no network calls.

## Status

| Part | State |
|---|---|
| Rules engine | Planned |
| Claude Code hook and log | Planned |
| Secrets (macOS Keychain) | Planned |
| Replay | Planned |
| Plugin, skill and MCP scan | Planned |
| Dashboard | Planned |

The first version targets Claude Code on macOS. Design decisions live in [AGENTS.md](AGENTS.md), and the plan for each feature is in [prompts](prompts).
