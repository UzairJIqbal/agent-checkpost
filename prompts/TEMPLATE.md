# NN · Feature name

Status: review

<!-- review → approved → done, or dropped. Only the owner approves. -->

**Request:** the owner's prompt, word for word.

## Goal

One paragraph: what a developer using Agent Checkpost can do when this is done.

## Out of scope

What this plan leaves out on purpose.

## Decisions

Each answered question and each default picked, with its reason.

- Decision: … because …

## Context

Files read, docs pages read (URLs), skills loaded, earlier plans this builds on.

## Design

- **Principle:** the idea this plan applies, in one simple sentence.
- **Data:** changes to the YAML rules, the log line, SQLite or Keychain items.
- **Flow:** the path step by step. Mark each [reads disk], [writes disk] and [starts a process].
- **Invariants:** which rules in AGENTS.md this touches, and why they still hold.
- **Failure modes:** for each step, what happens if it fails, and proof that it ends in deny.
- **Ways around it:** how an agent could write the same dangerous action differently, and what we do about each.
- **Trade-offs:** the option chosen, the strongest one rejected, and why.

## Cost

Time added to each tool call (measured, or how it will be measured) and any new dependency.

## Steps

Small steps, each with its own check.

- [ ] 1. … (check: …)
- [ ] 2. … (check: …)

## Files

- Create: …
- Change: …

## Acceptance criteria

- WHEN … CHECKPOST SHALL …

## Verification

Commands to run and what to look for in the log or dashboard. Include one check that proves the principle: a crash, a disguised command, or a harmless look-alike.

## Risks and open questions

Anything untested or still undecided.

## Result

Filled in at close-out: what shipped, and how it differed from the plan and why.

## What we learned

Two or three simple sentences the owner could say in an interview.
