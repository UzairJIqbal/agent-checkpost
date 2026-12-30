// Walks the syntax tree and collects what the engine must judge: every simple
// command, and every file a redirect names. Where the grammar and the shell
// disagree about a line, the correction is here.
import type { Node, Parser } from 'web-tree-sitter';
import { UNKNOWN } from '../match.js';
import { filesOf } from './files.js';
import { changeFolder, resolve } from './folders.js';
import { evaluated, indexCode, quotesCode, settings, variableCode } from './hidden.js';
import { readTree } from './tree.js';
import { decodeAnsi, HOLE, Unreadable, WordBuilder } from './words.js';
import { findCommands, programName, scripts, unwrap } from './wrappers.js';

export type Start = { cwd: string; home: string; shell: 'zsh' | 'bash' };

/** A command form while we work on it: plain text with UNKNOWN characters. */
export type TextForm = { assign: string[]; words: string[] };
export type TextFile = { access: 'Read' | 'Write'; path: string; from: 'redirect' | 'argument' | 'guess' };
export type Found = { commands: { forms: TextForm[] }[]; files: TextFile[] };

/** What follows a command: its redirects, or a `-` the grammar dropped. */
type Tail = Node | '-';

/** One command of a pipe, with its redirects. */
type Stage = { node: Node; tail: Tail[] };

/** Collects one simple command while its pieces are read. */
type Draft = {
  assign: string[];
  words: string[];
  /** Words only bash sees: in `echo x >! f`, zsh takes `f` as the file. */
  bashOnly: Set<number>;
  /** What a redirect or heredoc passes in, or null. */
  stdin: string | null;
  /** What runs after this command: the grammar puts `| b` in `a <<EOF | b` inside the heredoc. */
  after: (() => void)[];
};

/**
 * What changes while a line runs. A subshell gets a copy.
 * `ok` and `fail` are the folders after the last statement, if it worked or not:
 * after `cd x && …` we are in x, after `cd x || …` we are not.
 */
type State = Readonly<{
  here: string[];
  ok: string[];
  fail: string[];
  home: string;
  /** What a command here can read: null for nothing, UNKNOWN for a pipe or a file. */
  stdin: string | null;
  shell: Start['shell'];
}>;

/** With more possible folders than this we stop listing them and ask. */
const MAX_FOLDERS = 8;

/** All paths of one line together, in characters. A long folder in front of thousands of names is slow to judge. */
const MAX_PATH_TEXT = 2_000_000;

/** With more quoted code than this on a line that does arithmetic we stop reading it, and only ask. */
const MAX_QUOTED = 32;

/** The grammar reads a heredoc slower the longer its rows are: 35 seconds for one row of 99,000 characters. Quoted code with a longer row is not read. */
const MAX_ROW = 2_000;

/** All text read for one line, in characters: the line and every text inside it. A pager set inside a pager doubles the work at each level. */
const MAX_READ = 400_000;

/** Changing one of these changes what `~`, `$PWD` or `cd x` mean. */
const PLACES = /^(HOME|PWD|CDPATH|cdpath)(?!\w)/;

/** Programs whose words can set a variable. */
const SETS_VARIABLES = new Set(['export', 'declare', 'typeset', 'local', 'readonly', 'unset', 'read', 'getopts', 'printf', 'let', 'mapfile', 'readarray']);

/** How deep commands inside commands (`bash -c`, `eval`, backticks, `find -exec`) may go. */
const MAX_DEPTH = 8;

/**
 * How many levels of the syntax tree we walk, text inside text added up. The walk
 * calls itself once or more per level, and in a new process JavaScript runs out of
 * room for that at about 1,100 levels. That point moves with the process, so the
 * hook and replay could disagree. A count gives both the same answer.
 */
const MAX_HEIGHT = 400;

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
  private height = 0;
  private pathText = 0;
  private readText = 0;
  private state: State;

  // Some things make what we read uncertain only in combination, and maybe later
  // in the line. Then the whole line asks, unless a rule denies it.
  private doubt = false;
  private redefined = false; // a function, alias or trap: `cat` or `cd` may not be what it seems
  private moves = 0; // how many times a `cd` was seen
  private catRead = false; // we took the text of `$(cat <<EOF …)` as known
  private sums = false; // arithmetic, which runs code inside a variable's value: `x='a[$(cmd)]'; ((x))`
  private readonly quoted = new Set<string>(); // known text with `$(…)` in it, which such a value could be

  constructor(
    private readonly parser: Parser,
    start: Start,
  ) {
    const here = [start.cwd];
    this.state = { here, ok: here, fail: here, home: start.home, stdin: null, shell: start.shell };
  }

  /** Read a whole line. */
  read(line: string): void {
    this.line(line);
    if (this.sums) this.readQuoted();
    if (this.doubt || (this.redefined && (this.moves > 0 || this.catRead))) this.record([{ assign: [], words: [UNKNOWN] }]);
  }

  /**
   * The line does arithmetic, and has quoted code that may reach it through a
   * variable, a pipe or a heredoc. We do not follow which: it asks, and a deny on
   * the code inside applies. Most of this text is prose, so what we cannot read only asks.
   */
  private readQuoted(): void {
    let count = 0;
    // The set may grow while we read it.
    for (const text of this.quoted) {
      const code = indexCode(text, true);
      if (code === null) continue;
      this.record([{ assign: [], words: [UNKNOWN] }]);
      count += 1;
      if (count > MAX_QUOTED) return;
      const { state, depth } = this;
      try {
        this.expanded(code);
      } catch (error) {
        if (!(error instanceof Unreadable)) throw error;
      }
      this.state = state;
      this.depth = depth;
    }
  }

  /** Read a line, or text that a shell will run as a line. */
  private line(text: string, single = false): void {
    this.deeper(() => {
      this.readText += text.length;
      if (this.readText > MAX_READ) throw new Unreadable('too-long');
      const { source, dashes, height } = this;
      const reading = readTree(this.parser, text);
      this.source = reading.source;
      this.dashes = reading.dashes;
      this.height += reading.height;
      try {
        if (this.height > MAX_HEIGHT) throw new Unreadable('too-deep');
        if (single && reading.tree.rootNode.namedChildCount > 1) throw new Unreadable('unsupported');
        this.statements(reading.tree.rootNode.children);
        // A `-` that no command claimed is something we do not understand.
        if (this.dashes.size > 0) throw new Unreadable('unsupported');
      } finally {
        reading.tree.delete();
        this.source = source;
        this.dashes = dashes;
        this.height = height;
      }
    });
  }

  /** Go one level into commands inside commands. An error ends the whole line, so nothing is put back then (`readQuoted` does it itself). */
  private deeper(run: () => void): void {
    if (this.depth >= MAX_DEPTH) throw new Unreadable('too-deep');
    this.depth += 1;
    run();
    this.depth -= 1;
  }

  // ---- Statements --------------------------------------------------------

  /** Statements in a row. `skip` names the keywords around them, such as `do` and `done`. */
  private statements(nodes: Node[], ...skip: string[]): void {
    this.settle();
    nodes.forEach((node, index) => {
      if (node.type === ';' || node.type === '&' || node.type === '\n' || node.type === 'comment') return;
      if (!node.isNamed && skip.includes(node.type)) return;
      this.state = { ...this.state, here: union(this.state.ok, this.state.fail) };
      if (nodes[index + 1]?.type !== '&') this.statement(node);
      else if (node.type !== 'command') {
        // `cd x && a &`: bash sends all of it to the background, zsh only `a`. So the `cd` may
        // count. The grammar hides such a list in many shapes (`cd x && a >f &`), so any
        // statement but a plain command is treated this way.
        const before = this.state.here;
        this.statement(node);
        this.settle(union(before, this.state.ok, this.state.fail));
      } else {
        this.isolated(() => {
          this.statement(node);
        });
        this.settle();
      }
    });
  }

  /** Nothing ran, or nothing that could move us: success and failure leave us here. */
  private settle(folders = this.state.here): void {
    if (folders.length > MAX_FOLDERS) this.doubt = true;
    const here = folders.slice(0, MAX_FOLDERS);
    this.state = { ...this.state, here, ok: here, fail: here };
  }

  /** Run something in a copy of the shell: nothing it changes stays. */
  private isolated(run: () => void, changes: Partial<State> = {}): void {
    const before = this.state;
    this.state = { ...before, ...changes };
    run();
    this.state = before;
  }

  /** Run something that may repeat, or run zero times. A `cd` inside then leads anywhere. */
  private loop(run: () => void): void {
    const before = this.state;
    run();
    const after = union(before.here, this.state.ok, this.state.fail);
    if (after.length > before.here.length || this.state.home !== before.home) this.doubt = true;
    this.settle(after);
  }

  /** Read a body that runs at some other moment, maybe in another folder: a function, an alias, a trap. */
  private later(run: () => void): void {
    this.redefined = true;
    this.isolated(run);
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
        this.list(children, tail);
        return;
      case 'pipeline':
        this.pipeline(children, tail);
        return;
      case 'negated_command': {
        const inner = children[1];
        if (inner === undefined || children.length !== 2) throw new Unreadable('unsupported');
        this.statement(inner, tail);
        this.state = { ...this.state, ok: this.state.fail, fail: this.state.ok };
        return;
      }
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
          this.isolated(() => {
            this.statements(children, '(', ')');
          });
          this.settle();
        });
        return;
      case 'function_definition':
        this.around(tail, () => {
          const body = node.childForFieldName('body');
          const redirect = node.childrenForFieldName('redirect');
          if (body === null) throw new Unreadable('unsupported');
          this.later(() => {
            this.statement(body, redirect);
          });
          this.settle();
        });
        return;
      case 'if_statement':
        this.around(tail, () => {
          this.branches(children);
        });
        return;
      case 'while_statement':
        this.around(tail, () => {
          this.loop(() => {
            this.statements(children, 'while', 'until');
          });
        });
        return;
      case 'do_group':
        this.statements(children, 'do', 'done');
        return;
      case 'for_statement':
        this.around(tail, () => {
          this.loop(() => {
            this.forLoop(node);
          });
        });
        return;
      case 'c_style_for_statement':
        this.around(tail, () => {
          const body = node.childForFieldName('body');
          if (body === null) throw new Unreadable('unsupported');
          this.arithmetic(children.filter((child) => child.endIndex <= body.startIndex && child.type !== 'for'));
          this.loop(() => {
            this.statement(body);
          });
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

  /** `a && b || c`. Redirects after the last command belong to that command. */
  private list(nodes: (Node | (() => void))[], tail: Tail[]): void {
    let ok: string[] = [];
    let fail: string[] = [];
    nodes.forEach((node, index) => {
      if (typeof node !== 'function' && node.type === '&&') {
        ({ fail } = this.state);
        ok = [];
        this.state = { ...this.state, here: this.state.ok };
      } else if (typeof node !== 'function' && node.type === '||') {
        ({ ok } = this.state);
        fail = [];
        this.state = { ...this.state, here: this.state.fail };
      } else {
        if (typeof node === 'function') node();
        else this.statement(node, index === nodes.length - 1 ? tail : []);
        this.state = { ...this.state, ok: union(ok, this.state.ok), fail: union(fail, this.state.fail) };
      }
    });
  }

  private pipeline(nodes: Node[], tail: Tail[], piped = false): void {
    const [first, ...rest] = nodes.filter((node) => node.type !== '|' && node.type !== '|&').map((node): Stage => ({ node, tail: [] }));
    if (first === undefined) throw new Unreadable('unsupported');
    const last = rest.at(-1) ?? first;
    last.tail = tail;

    const { body, own } = first.node.type === 'redirected_statement' ? this.split(first.node) : { body: null, own: [] };
    if (body?.type !== 'list') {
      this.stages([first, ...rest], piped);
      return;
    }
    // In `cd x && a 2>&1 | b` the grammar puts `cd x && a` inside the pipe. The
    // shell runs `cd x` first, and then `a 2>&1 | b`.
    const [left, operator, right] = body.children;
    if (left === undefined || operator === undefined || right === undefined || body.children.length !== 3 || piped) throw new Unreadable('unsupported');
    const inner = right.type === 'pipeline' ? right.children.filter((node) => node.type !== '|' && node.type !== '|&') : [right];
    const moved = inner.map((node, index): Stage => ({ node, tail: index === inner.length - 1 ? own : [] }));
    this.list([left, operator, () => {
      this.stages([...moved, ...rest], false);
    }], []);
  }

  /** `a | b`: each runs in its own copy, but zsh runs the last one in this shell. */
  private stages(stages: Stage[], piped: boolean): void {
    const before = this.state;
    stages.forEach(({ node, tail }, index) => {
      this.state = { ...before, stdin: piped || index > 0 ? UNKNOWN : before.stdin };
      this.statement(node, tail);
    });
    const after = union(before.here, this.state.ok, this.state.fail);
    if (this.state.home !== before.home) this.doubt = true;
    this.state = before;
    this.settle(after);
  }

  /** `if a; then b; elif c; then d; else e; fi` */
  private branches(nodes: Node[]): void {
    const then = nodes.findIndex((node) => node.type === 'then');
    const clauses = nodes.filter((node) => node.type === 'elif_clause' || node.type === 'else_clause');
    const body = nodes.slice(then + 1).filter((node) => !clauses.includes(node));
    this.statements(nodes.slice(0, then), 'if', 'elif');
    const { ok, fail } = this.state;
    this.state = { ...this.state, here: ok };
    this.statements(body, 'fi');
    let after = union(this.state.ok, this.state.fail);
    if (clauses.length === 0) after = union(after, fail);
    let tested = fail;
    // Each clause of the flat list starts where the test before it failed.
    for (const clause of clauses) {
      this.state = { ...this.state, here: tested };
      if (clause.type === 'else_clause') this.statements(clause.children, 'else');
      else {
        const at = clause.children.findIndex((node) => node.type === 'then');
        this.statements(clause.children.slice(0, at), 'elif');
        tested = this.state.fail;
        this.state = { ...this.state, here: this.state.ok };
        this.statements(clause.children.slice(at + 1));
        after = union(after, tested);
      }
      after = union(after, this.state.ok, this.state.fail);
    }
    this.settle(after);
  }

  private redirected(node: Node, tail: Tail[]): void {
    const { body, own } = this.split(node);
    if (body === null) this.finish(newDraft(), [...own, ...tail]);
    else this.statement(body, [...own, ...tail]);
  }

  /** The command and its redirects, with a `-` the grammar dropped between them put back. */
  private split(node: Node): { body: Node | null; own: Tail[] } {
    const body = node.childForFieldName('body');
    const own: Tail[] = node.children.filter((child) => child.id !== body?.id);
    if (body === null) return { body, own };
    const first = own[0] === undefined || own[0] === '-' ? body.endIndex : own[0].startIndex;
    for (const dash of this.dashes) {
      if (dash < body.endIndex || dash >= first) continue;
      own.unshift('-');
      this.dashes.delete(dash);
    }
    return { body, own };
  }

  /** A statement that is not a simple command: its redirects may name files, but cannot add words. */
  private around(tail: Tail[], run: () => void): void {
    const draft = newDraft();
    this.takeTail(tail, draft);
    if (draft.words.length > 0) throw new Unreadable('unsupported');
    const { stdin } = this.state;
    if (draft.stdin !== null) this.state = { ...this.state, stdin: UNKNOWN };
    run();
    this.state = { ...this.state, stdin };
    for (const next of draft.after) next();
  }

  private forLoop(node: Node): void {
    const name = node.childForFieldName('variable');
    const body = node.childForFieldName('body');
    if (name === null || body === null) throw new Unreadable('unsupported');
    // `for PATH in /tmp/evil` changes PATH just as `PATH=/tmp/evil` does.
    const values = node.childrenForFieldName('value').filter((value) => value.isNamed);
    const texts = values.length === 0 ? [UNKNOWN] : values.map((value) => this.word([value]));
    const sets = texts.map((text) => `${name.text}=${text}`);
    for (const one of sets) this.record([{ assign: [one], words: [] }]);
    this.variables(sets);
    this.assigned([name.text]);
    this.settle();
    this.statement(body);
  }

  private caseOf(node: Node): void {
    // With `;&` one branch runs on into the next, so each starts from every folder so far.
    let after = this.state.here;
    for (const child of node.children) {
      if (child.type !== 'case_item') {
        if (child.isNamed && child.type !== 'comment') this.nested(child);
        continue;
      }
      const values = new Set(child.childrenForFieldName('value').map((value) => value.id));
      for (const part of child.children) {
        if (values.has(part.id)) this.nested(part);
        else this.statements([part], '(', ')', '|', ';;', ';&', ';;&');
        this.state = { ...this.state, here: union(this.state.ok, this.state.fail) };
      }
      after = union(after, this.state.here);
      this.settle(after);
    }
  }

  /** `(( … ))` does what `let "…"` does, so it is judged as that command. */
  private arithmetic(nodes: Node[]): void {
    this.sums = true;
    for (const node of nodes) this.nested(node, true);
    const text = nodes.map((node) => node.text).filter((part) => !['((', '))', ';'].includes(part)).join('; ');
    this.record([{ assign: [], words: ['let', /[$`]/.test(text) ? UNKNOWN : text] }]);
    if (/\b(HOME|PWD|CDPATH)\b/.test(text)) this.doubt = true;
    this.settle();
  }

  private test(node: Node, tail: Tail[]): void {
    if (node.children[0]?.type === '[') {
      // `[` is an ordinary command, and in `[ a > b ]` the `>` writes a file. The
      // grammar reads it as a comparison, so read it again as a plain command.
      this.around(tail, () => {
        // Over several lines the shell sees several commands, not one test.
        this.line('\\' + node.text, true);
      });
      return;
    }
    // `[[a > f ]]` is a program named `[[a`, and `a]]` does not end the test.
    if (!/^\[\[[\s(][^]*[\s)]\]\]$/.test(node.text)) throw new Unreadable('unsupported');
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
      this.record([draft]);
      this.evaluate(draft.words);
      this.settle();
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
      if (raw === '{' || raw === '}' || (RESERVED.has(raw) && startsCommand(draft.words, raw))) throw new Unreadable('unsupported');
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
    this.settle();
    if (words.length > 0) {
      const spellings = [words];
      if (bashOnly.size > 0) spellings.push(words.filter((_, index) => !bashOnly.has(index)));
      this.run(assign, spellings, draft.stdin ?? this.state.stdin);
    } else if (assign.length > 0) {
      this.record([{ assign, words }]);
      this.assigned(assign);
      this.variables(assign);
    }
    for (const next of draft.after) next();
  }

  private record(forms: TextForm[]): void {
    this.found.commands.push({ forms });
  }

  /** The line changes `HOME` or the like, so what we know about folders no longer holds. */
  private assigned(names: string[]): void {
    for (const name of names) {
      if (!PLACES.test(name)) continue;
      if (name.startsWith('HOME')) {
        this.state = { ...this.state, home: UNKNOWN };
        this.moves += 1;
      } else this.doubt = true;
    }
  }

  /** `PAGER="rm x"` runs nothing now, but the next `git log` may. So it asks, unless a rule denies the command inside. */
  private variables(assignments: string[]): void {
    for (const assignment of new Set(assignments)) {
      const code = variableCode(assignment);
      if (code === null) continue;
      this.record([{ assign: [], words: [UNKNOWN] }]);
      this.isolated(() => {
        for (const text of code.scripts) this.script(text);
        for (const text of code.expanded) this.expanded(text);
      }, { stdin: UNKNOWN, shell: 'bash' });
    }
  }

  /** Read the words that the shell expands a second time, such as `a[$(cmd)]` in `unset 'a[$(cmd)]'`. */
  private evaluate(words: string[]): void {
    const { names, sums } = evaluated(words);
    if (names.some((text) => text.includes('[')) || sums.some((text) => /[^-+\d\s]/.test(text))) this.sums = true;
    for (const text of [...names, ...sums]) this.index(text);
  }

  private index(text: string, anywhere = false): void {
    const code = indexCode(text, anywhere);
    if (code === null) return;
    this.record([{ assign: [], words: [UNKNOWN] }]);
    this.isolated(() => {
      this.expanded(code);
    });
  }

  /** One simple command: record it in every form, then follow what it does. */
  private run(assign: string[], spellings: string[][], stdin: string | null): void {
    const inners = spellings.map(unwrap);
    const forms: TextForm[] = [];
    for (const words of spellings) if (assign.length > 0) forms.push({ assign, words });
    for (const inner of inners) for (const words of inner.forms) forms.push({ assign: [], words });
    this.record(forms);

    for (const { words, folder, assigns, local, repeated, texts, writes } of inners) {
      const set = [...assign, ...assigns];
      if (set.some((text) => /^(CDPATH|cdpath|PWD)\b/.test(text))) this.doubt = true;
      const home = set.some((text) => /^HOME\b/.test(text)) ? UNKNOWN : this.state.home;
      this.variables([...set, ...settings(words, stdin)]);
      this.evaluate(words);
      const here = folder === null ? this.state.here : this.state.here.map((from) => resolve(from, folder));

      // If a wrapper hides the command, its words may still name files.
      const named = words.length === 1 && words[0] === UNKNOWN ? (spellings[0] ?? []) : words;
      for (const { access, path, from } of filesOf(named)) for (const place of here) this.addFile(access, resolve(place, path), from);

      for (const written of writes) {
        for (const from of this.state.here) this.addFile('Write', resolve(written.folder === null ? from : resolve(from, written.folder), written.path), 'argument');
      }

      for (const inside of findCommands(words)) {
        this.isolated(() => {
          this.deeper(() => {
            this.run([], [inside.words], null);
          });
        }, { home, here: inside.elsewhere ? [UNKNOWN] : here });
      }

      for (const { text, runs } of [...texts, ...scripts(words, stdin)]) {
        const read = (): void => {
          this.script(text);
        };
        if (runs === 'later') this.later(read);
        else if (runs === 'here' && local) read();
        else this.isolated(read, { home, here, stdin, shell: runs === 'here' ? this.state.shell : runs });
      }

      const name = programName(words[0]);
      if (local && SETS_VARIABLES.has(name)) this.assigned(words.slice(1));
      const target = local ? changeFolder(words, here, home) : null;
      if (target !== null) {
        this.moves += 1;
        if (repeated) this.doubt = true;
        this.state = { ...this.state, ok: union(target) };
      }
    }
  }

  /** Text that a shell runs as a line. An unknown piece in it could be anything, so it also asks. */
  private script(text: string): void {
    if (text.includes(UNKNOWN)) this.record([{ assign: [], words: [UNKNOWN] }]);
    if (text.replaceAll(UNKNOWN, '').trim() !== '') this.line(text.replaceAll(UNKNOWN, HOLE));
  }

  /** Text in which only `$(…)` and backticks run, whatever quotes stand around them: the same as the body of a heredoc. */
  private expanded(text: string): void {
    if (text.split('\n').some((row) => row.length > MAX_ROW)) throw new Unreadable('too-long');
    let mark = 'END';
    while (text.includes(mark)) mark += 'X';
    this.line(`: <<${mark}\n${text.replaceAll(UNKNOWN, HOLE)}\n${mark}`);
    this.found.commands.pop(); // our own `:`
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
      else if (item.type === 'herestring_redirect') {
        passIn(draft, this.word(item.children.filter((child) => child.isNamed && child.type !== 'file_descriptor')));
      } else throw new Unreadable('unsupported');
    }
  }

  private fileRedirect(node: Node, draft: Draft): void {
    // `{fd}>f` names a descriptor in some shells and is a word in others.
    const last = this.source.charAt(node.startIndex - 1);
    const brace = last === '}' ? this.source.lastIndexOf('{', node.startIndex) : -1;
    if (brace !== -1 && this.source.charAt(brace - 1) !== '$' && /^\w+$/.test(this.source.slice(brace + 1, node.startIndex - 1))) throw new Unreadable('unsupported');
    // `a2>f` is the word `a2`, never descriptor 2.
    if (node.children[0]?.type === 'file_descriptor' && /[^\s;&|(){}]/.test(last)) throw new Unreadable('unsupported');
    // In `cp a -2>f` the grammar takes `-2` for a descriptor. The shell passes `-2` to cp.
    if (node.children.some((child) => child.type === 'file_descriptor' && !/^\d+$/.test(child.text))) throw new Unreadable('unsupported');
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
      // `>&-2` closes in bash, and writes a file named `-2` in zsh.
      if (groups[0]?.[0]?.startIndex === parts[0]?.endIndex) throw new Unreadable('unsupported');
      for (const group of groups) extra(group);
      return;
    }
    const [target, ...rest] = groups;
    if (target === undefined) throw new Unreadable('unsupported');
    const raw = this.source.slice(target[0]?.startIndex, target.at(-1)?.endIndex);

    // In `{a>b}` zsh writes `b`, but the grammar reads a file named `b}`.
    if (raw.split('}').length > raw.split('{').length) throw new Unreadable('unsupported');

    // bash 3.2 reads the word after `>&` twice, so a backslash or a quote inside quotes may name another file.
    if (operator === '>&' && (raw.includes('\\') || /"[^"]*'|'[^']*"/.test(raw))) throw new Unreadable('unsupported');

    if (operator === '<' || operator === '<&') {
      passIn(draft, UNKNOWN);
      if (!(operator === '<&' && /^(\d+|-)$/.test(raw))) this.file('Read', target);
    } else if (['>', '>>', '>|', '&>', '&>>', '>&'].includes(operator)) {
      // `>&2-` moves a descriptor in bash, but in zsh it writes a file named `2-`.
      if (operator === '>&' && /^(\d+|-)$/.test(raw)) {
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
        } else if (node.parent?.type === 'command') throw new Unreadable('unsupported'); // `>! f cmd`: f ends up as the command
      } else if (raw.startsWith('!')) this.redirect('Write', this.word(target).slice(1));
    } else throw new Unreadable('unsupported');
    for (const group of rest) extra(group);
  }

  private file(access: 'Read' | 'Write', target: Node[]): void {
    const path = this.word(target);
    // `> >(cmd)`: not a file but a command, which is judged as one.
    if (target.length === 1 && target[0]?.type === 'process_substitution') return;
    this.redirect(access, path);
  }

  private redirect(access: 'Read' | 'Write', path: string): void {
    for (const folder of this.state.here) this.addFile(access, resolve(folder, path), 'redirect');
  }

  private addFile(access: 'Read' | 'Write', path: string, from: TextFile['from']): void {
    if (path === '/dev/null') return;
    this.pathText += path.length;
    if (this.pathText > MAX_PATH_TEXT) throw new Unreadable('too-long');
    this.found.files.push({ access, path, from });
  }

  /** Read a heredoc. Everything on its first line after `<<EOF` sits inside it in the tree. */
  private heredoc(node: Node, draft: Draft): void {
    const mark = node.children.find((child) => child.type === 'heredoc_start');
    const end = node.children.find((child) => child.type === 'heredoc_end');
    const operator = node.children.find((child) => child.type === '<<' || child.type === '<<-');
    if (mark === undefined || end === undefined || operator === undefined) throw new Unreadable('unsupported');
    // In `<<'EOF'}` the end word is `EOF}`, but the grammar stops at the quote.
    if (!/[\s;&|<>()]/.test(this.source.charAt(mark.endIndex))) throw new Unreadable('unsupported');
    const bodyStart = this.source.indexOf('\n', mark.endIndex) + 1;
    const body = this.heredocBody(node, mark, end, bodyStart, operator.type === '<<-');
    passIn(draft, this.heredocText(body.text, bodyStart, body.node, /['"\\]/.test(mark.text)));

    let joiner = false;
    for (const child of node.children) {
      if (['<<', '<<-', 'file_descriptor', 'heredoc_start', 'heredoc_body', 'heredoc_end'].includes(child.type)) continue;
      // Text that crosses the line break, such as an open quote: the shells disagree about where the body starts.
      if (child.endIndex >= bodyStart) throw new Unreadable('unsupported');
      if (child.type === '&&' || child.type === '||') joiner = true;
      else if (joiner) {
        draft.after.push(() => {
          this.either(child);
        });
      } else if (child.type === 'pipeline') {
        // In `cat <<EOF | cd d && a`, bash runs the piped `cd` in a copy of the shell and zsh
        // does not. With a `cd` anywhere in here, we no longer know the folder.
        draft.after.push(() => {
          const { moves } = this;
          this.pipeline(child.children, [], true);
          if (this.moves > moves) this.doubt = true;
        });
      } else if (child.type === 'file_redirect' || child.type === 'herestring_redirect') this.takeTail([child], draft);
      else draft.words.push(this.word([child]));
    }
  }

  /** The grammar loses which command the `&&` after a heredoc waits for, so both outcomes count. */
  private either(node: Node): void {
    if (node.type === 'list') {
      for (const child of node.children) if (child.type !== '&&' && child.type !== '||') this.either(child);
      return;
    }
    const before = union(this.state.ok, this.state.fail);
    this.state = { ...this.state, here: before };
    this.statement(node);
    const after = union(before, this.state.ok, this.state.fail);
    // A `cd` deeper inside may or may not have run before the words after it.
    if (node.type !== 'command' && after.length > before.length) this.doubt = true;
    this.settle(after);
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
    if (quoted) return this.known(text);
    const pieces = new Map((node?.children ?? []).filter((child) => child.type !== 'heredoc_content').map((child) => [child.startIndex - start, child]));
    let out = '';
    for (let i = 0; i < text.length; i += 1) {
      const piece = pieces.get(i);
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
        out += builder.finish(this.state.home);
        i = piece.endIndex - start - 1;
      } else if (HIDDEN.test(text.slice(i, i + 2)) && char === '$') {
        throw new Unreadable('unsupported');
      } else out += char;
    }
    return this.known(out);
  }

  // ---- Words -------------------------------------------------------------

  private word(pieces: Node[]): string {
    const builder = new WordBuilder();
    this.pieces(pieces, builder);
    return this.known(builder.finish(this.state.home));
  }

  /** Remember text with code in it, in case the line does arithmetic. */
  private known(text: string): string {
    if (quotesCode(text)) this.quoted.add(text);
    return text;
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
      case 'command_substitution': {
        const before = this.found.commands.length;
        this.substitution(node, quoted);
        const text = quoted ? this.catText(node) : null;
        if (text === null) builder.unknown();
        else {
          // This `cat` only quotes text, so it is not a command to judge.
          this.found.commands.length = before;
          builder.add(text, true);
        }
        return;
      }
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
    if (name?.text === 'HOME') builder.variable(this.state.home, quoted);
    else if (name?.text === 'PWD') builder.variable(this.state.here.length === 1 ? (this.state.here[0] ?? UNKNOWN) : UNKNOWN, quoted);
    else builder.unknown();
  }

  // ---- Commands inside words ---------------------------------------------

  private unknown(node: Node, builder: WordBuilder): void {
    this.inside(node, false);
    builder.unknown();
  }

  /** Walk every command inside a piece whose own value we do not need. `sum`: the shell does arithmetic with it. */
  private nested(node: Node, sum = false): void {
    if (['command_substitution', 'process_substitution', 'string', 'raw_string', 'ansi_c_string'].includes(node.type)) {
      const builder = new WordBuilder();
      this.piece(node, builder, false);
      // `((a['$(cmd)']))` runs cmd.
      if (sum) this.index(builder.finish(this.state.home), true);
    } else if (node.childCount > 0) {
      this.inside(node, sum);
    } else if (node.isNamed && HIDDEN.test(node.text)) throw new Unreadable('unsupported');
  }

  private inside(node: Node, sum: boolean): void {
    let math = sum || node.type === 'arithmetic_expansion' || (node.type === 'subscript' && !/\[\d+\]$/.test(node.text));
    for (const child of node.children) {
      if (node.type === 'expansion' && child.type === ':') math = true; // `${a:x}` cuts at the number x
      if (math) this.sums = true;
      this.nested(child, math);
    }
  }

  /**
   * `"$(cat <<'EOF' … EOF)"` is how Claude Code writes commit messages, and its
   * text is all there. Anything but a plain `cat` with one heredoc is null.
   */
  private catText(node: Node): string | null {
    const [open, statement, close] = node.children;
    if (open?.type !== '$(' || statement?.type !== 'redirected_statement' || close?.type !== ')' || node.childCount !== 3) return null;
    const [body, heredoc] = statement.children;
    if (body?.text !== 'cat' || heredoc?.type !== 'heredoc_redirect' || statement.childCount !== 2) return null;
    const plain = ['<<', '<<-', 'heredoc_start', 'heredoc_body', 'heredoc_end'];
    const mark = heredoc.children.find((child) => child.type === 'heredoc_start');
    if (mark === undefined || heredoc.children.some((child) => !plain.includes(child.type))) return null;
    const start = this.source.indexOf('\n', mark.endIndex) + 1;
    // The end was checked when the heredoc was read, just before this.
    const end = heredoc.endIndex;
    let text = this.source.slice(start, this.source.lastIndexOf('\n', end - 1) + 1);
    if (!/['"\\]/.test(mark.text) && /[$`\\]/.test(text)) return null;
    if (heredoc.children[0]?.type === '<<-') text = text.replace(/^\t+/gm, '');
    if (this.state.shell === 'bash' && !oldBashReads(text)) return null;
    this.catRead = true;
    return text.replace(/\n+$/, '');
  }

  private substitution(node: Node, quoted: boolean): void {
    this.isolated(() => {
      this.substituted(node, quoted);
    });
  }

  private substituted(node: Node, quoted: boolean): void {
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

/** Is the next word still at the start of a command? `time` and `!` leave us there: `time else`. */
function startsCommand(words: string[], next: string): boolean {
  if (words.length === 0) return true;
  return next !== '!' && words[0] === 'time' && words.slice(1).every((word) => word === '!' || word === 'time' || word.startsWith('-'));
}

function newDraft(): Draft {
  return { assign: [], words: [], bashOnly: new Set(), stdin: null, after: [] };
}

/** Two inputs for one command: bash takes the last, zsh joins them. */
function passIn(draft: Draft, text: string): void {
  draft.stdin = draft.stdin === null ? text : UNKNOWN;
}

function union(...folders: string[][]): string[] {
  return [...new Set(folders.flat())];
}

/**
 * macOS's bash 3.2 looks for the `)` of `$(…)` without knowing about heredocs, so
 * an unmatched `)` or quote in the text ends it early. True only if that cannot happen.
 */
function oldBashReads(text: string): boolean {
  if (/[\\`]|\$['"{]/.test(text)) return false;
  // It takes `# …` as a comment and skips the brackets and quotes in it.
  if (/(^|\s)#.*[()'"]/m.test(text)) return false;
  let depth = 0;
  let quote = '';
  for (const char of text) {
    if (quote !== '') {
      if (char === quote) quote = '';
      else if ('()\'"'.includes(char)) return false;
    } else if (char === "'" || char === '"') quote = char;
    else if (char === '(') depth += 1;
    else if (char === ')' && --depth < 0) return false;
  }
  return depth === 0 && quote === '';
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
