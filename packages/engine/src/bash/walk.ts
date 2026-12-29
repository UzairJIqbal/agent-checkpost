// Walks the syntax tree and collects what the engine must judge: every simple
// command, and every file a redirect names. Where the grammar and the shell
// disagree about a line, the correction is here.
import type { Node, Parser } from 'web-tree-sitter';
import { UNKNOWN } from '../match.js';
import { readTree } from './tree.js';
import { decodeAnsi, Unreadable, WordBuilder } from './words.js';

export type Start = { cwd: string; home: string; shell: 'zsh' | 'bash' };

/** A command form while we work on it: plain text with UNKNOWN characters. */
export type TextForm = { assign: string[]; words: string[] };
export type TextFile = { access: 'Read' | 'Write'; path: string; from: 'redirect' | 'argument' | 'guess' };
export type Found = { commands: { forms: TextForm[] }[]; files: TextFile[] };

/** What follows a command: its redirects, or a `-` the grammar dropped. */
type Tail = Node | '-';

/** Collects one simple command while its pieces are read. */
type Draft = {
  assign: string[];
  words: string[];
  /** Words only bash sees: in `echo x >! f`, zsh takes `f` as the file. */
  bashOnly: Set<number>;
  /** What runs after this command: the grammar puts `| b` in `a <<EOF | b` inside the heredoc. */
  after: (() => void)[];
};

/** How deep commands inside text (`bash -c`, `eval`, backticks) may go. */
const MAX_DEPTH = 8;

/** Words with a meaning of their own at the start of a command. As a program name they are a misreading. */
const RESERVED = new Set([
  '{', '}', '!', 'if', 'then', 'elif', 'else', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'select',
  'function', 'foreach', 'end', 'always', '[[', ']]',
]);

/** Command text hiding in a leaf the grammar read as plain text. */
const HIDDEN = /`|\$[({[]|[<>=]\(/;

export class Walker {
  readonly found: Found = { commands: [], files: [] };
  private source = '';
  private dashes = new Set<number>();
  private depth = 0;

  constructor(
    private readonly parser: Parser,
    private readonly start: Start,
  ) {}

  /** Read a line, or text that a shell will run as a line. */
  line(text: string): void {
    if (this.depth >= MAX_DEPTH) throw new Unreadable('too-deep');
    const { source, dashes } = this;
    const reading = readTree(this.parser, text);
    this.depth += 1;
    this.source = reading.source;
    this.dashes = reading.dashes;
    try {
      this.statements(reading.tree.rootNode.children);
      // A `-` that no command claimed is something we do not understand.
      if (this.dashes.size > 0) throw new Unreadable('unsupported');
    } finally {
      reading.tree.delete();
      this.depth -= 1;
      this.source = source;
      this.dashes = dashes;
    }
  }

  // ---- Statements --------------------------------------------------------

  /** Statements in a row. `skip` names the keywords around them, such as `do` and `done`. */
  private statements(nodes: Node[], ...skip: string[]): void {
    for (const node of nodes) {
      if (node.type === ';' || node.type === '&' || node.type === '\n' || node.type === 'comment') continue;
      if (!node.isNamed && skip.includes(node.type)) continue;
      this.statement(node);
    }
  }

  private statement(node: Node, tail: Tail[] = []): void {
    const { children } = node;
    switch (node.type) {
      case 'command':
        this.command(node, tail);
        return;
      case 'declaration_command':
      case 'unset_command':
        this.declaration(node, tail);
        return;
      case 'variable_assignment':
      case 'variable_assignments': {
        const assigned = node.type === 'variable_assignment' ? [node] : children;
        const draft = newDraft();
        draft.assign = assigned.map((child) => this.assignment(child));
        this.finish(draft, tail);
        return;
      }
      case 'redirected_statement':
        this.redirected(node, tail);
        return;
      case 'list':
      case 'pipeline':
        this.joined(children, tail);
        return;
      case 'negated_command':
        this.joined(children.slice(1), tail);
        return;
      case 'test_command':
        this.test(node, tail);
        return;
      case 'compound_statement':
        this.around(tail, () => {
          if (children[0]?.type === '((') this.arithmetic(children);
          else this.statements(children, '{', '}');
        });
        return;
      case 'subshell':
        this.around(tail, () => {
          this.statements(children, '(', ')');
        });
        return;
      case 'function_definition':
        this.around(tail, () => {
          const body = node.childForFieldName('body');
          const redirect = node.childrenForFieldName('redirect');
          if (body === null) throw new Unreadable('unsupported');
          this.statement(body, redirect);
        });
        return;
      case 'if_statement':
      case 'elif_clause':
      case 'else_clause':
        this.around(tail, () => {
          for (const child of children) {
            if (child.type === 'elif_clause' || child.type === 'else_clause') this.statement(child);
            else this.statements([child], 'if', 'then', 'elif', 'else', 'fi');
          }
        });
        return;
      case 'while_statement':
        this.around(tail, () => {
          this.statements(children, 'while', 'until');
        });
        return;
      case 'do_group':
        this.statements(children, 'do', 'done');
        return;
      case 'for_statement':
        this.around(tail, () => {
          this.forLoop(node);
        });
        return;
      case 'c_style_for_statement':
        this.around(tail, () => {
          const body = node.childForFieldName('body');
          if (body === null) throw new Unreadable('unsupported');
          this.arithmetic(children.filter((child) => child.endIndex <= body.startIndex && child.type !== 'for'));
          this.statement(body);
        });
        return;
      case 'case_statement':
        this.around(tail, () => {
          this.caseOf(node);
        });
        return;
      default:
        throw new Unreadable('unsupported');
    }
  }

  /** `a && b`, `a | b`: redirects after the last command belong to that command. */
  private joined(nodes: Node[], tail: Tail[]): void {
    const statements = nodes.filter((node) => !['&&', '||', '|', '|&'].includes(node.type));
    statements.forEach((node, index) => {
      this.statement(node, index === statements.length - 1 ? tail : []);
    });
  }

  private redirected(node: Node, tail: Tail[]): void {
    const body = node.childForFieldName('body');
    const own: Tail[] = node.children.filter((child) => child.id !== body?.id);
    if (body === null) {
      this.finish(newDraft(), [...own, ...tail]);
      return;
    }
    const first = own[0] === undefined || own[0] === '-' ? body.endIndex : own[0].startIndex;
    for (const dash of this.dashes) {
      if (dash < body.endIndex || dash >= first) continue;
      own.unshift('-');
      this.dashes.delete(dash);
    }
    this.statement(body, [...own, ...tail]);
  }

  /** A statement that is not a simple command: its redirects may name files, but cannot add words. */
  private around(tail: Tail[], run: () => void): void {
    const draft = newDraft();
    this.takeTail(tail, draft);
    if (draft.words.length > 0) throw new Unreadable('unsupported');
    run();
    for (const next of draft.after) next();
  }

  private forLoop(node: Node): void {
    const name = node.childForFieldName('variable');
    const body = node.childForFieldName('body');
    if (name === null || body === null) throw new Unreadable('unsupported');
    // `for PATH in /tmp/evil` changes PATH just as `PATH=/tmp/evil` does.
    const values = node.childrenForFieldName('value').filter((value) => value.isNamed);
    const texts = values.length === 0 ? [UNKNOWN] : values.map((value) => this.word([value]));
    for (const text of texts) this.emit([{ assign: [`${name.text}=${text}`], words: [] }]);
    this.statement(body);
  }

  private caseOf(node: Node): void {
    for (const child of node.children) {
      if (child.type !== 'case_item') {
        if (child.isNamed && child.type !== 'comment') this.nested(child);
        continue;
      }
      const values = new Set(child.childrenForFieldName('value').map((value) => value.id));
      for (const part of child.children) {
        if (values.has(part.id)) this.nested(part);
        else this.statements([part], '(', ')', '|', ';;', ';&', ';;&');
      }
    }
  }

  /** `(( … ))` does what `let "…"` does, so it is judged as that command. */
  private arithmetic(nodes: Node[]): void {
    for (const node of nodes) this.nested(node);
    const text = nodes.map((node) => node.text).filter((part) => !['((', '))', ';'].includes(part)).join('; ');
    this.emit([{ assign: [], words: ['let', /[$`]/.test(text) ? UNKNOWN : text] }]);
  }

  private test(node: Node, tail: Tail[]): void {
    if (node.children[0]?.type === '[') {
      // `[` is an ordinary command, and in `[ a > b ]` the `>` writes a file. The
      // grammar reads it as a comparison, so read it again as a plain command.
      this.around(tail, () => {
        this.line('\\' + node.text);
      });
      return;
    }
    const draft = newDraft();
    const collect = (part: Node): void => {
      switch (part.type) {
        case 'binary_expression':
        case 'unary_expression':
        case 'parenthesized_expression':
          part.children.forEach(collect);
          return;
        case 'regex':
        case 'extglob_pattern':
          this.nested(part);
          if (/[\s;&]/.test(part.text)) throw new Unreadable('unsupported');
          draft.words.push(part.text.includes('$') ? UNKNOWN : part.text);
          return;
        default:
          draft.words.push(part.isNamed && part.type !== 'test_operator' ? this.word([part]) : part.text);
      }
    };
    node.children.forEach(collect);
    this.around(tail, () => {
      this.emit([draft]);
    });
  }

  // ---- Simple commands ---------------------------------------------------

  private command(node: Node, tail: Tail[]): void {
    const draft = newDraft();
    let group: Node[] = [];
    const flush = (): void => {
      if (group.length === 0) return;
      const raw = this.source.slice(group[0]?.startIndex, group.at(-1)?.endIndex);
      // zsh ends a block at a bare `}` even without `;` before it, and `always { … }` may follow.
      if (raw === '{' || raw === '}' || (draft.words.length === 0 && RESERVED.has(raw))) throw new Unreadable('unsupported');
      draft.words.push(this.word(group));
      group = [];
    };
    for (const child of node.children) {
      // Pieces that touch are one word to the shell, even where the grammar makes two (`$"hi"`).
      if (group.at(-1)?.endIndex !== child.startIndex) flush();
      if (child.type === 'variable_assignment') draft.assign.push(this.assignment(child));
      else if (child.type === 'file_redirect' || child.type === 'herestring_redirect') {
        flush();
        this.takeTail([child], draft);
      } else if (child.type === 'subshell') {
        flush();
        // `time (…)` runs the commands inside. Nothing else can stand before a bracket.
        if (draft.words.length !== 1 || draft.words[0] !== 'time') throw new Unreadable('unsupported');
        this.statement(child);
      } else group.push(child);
    }
    flush();
    this.finish(draft, tail);
  }

  /** `export A=1 B`, `unset X`: the assignments are words of the command. */
  private declaration(node: Node, tail: Tail[]): void {
    const [keyword, ...rest] = node.children;
    const draft = newDraft();
    draft.words.push(keyword?.text ?? '');
    for (const child of rest) draft.words.push(child.type === 'variable_assignment' ? this.assignment(child) : this.word([child]));
    this.finish(draft, tail);
  }

  private finish(draft: Draft, tail: Tail[]): void {
    this.takeTail(tail, draft);
    const { assign, words, bashOnly } = draft;
    if (assign.length > 0 || words.length > 0) {
      const forms: TextForm[] = [{ assign, words }];
      if (bashOnly.size > 0) forms.push({ assign, words: words.filter((_, index) => !bashOnly.has(index)) });
      this.emit(forms);
    }
    for (const next of draft.after) next();
  }

  private emit(forms: TextForm[]): void {
    this.found.commands.push({ forms });
  }

  private assignment(node: Node): string {
    const [name, operator, value] = node.children;
    if (name === undefined || operator === undefined) throw new Unreadable('unsupported');
    let left = name.text;
    if (name.type !== 'variable_name') {
      this.nested(name); // `x[$(cmd)]=1` runs cmd
      if (!/^\w+\[\w+\]$/.test(left)) left = UNKNOWN;
    }
    let right = '';
    if (value?.type === 'array') {
      const items = value.children.filter((child) => child.isNamed && child.type !== 'comment');
      right = `(${items.map((item) => (item.type === 'variable_assignment' ? this.assignment(item) : this.word([item]))).join(' ')})`;
    } else if (value !== undefined) right = this.word([value]);
    return left + operator.text + right;
  }

  // ---- Redirects ---------------------------------------------------------

  private takeTail(tail: Tail[], draft: Draft): void {
    for (const item of tail) {
      if (item === '-') draft.words.push('-');
      else if (item.type === 'file_redirect') this.fileRedirect(item, draft);
      else if (item.type === 'heredoc_redirect') this.heredoc(item, draft);
      else if (item.type === 'herestring_redirect') this.word(item.children.filter((child) => child.isNamed && child.type !== 'file_descriptor'));
      else throw new Unreadable('unsupported');
    }
  }

  private fileRedirect(node: Node, draft: Draft): void {
    // `{fd}>f` names a descriptor in some shells and is a word in others.
    const before = this.source.slice(0, node.startIndex);
    if (/(^|[^$])\{\w+\}$/.test(before)) throw new Unreadable('unsupported');
    // `a2>f` is the word `a2`, never descriptor 2.
    if (node.children[0]?.type === 'file_descriptor' && /[^\s;&|(){}]$/.test(before)) throw new Unreadable('unsupported');
    const parts = node.children.filter((child) => child.type !== 'file_descriptor');
    const operator = parts[0]?.type ?? '';
    const groups = touching(parts.slice(1));
    const extra = (group: Node[], bashOnly = false): void => {
      if (bashOnly) draft.bashOnly.add(draft.words.length);
      draft.words.push(this.word(group));
    };

    // The grammar gives every word after the file to the redirect: `rm >x -rf ~`.
    // The shell gives them to the command, so they go back.
    if (operator === '>&-' || operator === '<&-') {
      for (const group of groups) extra(group);
      return;
    }
    const [target, ...rest] = groups;
    if (target === undefined) throw new Unreadable('unsupported');
    const raw = this.source.slice(target[0]?.startIndex, target.at(-1)?.endIndex);

    if (operator === '<' || operator === '<&') {
      if (!(operator === '<&' && /^(\d+-?|-)$/.test(raw))) this.file('Read', target);
    } else if (['>', '>>', '>|', '&>', '&>>', '>&'].includes(operator)) {
      if (operator === '>&' && /^(\d+-?|-)$/.test(raw)) {
        for (const group of rest) extra(group);
        return;
      }
      this.file('Write', target);
      // `>! f` and `>!f`: zsh writes f, bash writes a file named `!` or `!f`.
      if (raw === '!') {
        const second = rest.shift();
        if (second !== undefined) {
          this.file('Write', second);
          extra(second, true);
        }
      } else if (raw.startsWith('!')) this.addFile('Write', this.word(target).slice(1));
    } else throw new Unreadable('unsupported');
    for (const group of rest) extra(group);
  }

  private file(access: 'Read' | 'Write', target: Node[]): void {
    const path = this.word(target);
    // `> >(cmd)`: not a file but a command, which is judged as one.
    if (target.length === 1 && target[0]?.type === 'process_substitution') return;
    this.addFile(access, path);
  }

  private addFile(access: 'Read' | 'Write', path: string): void {
    const absolute = path.startsWith('/') || path.startsWith(UNKNOWN) ? path : `${this.start.cwd}/${path}`;
    if (absolute !== '/dev/null') this.found.files.push({ access, path: absolute, from: 'redirect' });
  }

  /** Read a heredoc. Everything on its first line after `<<EOF` sits inside it in the tree. */
  private heredoc(node: Node, draft: Draft): void {
    const mark = node.children.find((child) => child.type === 'heredoc_start');
    const end = node.children.find((child) => child.type === 'heredoc_end');
    const operator = node.children.find((child) => child.type === '<<' || child.type === '<<-');
    if (mark === undefined || end === undefined || operator === undefined) throw new Unreadable('unsupported');
    const bodyStart = this.source.indexOf('\n', mark.endIndex) + 1;
    const body = this.heredocBody(node, mark, end, bodyStart, operator.type === '<<-');
    this.heredocText(body.text, bodyStart, body.node, /['"\\]/.test(mark.text));

    let joiner = false;
    for (const child of node.children) {
      if (['<<', '<<-', 'file_descriptor', 'heredoc_start', 'heredoc_body', 'heredoc_end'].includes(child.type)) continue;
      // Text that crosses the line break, such as an open quote: the shells disagree about where the body starts.
      if (child.endIndex >= bodyStart) throw new Unreadable('unsupported');
      if (child.type === '&&' || child.type === '||') joiner = true;
      else if (joiner) {
        draft.after.push(() => {
          this.statement(child);
        });
      } else if (child.type === 'pipeline') {
        draft.after.push(() => {
          this.joined(child.children, []);
        });
      } else if (child.type === 'file_redirect' || child.type === 'herestring_redirect') this.takeTail([child], draft);
      else draft.words.push(this.word([child]));
    }
  }

  /**
   * Find the end of the body ourselves: a line that is exactly the end word. The
   * grammar also accepts `  EOF`, `EOF ` and `EOF && ls`, where the shell reads on.
   */
  private heredocBody(node: Node, mark: Node, end: Node, start: number, tabs: boolean): { text: string; node: Node | undefined } {
    const word = mark.text.replace(/['"\\]/g, '');
    if (word === '' || /[`$]/.test(mark.text)) throw new Unreadable('unsupported');
    for (let at = start; at > 0 && at <= this.source.length; ) {
      const stop = this.source.indexOf('\n', at);
      const line = this.source.slice(at, stop === -1 ? undefined : stop);
      const indent = tabs ? (/^\t*/.exec(line)?.[0].length ?? 0) : 0;
      if (line.slice(indent) === word) {
        if (end.endIndex !== at + line.length) break;
        return { text: this.source.slice(start, at), node: node.children.find((child) => child.type === 'heredoc_body') };
      }
      if (stop === -1) break;
      at = stop + 1;
    }
    throw new Unreadable('unsupported');
  }

  /** The body as the program receives it. Commands inside an unquoted body run, so they are walked. */
  private heredocText(text: string, start: number, node: Node | undefined, quoted: boolean): string {
    if (quoted) return text;
    const pieces = (node?.children ?? []).filter((child) => child.type !== 'heredoc_content');
    let out = '';
    for (let i = 0; i < text.length; i += 1) {
      const piece = pieces.find((child) => child.startIndex === start + i);
      const char = text.charAt(i);
      if (char === '\\') {
        const next = text.charAt(i + 1);
        out += '$`\\'.includes(next) ? next : char + next;
        i += 1;
      } else if (char === '`') {
        // The grammar reads backticks in a heredoc as plain text. The shell runs them.
        const close = closingBacktick(text, i + 1);
        this.line(unescapeBackticks(text.slice(i + 1, close), false));
        out += UNKNOWN;
        i = close;
      } else if (piece !== undefined) {
        const builder = new WordBuilder();
        this.piece(piece, builder, true);
        out += builder.finish(this.start.home);
        i = piece.endIndex - start - 1;
      } else if (HIDDEN.test(text.slice(i, i + 2)) && char === '$') {
        throw new Unreadable('unsupported');
      } else out += char;
    }
    return out;
  }

  // ---- Words -------------------------------------------------------------

  private word(pieces: Node[]): string {
    const builder = new WordBuilder();
    this.pieces(pieces, builder);
    return builder.finish(this.start.home);
  }

  private pieces(pieces: Node[], builder: WordBuilder): void {
    pieces.forEach((piece, index) => {
      const next = pieces[index + 1];
      if (next !== undefined && next.startIndex !== piece.endIndex) throw new Unreadable('unsupported');
      if (piece.type === '$' && (next?.type === 'string' || next?.type === 'raw_string')) builder.unknown(); // `$"hi"`
      else this.piece(piece, builder, false);
    });
  }

  private piece(node: Node, builder: WordBuilder, quoted: boolean): void {
    switch (node.type) {
      case 'command_name':
      case 'concatenation':
        this.pieces(node.children, builder);
        return;
      case 'word':
      case 'variable_name':
      case '==':
      case '=~':
      case '[':
      case ']':
        builder.bare(node.text);
        return;
      case 'number':
        if (node.childCount > 0) this.unknown(node, builder);
        else builder.bare(node.text);
        return;
      case 'raw_string':
        builder.add(node.text.slice(1, -1), true);
        return;
      case 'ansi_c_string':
        builder.add(decodeAnsi(node.text.slice(2, -1)), true);
        return;
      case 'string':
        this.string(node, builder);
        return;
      case 'simple_expansion':
        this.variable(node.children[1], builder, quoted);
        return;
      case 'expansion': {
        const name = node.children[1];
        if (node.childCount === 3 && name?.type === 'variable_name') this.variable(name, builder, quoted);
        else this.unknown(node, builder);
        return;
      }
      case 'command_substitution':
      case 'process_substitution':
        this.substitution(node, quoted);
        builder.unknown();
        return;
      case 'translated_string': // `$"hi"`: bash translates it, zsh keeps the `$`
      case 'brace_expression': // `{1..3}`: several words
      case 'arithmetic_expansion':
        this.unknown(node, builder);
        return;
      case '$':
        builder.add('$', true);
        return;
      default:
        throw new Unreadable('unsupported');
    }
  }

  private string(node: Node, builder: WordBuilder): void {
    // The tree leaves out some characters, such as a line break between two
    // pieces, so the text comes from the source between the special pieces.
    const text = node.text;
    let at = 1;
    for (const child of node.children) {
      if (child.type === 'string_content' || child.type === '"' || child.type === '$') continue;
      const from = child.startIndex - node.startIndex;
      builder.double(text.slice(at, from));
      this.piece(child, builder, true);
      at = child.endIndex - node.startIndex;
    }
    builder.double(text.slice(at, -1));
  }

  private variable(name: Node | undefined, builder: WordBuilder, quoted: boolean): void {
    if (name?.text === 'HOME') builder.variable(this.start.home, quoted);
    else if (name?.text === 'PWD') builder.variable(this.start.cwd, quoted);
    else builder.unknown();
  }

  // ---- Commands inside words ---------------------------------------------

  private unknown(node: Node, builder: WordBuilder): void {
    node.children.forEach((child) => {
      this.nested(child);
    });
    builder.unknown();
  }

  /** Walk every command inside a piece whose own value we do not need. */
  private nested(node: Node): void {
    if (['command_substitution', 'process_substitution', 'string', 'raw_string', 'ansi_c_string'].includes(node.type)) {
      this.piece(node, new WordBuilder(), false);
    } else if (node.childCount > 0) {
      node.children.forEach((child) => {
        this.nested(child);
      });
    } else if (node.isNamed && HIDDEN.test(node.text)) throw new Unreadable('unsupported');
  }

  private substitution(node: Node, quoted: boolean): void {
    const open = node.children[0]?.type;
    if (open !== '`') {
      // `$(<file)` is a redirect with no command.
      const redirects = node.childrenForFieldName('redirect');
      if (redirects.length > 0) this.finish(newDraft(), redirects);
      else this.statements(node.children, '$(', '<(', '>(', ')');
      return;
    }
    // Inside backticks a backslash is removed once before the commands are read,
    // which the grammar does not do: `echo \`rm x\`` hid rm. So read the text again.
    const start = node.startIndex + 1;
    const close = closingBacktick(this.source, start);
    if (close !== node.endIndex - 1) throw new Unreadable('unsupported');
    this.line(unescapeBackticks(this.source.slice(start, close), quoted));
  }
}

function newDraft(): Draft {
  return { assign: [], words: [], bashOnly: new Set(), after: [] };
}

/** Group pieces that touch: each group is one word to the shell. */
function touching(nodes: Node[]): Node[][] {
  const groups: Node[][] = [];
  for (const node of nodes) {
    const last = groups.at(-1);
    if (last !== undefined && last.at(-1)?.endIndex === node.startIndex) last.push(node);
    else groups.push([node]);
  }
  return groups;
}

function closingBacktick(text: string, from: number): number {
  for (let i = from; i < text.length; i += 1) {
    if (text.charAt(i) === '\\') i += 1;
    else if (text.charAt(i) === '`') return i;
  }
  throw new Unreadable('syntax');
}

function unescapeBackticks(text: string, quoted: boolean): string {
  return text.replace(quoted ? /\\([\\`$"])/g : /\\([\\`$])/g, '$1');
}
