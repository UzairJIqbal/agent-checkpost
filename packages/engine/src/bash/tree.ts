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

/** Parse a line, or throw Unreadable. The caller must `delete()` the tree. */
export function readTree(parser: Parser, line: string, known = KNOWN_TYPES): Tree {
  if (line.length > MAX_LENGTH) throw new Unreadable('too-long');
  if (CONTROL.test(line)) throw new Unreadable('unsupported');
  const tree = parseClean(parser, line, known);
  const joined = line.includes('\\\n') ? joinLines(line, tree.rootNode) : line;
  if (joined === line) return tree;
  tree.delete();
  return parseClean(parser, joined, known);
}

function parseClean(parser: Parser, line: string, known: ReadonlySet<string>): Tree {
  const tree = parser.parse(line);
  if (tree === null) throw new Unreadable('syntax');
  try {
    if (tree.rootNode.hasError) throw new Unreadable('syntax');
    check(tree, line, known);
    return tree;
  } catch (error) {
    tree.delete();
    throw error;
  }
}

/** Every node must be of a known kind, and no visible character may be missing from the tree. */
function check(tree: Tree, line: string, known: ReadonlySet<string>): void {
  const cursor = tree.walk();
  try {
    let end = 0; // where the last token stopped
    for (;;) {
      if (cursor.nodeIsNamed && !known.has(cursor.nodeType)) throw new Unreadable('unsupported');
      if (cursor.nodeType !== 'heredoc_body' && cursor.gotoFirstChild()) continue;
      // A heredoc body is read as text, so it is skipped here; `heredoc()` in walk.ts checks it.
      if (/[^ \t\n]/.test(line.slice(end, cursor.startIndex).replaceAll('\\\n', ''))) throw new Unreadable('unsupported');
      end = Math.max(end, cursor.endIndex);
      while (!cursor.gotoNextSibling()) if (!cursor.gotoParent()) return;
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
