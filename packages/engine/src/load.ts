// loadRules: rules file text in, checked rules or a list of problems out.
// Never throws. Problems name a line and a rule id, but never quote a value
// from the file: any value could be a secret pasted by mistake (invariant 5).
import * as v from 'valibot';
import { isMap, isScalar, isSeq, LineCounter, parseDocument, visit, type Document } from 'yaml';
import { fixedChars, hasStar } from './match.js';
import { checkRulePath } from './paths.js';
import {
  BASH,
  caseMistake,
  fileSchema,
  ID_FORMAT,
  isFileTool,
  keyMessages,
  ruleSchema,
  type LoadedRules,
  type Problem,
  type Rule,
} from './schema.js';

type Key = string | number;

const yamlMessages: Record<string, string> = {
  DUPLICATE_KEY: 'a key appears twice in the same map',
  MULTIPLE_DOCS: "the file has more than one YAML document (a second '---')",
  TAG_RESOLVE_FAILED: "the YAML uses a '!tag' we do not accept",
};

export function loadRules(text: string): LoadedRules {
  try {
    return load(text);
  } catch {
    return fail([{ line: null, rule: null, message: 'the rules file could not be read' }]);
  }
}

function fail(problems: Problem[]): LoadedRules {
  const sorted = [...problems].sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  return { ok: false, problems: sorted };
}

function load(text: string): LoadedRules {
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines, prettyErrors: false, uniqueKeys: true });
  const lineAt = (offset: number): number => lines.linePos(offset).line;

  // 1. YAML errors and warnings, by code. The library's own message can quote the file.
  const yamlProblems = [...doc.errors, ...doc.warnings].map((error) => ({
    line: lineAt(error.pos[0]),
    rule: null,
    message: yamlMessages[error.code] ?? `the YAML cannot be read (${error.code})`,
  }));
  if (yamlProblems.length > 0) return fail(yamlProblems);
  if (doc.contents === null) return fail([{ line: null, rule: null, message: 'the rules file is empty' }]);

  // 2. Plain data. An alias (`*name`) without a matching anchor throws here.
  let data: unknown;
  try {
    data = doc.toJS({ maxAliasCount: 100 });
  } catch {
    return fail([{ line: brokenAliasLine(doc, lineAt), rule: null, message: 'an alias (*name) has no matching anchor, or there are too many aliases' }]);
  }

  // 3. The file's shape, then each rule's shape.
  const where = (path: Key[]): number | null => lineOf(doc, path, lineAt);
  const top = v.safeParse(fileSchema, data, { abortEarly: false });
  if (!top.success) return fail(top.issues.map((issue) => schemaProblem(issue, [], where, null)));

  const problems: Problem[] = [];
  const rules: Rule[] = [];
  const firstLineOfId = new Map<string, number | null>();

  top.output.rules.forEach((raw, index) => {
    const base: Key[] = ['rules', index];
    const id = safeId(raw);
    const parsed = v.safeParse(ruleSchema, raw, { abortEarly: false });
    if (!parsed.success) {
      for (const issue of parsed.issues) problems.push(schemaProblem(issue, base, where, id));
      return;
    }
    const rule = parsed.output;
    const tools = typeof rule.tool === 'string' ? [rule.tool] : rule.tool;
    const problem = (key: string, message: string): void => {
      problems.push({ line: where([...base, key]), rule: rule.id, message });
    };

    const earlier = firstLineOfId.get(rule.id);
    if (earlier !== undefined) problem('id', `id is already used by the rule on line ${String(earlier ?? '?')}`);
    else firstLineOfId.set(rule.id, where([...base, 'id']));

    for (const tool of tools) {
      const known = caseMistake(tool);
      // Only our own constant is named, never the value as written.
      if (known !== null) problem('tool', `tool names are case-sensitive: write '${known}'`);
    }

    let target: Rule['target'] = { kind: 'tool' };
    if (rule.command !== undefined && rule.path !== undefined) {
      problem('path', 'a rule has command or path, not both');
    } else if (rule.command !== undefined) {
      if (!tools.every((tool) => tool === BASH)) problem('command', 'command works only with tool Bash');
      else if (fixedChars(rule.command) === 0) problem('command', "command needs at least one character that is not '*'; for the whole tool, leave command out");
      else target = { kind: 'command', text: rule.command };
    } else if (rule.path !== undefined) {
      const pathProblem = checkRulePath(rule.path);
      if (!tools.every(isFileTool)) problem('path', 'path works only with Read, Write, Edit, NotebookEdit, Glob and Grep');
      else if (pathProblem !== null) problem('path', pathProblem);
      else target = { kind: 'path', text: rule.path };
    }

    const written = target.kind === 'tool' ? '' : target.text;
    rules.push({
      id: rule.id,
      tools,
      target,
      rung: target.kind === 'tool' ? 'tool' : hasStar(written) ? 'pattern' : 'exact',
      decision: rule.decision,
      locked: rule.locked ?? false,
      reason: rule.reason.trim(),
      line: where(base),
    });
  });

  return problems.length > 0 ? fail(problems) : { ok: true, rules };
}

/** A rule id we may repeat in a message: only if it has the id format. */
function safeId(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null || !('id' in raw)) return null;
  const id = raw.id;
  return typeof id === 'string' && ID_FORMAT.test(id) ? id : null;
}

/** A key name we may repeat: short and plain, so it is not a pasted value. */
function safeKey(key: unknown): string | null {
  return typeof key === 'string' && /^[A-Za-z_]{1,20}$/.test(key) ? key : null;
}

function schemaProblem(
  issue: v.BaseIssue<unknown>,
  base: Key[],
  where: (path: Key[]) => number | null,
  rule: string | null,
): Problem {
  const steps = issue.path ?? [];
  const keys: Key[] = steps.map((step) => step.key as Key);
  const path = [...base, ...keys];
  const last = steps.at(-1);

  if (last?.origin === 'key' && issue.expected === 'never') {
    const name = safeKey(last.key);
    return { line: where(path), rule, message: name === null ? 'unknown key' : `unknown key '${name}'` };
  }
  const name = keys[0];
  if (name === undefined) {
    const message = base.length === 0 ? 'the file must be a map with version and rules' : 'each rule must be a map';
    return { line: where(path), rule, message };
  }
  const message = typeof name === 'string' ? keyMessages[name] : undefined;
  return { line: where(path), rule, message: message ?? 'a value has the wrong type' };
}

/** The line of a key in the file, or of the nearest map or list above it. */
function lineOf(doc: Document, path: Key[], lineAt: (offset: number) => number): number | null {
  const start = (node: unknown): number | null =>
    typeof node === 'object' && node !== null && 'range' in node && Array.isArray(node.range)
      ? lineAt(node.range[0] as number)
      : null;
  let node: unknown = doc.contents;
  let line = start(node);
  for (const key of path) {
    if (isMap(node)) {
      const pair = node.items.find((item) => isScalar(item.key) && item.key.value === key);
      if (pair === undefined) break;
      line = start(pair.key) ?? line;
      node = pair.value;
    } else if (isSeq(node) && typeof key === 'number') {
      node = node.items[key];
      line = start(node) ?? line;
    } else {
      break;
    }
  }
  return line;
}

function brokenAliasLine(doc: Document, lineAt: (offset: number) => number): number | null {
  let line: number | null = null;
  visit(doc, {
    Alias(_, alias) {
      if (line === null && alias.resolve(doc) === undefined && alias.range) line = lineAt(alias.range[0]);
    },
  });
  return line;
}
