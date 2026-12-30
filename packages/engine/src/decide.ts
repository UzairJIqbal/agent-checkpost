// decide: tool call plus rules in, decision plus reason out. Pure: the same
// call, rules and folders always give the same answer (invariant 1).
//
// Each part of the call (one Bash command, the file, or the tool) is decided on
// its own; then the strictest answer wins for the whole call (invariant 7).
// Reasons never quote the command or the path, which could hold a secret
// (invariant 5): they name the part, the rule id and the rule's own reason.
import * as v from 'valibot';
import { fixedChars, matches, UNKNOWN } from './match.js';
import { compareForm, normalizeAbsolute, normalizeCallPath, normalizeFolder, normalizeRulePath } from './paths.js';
import {
  BASH,
  callSchema,
  whereSchema,
  type Answer,
  type BashCall,
  type FileUse,
  type Form,
  type LoadedRules,
  type Outcome,
  type Rule,
  type ToolCall,
  type Where,
  type Word,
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

  if (call.kind === 'bash') return decideBash(call, rules.rules, home);

  if (call.kind === 'file') {
    const label = `this ${call.tool} call`;
    const path = normalizeCallPath(call.path, cwd, home);
    if (!path.ok) return combine([{ decision: 'deny', rule: null, reason: `${capital(label)} ${path.why}, so it is blocked.` }]);
    const found = pick(rules.rules.flatMap((rule) => fileCandidate(rule, call.tool, path.path, home)));
    return combine([explain(found, label)]);
  }

  const label = `this ${call.tool} call`;
  const found = pick(rules.rules.filter((rule) => rule.target.kind === 'tool' && rule.tools.includes(call.tool)).map((rule) => ({ rule, fixed: 0 })));
  return combine([explain(found, label)]);
}

// ---- A Bash line ----------------------------------------------------------

const PROBLEMS: Record<NonNullable<BashCall['problem']>, string> = {
  syntax: 'This Bash line cannot be parsed, so it is blocked. Check its quotes and brackets, or split it into simpler lines.',
  unsupported: 'This Bash line uses shell syntax we cannot check, so it is blocked. Write it in a simpler way, or split it into several lines.',
  'too-long': 'This Bash line is too long to check, so it is blocked. Split it into shorter ones.',
  'too-deep': 'This Bash line has too many commands inside commands to check, so it is blocked. Run the inner command directly.',
};

function decideBash(call: BashCall, rules: Rule[], home: string): Decision {
  if (call.problem !== undefined) return blocked(PROBLEMS[call.problem]);
  if (call.commands.length === 0 && call.files.length === 0) return blocked('The Bash call has no commands, so it is blocked.');

  const count = call.commands.length;
  const commands = call.commands.map(({ forms }, index) => {
    const label = count === 1 ? 'the command' : `command ${String(index + 1)} of ${String(count)}`;
    // Every form is judged, so a deny on `rm *` also catches `sudo /bin/rm x`.
    return strictest(forms.map((form) => decideForm(form, rules, home, label)));
  });
  return combine(commands, call.files.flatMap((file) => decideFileUse(file, rules, home)));
}

/** A word as one text, with the UNKNOWN character for each piece we cannot know. */
function wordText(word: Word): string {
  return word.map((piece) => piece ?? UNKNOWN).join('').normalize('NFC');
}

function decideForm({ assign, words }: Form, rules: Rule[], home: string, label: string): Decided {
  const program = words[0] === undefined ? '' : wordText(words[0]);
  if (program === '' && (words.length > 0 || assign.length === 0)) {
    return { decision: 'deny', rule: null, reason: `${capital(label)} has no program name, so it is blocked.` };
  }
  if (/\s/.test(program)) {
    // `"git /x"` runs a file in a folder named `git ` but would join to `git /x`.
    return { decision: 'deny', rule: null, reason: `${capital(label)} has a program name with a space in it, so it is blocked.` };
  }
  const text = [...assign, ...words].map(wordText).join(' ');
  // The program name compares ignoring case: macOS runs `RM` as `rm`. With an
  // assignment in front the program is not first, and the caller also sends the
  // form without the assignment.
  const programLength = assign.length === 0 ? program.length : 0;

  const matching = rules.flatMap((rule): Candidate[] => {
    if (!rule.tools.includes(BASH)) return [];
    if (rule.target.kind === 'tool') return [{ rule, fixed: 0 }];
    if (rule.target.kind !== 'command') return [];
    const pattern = rule.target.text
      .split(' ')
      .map((word) => expandWord(word, home))
      .join(' ')
      .normalize('NFC');
    return matches(pattern, text, programLength) ? [{ rule, fixed: fixedChars(pattern) }] : [];
  });
  return text.includes(UNKNOWN) ? decideUnknown(matching, label) : explain(pick(matching), label);
}

/** In a rule, a word that is exactly `~`, or starts with `~/`, means the home folder. */
function expandWord(word: string, home: string): string {
  if (word === '~') return home;
  if (word.startsWith('~/')) return home + word.slice(1);
  return word;
}

/**
 * A part with an unknown value. We cannot say what an allow rule would allow, so
 * allow rules leave, even locked ones, and the usual order picks from the rest.
 */
function decideUnknown(matching: Candidate[], label: string): Decided {
  const found = pick(matching.filter(({ rule }) => rule.decision !== 'allow'));
  if (found !== null) return explain(found, label);
  return {
    decision: 'ask',
    rule: null,
    reason: `${capital(label)} has a value we cannot know before it runs, so it needs your approval.`,
  };
}

/**
 * A file inside a Bash line. A redirect is certainly a file, so its answer counts
 * in full. An argument can only make the answer stricter: `test` in `npm test`
 * could be a file, and "no rule" must not turn every command into a question.
 */
function decideFileUse(file: FileUse, rules: Rule[], home: string): Decided[] {
  const label = `a file this line ${file.access === 'Read' ? 'reads' : 'writes'}`;
  const path = compareForm(normalizeAbsolute(wordText(file.path)));
  const judge = (tool: string): Decided => {
    const matching = rules
      // A guess may not be a file at all, so a rule for a whole tool says nothing about it.
      .filter((rule) => file.from !== 'guess' || rule.target.kind === 'path')
      .flatMap((rule) => fileCandidate(rule, tool, path, home));
    return path.includes(UNKNOWN) ? decideUnknown(matching, label) : explain(pick(matching), label);
  };
  const tightens = ({ decision }: Decided): boolean => decision === 'ask' || decision === 'deny';

  const own = judge(file.access);
  const counted = file.from === 'redirect' || tightens(own) ? [own] : [];
  if (file.access === 'Write') {
    // `echo > x` changes a file just as Edit does, so an Edit rule can block it
    // too. An allow on Edit is not an allow on Write.
    const edit = judge('Edit');
    if (tightens(edit)) counted.push(edit);
  }
  return counted.length === 0 ? [] : [strictest(counted)];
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

/** The strictest of several answers about one part. The first wins a tie. */
function strictest(decided: Decided[]): Decided {
  let worst: Decided | null = null;
  for (const part of decided) if (worst === null || CALL_ORDER[part.decision] > CALL_ORDER[worst.decision]) worst = part;
  return worst ?? { decision: 'deny', rule: null, reason: FAILED };
}

function combine(decided: Decided[], files: Decided[] = []): Decision {
  const all = [...decided, ...files];
  const parts = all.map(({ decision, rule }) => ({ decision, rule }));
  const worst = strictest(all);
  if (worst.decision === 'allow' && all.length > 1) {
    const ids = [...new Set(all.map((part) => part.rule))].map((id) => `'${String(id)}'`);
    const by = `${ids.length === 1 ? 'rule' : 'rules'} ${ids.join(', ')}`;
    const what = files.length === 0 ? `${String(all.length)} commands` : 'commands and files in this line';
    return { decision: 'allow', rule: worst.rule, reason: `All ${what} are allowed, by ${by}.`, parts };
  }
  return { decision: worst.decision, rule: worst.rule, reason: worst.reason, parts };
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
