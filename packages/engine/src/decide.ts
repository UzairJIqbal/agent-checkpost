// decide: tool call plus rules in, decision plus reason out. Pure: the same
// call, rules and folders always give the same answer (invariant 1).
//
// Each part of the call (one Bash command, the file, or the tool) is decided on
// its own; then the strictest answer wins for the whole call (invariant 7).
// Reasons never quote the command or the path, which could hold a secret
// (invariant 5): they name the part, the rule id and the rule's own reason.
import * as v from 'valibot';
import { fixedChars, matches } from './match.js';
import { normalizeCallPath, normalizeFolder, normalizeRulePath } from './paths.js';
import {
  BASH,
  callSchema,
  whereSchema,
  type Answer,
  type LoadedRules,
  type Outcome,
  type Rule,
  type ToolCall,
  type Where,
} from './schema.js';

export type Part = { decision: Outcome; rule: string | null };
export type Decision = { decision: Outcome; rule: string | null; reason: string; parts: Part[] };

/** One part, decided, with the words for its reason. */
type Decided = Part & { reason: string };

/**
 * A rule that matches, with its fixed characters counted on the normalized
 * pattern (after `~` is expanded), so two spellings of one file count the same.
 */
type Candidate = { rule: Rule; fixed: number };

const FAILED = 'The rules engine failed, so this call is blocked.';

export function decide(call: ToolCall, rules: LoadedRules, where: Where): Decision {
  try {
    return decideUnsafe(call, rules, where);
  } catch {
    return { decision: 'deny', rule: null, reason: FAILED, parts: [] };
  }
}

function blocked(reason: string): Decision {
  return { decision: 'deny', rule: null, reason, parts: [] };
}

function decideUnsafe(rawCall: unknown, rules: LoadedRules, rawWhere: unknown): Decision {
  if (!rules.ok) {
    const first = rules.problems[0];
    if (first === undefined) return blocked('The rules file is invalid, so every call is blocked.');
    const at = [first.line === null ? null : `line ${String(first.line)}`, first.rule === null ? null : `rule '${first.rule}'`]
      .filter((item) => item !== null)
      .join(', ');
    const more = rules.problems.length > 1 ? ` (and ${String(rules.problems.length - 1)} more)` : '';
    return blocked(
      `The rules file has a problem${at === '' ? '' : ` at ${at}`}: ${first.message}${more}. Every call is blocked until it is fixed.`,
    );
  }

  const whereCheck = v.safeParse(whereSchema, rawWhere);
  if (!whereCheck.success) {
    return blocked('The current folder or the home folder is missing or not an absolute path, so this call is blocked.');
  }
  const callCheck = v.safeParse(callSchema, rawCall);
  if (!callCheck.success) {
    return blocked('The tool call has missing or wrong fields, so it is blocked.');
  }

  const call = callCheck.output;
  const cwd = normalizeFolder(whereCheck.output.cwd);
  const home = normalizeFolder(whereCheck.output.home);

  if (call.kind === 'bash') {
    if (call.commands.length === 0) return blocked('The Bash call has no commands, so it is blocked.');
    const count = call.commands.length;
    const decided = call.commands.map((words, index) => {
      const label = count === 1 ? 'the command' : `command ${String(index + 1)} of ${String(count)}`;
      return decideCommand(words, rules.rules, home, label);
    });
    return combine(decided, count);
  }

  if (call.kind === 'file') {
    const label = `this ${call.tool} call`;
    const path = normalizeCallPath(call.path, cwd, home);
    if (!path.ok) return combine([{ decision: 'deny', rule: null, reason: `${capital(label)} ${path.why}, so it is blocked.` }], 1);
    const found = pick(rules.rules.flatMap((rule) => fileCandidate(rule, call.tool, path.path, home)));
    return combine([explain(found, label)], 1);
  }

  const label = `this ${call.tool} call`;
  const found = pick(rules.rules.filter((rule) => rule.target.kind === 'tool' && rule.tools.includes(call.tool)).map((rule) => ({ rule, fixed: 0 })));
  return combine([explain(found, label)], 1);
}

// ---- One Bash command ----------------------------------------------------

/** A word that is exactly `~`, or starts with `~/`, becomes the home folder. */
function expandWord(word: string, home: string): string {
  if (word === '~') return home;
  if (word.startsWith('~/')) return home + word.slice(1);
  return word;
}

function decideCommand(words: string[], rules: Rule[], home: string, label: string): Decided {
  const program = words[0];
  if (program === undefined || program === '') {
    return { decision: 'deny', rule: null, reason: `${capital(label)} has no program name, so it is blocked.` };
  }
  if (/\s/.test(program)) {
    // `"git /x"` runs a file in a folder named `git ` but would join to `git /x`.
    return { decision: 'deny', rule: null, reason: `${capital(label)} has a program name with a space in it, so it is blocked.` };
  }
  const expanded = words.map((word) => expandWord(word, home).normalize('NFC'));
  const text = expanded.join(' ');
  const programLength = expanded[0]?.length ?? 0;

  const found = pick(
    rules.flatMap((rule): Candidate[] => {
      if (!rule.tools.includes(BASH)) return [];
      if (rule.target.kind === 'tool') return [{ rule, fixed: 0 }];
      if (rule.target.kind !== 'command') return [];
      const pattern = rule.target.text
        .split(' ')
        .map((word) => expandWord(word, home))
        .join(' ')
        .normalize('NFC');
      // The program name compares ignoring case: macOS runs `RM` as `rm`.
      return matches(pattern, text, programLength) ? [{ rule, fixed: fixedChars(pattern) }] : [];
    }),
  );
  return explain(found, label);
}

// ---- One file ------------------------------------------------------------

function fileCandidate(rule: Rule, tool: string, path: string, home: string): Candidate[] {
  if (!rule.tools.includes(tool)) return [];
  if (rule.target.kind === 'tool') return [{ rule, fixed: 0 }];
  if (rule.target.kind !== 'path') return [];
  const pattern = normalizeRulePath(rule.target.text, home);
  return matches(pattern, path) ? [{ rule, fixed: fixedChars(pattern) }] : [];
}

// ---- Picking the winner --------------------------------------------------

const STRICT: Record<Answer, number> = { allow: 0, ask: 1, deny: 2 };
const RUNG: Record<Rule['rung'], number> = { tool: 0, pattern: 1, exact: 2 };

/**
 * The rule that decides one part. `matching` is in file order.
 * Locked rules: the strictest wins, with no ladder, so a locked deny never loses.
 * Otherwise the ladder: rung, then fixed characters (normalized), then deny > ask > allow.
 * Equal in every way: the first in the file.
 */
function pick(matching: Candidate[]): Rule | null {
  const locked = matching.filter(({ rule }) => rule.locked).map(({ rule }) => rule);
  if (locked.length > 0) {
    return locked.reduce((best, rule) => (STRICT[rule.decision] > STRICT[best.decision] ? rule : best));
  }
  let best: Candidate | null = null;
  for (const candidate of matching) if (best === null || beats(candidate, best)) best = candidate;
  return best?.rule ?? null;
}

function beats(a: Candidate, b: Candidate): boolean {
  if (RUNG[a.rule.rung] !== RUNG[b.rule.rung]) return RUNG[a.rule.rung] > RUNG[b.rule.rung];
  if (a.fixed !== b.fixed) return a.fixed > b.fixed;
  return STRICT[a.rule.decision] > STRICT[b.rule.decision];
}

// ---- Reasons and the whole call ------------------------------------------

function explain(rule: Rule | null, label: string): Decided {
  if (rule === null) {
    return {
      decision: 'none',
      rule: null,
      reason: `No rule matches ${label}, so Claude Code's own permission prompt decides.`,
    };
  }
  const which = `${rule.locked ? 'locked rule' : 'rule'} '${rule.id}'`;
  const verb = { allow: 'is allowed by', ask: 'needs your approval, by', deny: 'is blocked by' }[rule.decision];
  return { decision: rule.decision, rule: rule.id, reason: `${capital(label)} ${verb} ${which}: ${rule.reason}` };
}

/** Strictest for the whole call: deny > ask > none > allow. */
const CALL_ORDER: Record<Outcome, number> = { allow: 0, none: 1, ask: 2, deny: 3 };

function combine(decided: Decided[], count: number): Decision {
  const parts = decided.map(({ decision, rule }) => ({ decision, rule }));
  let worst: Decided | null = null;
  for (const part of decided) if (worst === null || CALL_ORDER[part.decision] > CALL_ORDER[worst.decision]) worst = part;
  if (worst === null) return { decision: 'deny', rule: null, reason: FAILED, parts };

  if (worst.decision === 'allow' && count > 1) {
    const ids = [...new Set(decided.map((part) => part.rule))].map((id) => `'${String(id)}'`);
    const by = `${ids.length === 1 ? 'rule' : 'rules'} ${ids.join(', ')}`;
    return { decision: 'allow', rule: worst.rule, reason: `All ${String(count)} commands are allowed, by ${by}.`, parts };
  }
  return { decision: worst.decision, rule: worst.rule, reason: worst.reason, parts };
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
