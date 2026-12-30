// From one line of text to a syntax tree we are willing to trust. Everything the
// parser must refuse is refused here, before any command is read.
import type { Node, Parser, Tree } from 'web-tree-sitter';
import { Unreadable } from './words.js';

export const MAX_LENGTH = 100_000;

/**
 * Every kind of syntax the code knows how to read. A kind that is not here
 * denies, so new or forgotten syntax fails closed instead of being skipped.
 */
export const KNOWN_TYPES: ReadonlySet<string> = new Set([
  'program', 'comment',
  // Commands and how they are joined
  'command', 'command_name', 'list', 'pipeline', 'negated_command', 'subshell', 'compound_statement',
  'redirected_statement', 'function_definition', 'if_statement', 'elif_clause', 'else_clause', 'for_statement',
  'c_style_for_statement', 'while_statement', 'do_group', 'case_statement', 'case_item', 'test_command',
  'variable_assignment', 'variable_assignments', 'declaration_command', 'unset_command',
  // Redirects
  'file_redirect', 'file_descriptor', 'heredoc_redirect', 'heredoc_start', 'heredoc_body', 'heredoc_content',
  'heredoc_end', 'herestring_redirect',
  // Words
  'word', 'number', 'string', 'string_content', 'raw_string', 'ansi_c_string', 'translated_string', 'concatenation',
  'simple_expansion', 'expansion', 'command_substitution', 'process_substitution', 'arithmetic_expansion',
  'brace_expression', 'variable_name', 'special_variable_name', 'subscript', 'array',
  // Inside [[ ]], (( )) and case
  'binary_expression', 'unary_expression', 'postfix_expression', 'ternary_expression', 'parenthesized_expression',
  'test_operator', 'regex', 'extglob_pattern',
]);

/** Control characters other than tab and newline. The grammar drops some of them; the shell does not. */
// eslint-disable-next-line no-control-regex -- finding control characters is the point
const CONTROL = /[\0-\x08\x0b-\x1f\x7f]/;

/**
 * On a line full of errors the grammar's repair work grows with the square of the
 * length: 55 seconds at the longest line. The library reports about every 100 steps,
 * so we count the reports made during a repair. A count, unlike a clock, always gives the same answer.
 */
const MAX_REPAIR = 5;

export type Reading = {
  /** The caller must `delete()` it. */
  tree: Tree;
  /** The text the tree was built from. Positions in the tree count from here. */
  source: string;
  /** Places where the grammar dropped a lone `-` before a redirect: `python3 - <<EOF`. */
  dashes: Set<number>;
  /** How many levels the tree has. */
  height: number;
};

/** Parse a line, or throw Unreadable. */
export function readTree(parser: Parser, line: string, known = KNOWN_TYPES): Reading {
  if (line.length > MAX_LENGTH) throw new Unreadable('too-long');
  if (CONTROL.test(line)) throw new Unreadable('unsupported');
  const first = parseClean(parser, line, known);
  const joined = first.source.includes('\\\n') ? joinLines(first.source, first.tree.rootNode) : first.source;
  if (joined === first.source) return first;
  first.tree.delete();
  return parseClean(parser, joined, known);
}

function parseTree(parser: Parser, source: string): Tree | null {
  let repairs = 0;
  const tree = parser.parse(source, null, {
    progressCallback: ({ hasError }) => {
      if (hasError) repairs += 1;
      return repairs > MAX_REPAIR; // true stops the parse
    },
  });
  // Without a reset, the next parse would go on where this one stopped.
  if (tree === null) parser.reset();
  return tree;
}

function parseClean(parser: Parser, line: string, known: ReadonlySet<string>): Reading {
  let source = line;
  let tree = parseTree(parser, source);
  try {
    // At most a few heredocs per line can need the correction; each pass fixes one.
    for (let pass = 0; tree?.rootNode.hasError === true && pass < 4; pass += 1) {
      const moved = moveHeredoc(source, tree.rootNode);
      if (moved === null) break;
      tree.delete();
      source = moved.line;
      tree = parseTree(parser, source);
      // Proof that the moved text was a heredoc and not, say, part of a quoted text.
      if (tree?.rootNode.descendantForIndex(moved.at, moved.at)?.parent?.type !== 'heredoc_redirect') throw new Unreadable('syntax');
    }
    if (tree === null || tree.rootNode.hasError) throw new Unreadable('syntax');
    return { tree, source, dashes: check(tree, source, known), height: heightOf(tree) };
  } catch (error) {
    tree?.delete();
    throw error;
  }
}

/**
 * `cmd <<EOF 2>&1 | tail` is common, but the grammar cannot read a redirect
 * between `<<EOF` and `|`. `cmd 2>&1 <<EOF | tail` means the same and parses.
 */
function moveHeredoc(line: string, root: Node): { line: string; at: number } | null {
  for (const error of root.descendantsOfType('ERROR')) {
    const redirect = error.parent;
    const heredoc = redirect?.parent;
    if (error.text !== '|' || redirect?.type !== 'file_redirect' || heredoc?.type !== 'heredoc_redirect') continue;
    const start = heredoc.children.find((child) => child.type === 'heredoc_start');
    if (start === undefined) continue;
    const marker = line.slice(heredoc.startIndex, start.endIndex);
    const between = line.slice(start.endIndex, error.startIndex);
    const before = line.slice(0, heredoc.startIndex) + between + ' ';
    return { line: before + marker + ' ' + line.slice(error.startIndex), at: before.length };
  }
  return null;
}

/**
 * Every node must be of a known kind, and no visible character may be missing
 * from the tree, except a lone `-`, whose places are returned.
 */
function check(tree: Tree, line: string, known: ReadonlySet<string>): Set<number> {
  const dashes = new Set<number>();
  const cursor = tree.walk();
  try {
    let end = 0; // where the last token stopped
    const gap = (to: number): void => {
      const text = line.slice(end, to).replaceAll('\\\n', '  ');
      if (/^\s+-\s+$/.test(text)) dashes.add(end + text.indexOf('-'));
      else if (/[^ \t\n]/.test(text)) throw new Unreadable('unsupported');
    };
    for (;;) {
      if (cursor.nodeIsNamed && !known.has(cursor.nodeType)) throw new Unreadable('unsupported');
      // A heredoc body and a string are read from the source by walk.ts, which checks what is inside.
      if (cursor.nodeType !== 'heredoc_body' && cursor.gotoFirstChild()) continue;
      if (cursor.nodeType === 'heredoc_body') {
        // The tree starts a body at its first special piece, not at its first character.
        end = Math.max(end, cursor.endIndex);
      } else {
        gap(cursor.startIndex);
        end = Math.max(end, cursor.endIndex);
      }
      while (!cursor.gotoNextSibling()) {
        if (cursor.gotoParent()) continue;
        gap(line.length);
        return dashes;
      }
    }
  } finally {
    cursor.delete();
  }
}

/** Counted over the whole tree, also inside heredocs, which `check` skips. */
function heightOf(tree: Tree): number {
  const cursor = tree.walk();
  try {
    // The cursor's own `currentDepth` counts from the top each time, which is slow on a deep tree.
    let depth = 0;
    let height = 0;
    for (;;) {
      if (cursor.gotoFirstChild()) {
        depth += 1;
        height = Math.max(height, depth);
        continue;
      }
      while (!cursor.gotoNextSibling()) {
        if (!cursor.gotoParent()) return height;
        depth -= 1;
      }
    }
  } finally {
    cursor.delete();
  }
}

/** Text where the shell keeps a backslash before a line break. */
const KEEPS_BREAK = new Set(['raw_string', 'ansi_c_string', 'comment']);

/**
 * Join lines that end in a backslash, as the shell does before it reads words.
 * The grammar instead ends the word there: `cat .e\⏎nv` gave two words.
 */
function joinLines(line: string, root: Node): string {
  let out = '';
  let at = 0;
  for (let i = line.indexOf('\\'); i !== -1; i = line.indexOf('\\', i)) {
    // `\\` is one escaped backslash, so step over pairs.
    if (line.charAt(i + 1) === '\n' && !keepsBreak(root, i)) {
      out += line.slice(at, i);
      at = i + 2;
      i += 2;
    } else {
      i += insideRaw(root, i) ? 1 : 2;
    }
  }
  return out + line.slice(at);
}

function ancestors(root: Node, index: number): Node[] {
  const found: Node[] = [];
  for (let node = root.descendantForIndex(index, index); node !== null; node = node.parent) found.push(node);
  return found;
}

function insideRaw(root: Node, index: number): boolean {
  return ancestors(root, index).some((node) => node.type === 'raw_string' || node.type === 'comment' || isQuotedBody(node));
}

function keepsBreak(root: Node, index: number): boolean {
  return ancestors(root, index).some((node) => KEEPS_BREAK.has(node.type) || isQuotedBody(node));
}

/** The text of a heredoc whose end word is quoted (`<<'EOF'`): the shell changes nothing in it. */
function isQuotedBody(node: Node): boolean {
  if (node.type !== 'heredoc_body') return false;
  const start = node.parent?.children.find((child) => child.type === 'heredoc_start');
  return start !== undefined && /['"\\]/.test(start.text);
}
