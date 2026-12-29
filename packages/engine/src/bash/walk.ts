// Walks the syntax tree and collects what the engine must judge.
import type { Node, Parser } from 'web-tree-sitter';
import { readTree } from './tree.js';
import { decodeAnsi, Unreadable, WordBuilder } from './words.js';

/** A command form while we work on it: plain text with UNKNOWN characters. */
export type TextForm = { assign: string[]; words: string[] };
export type Found = { commands: { forms: TextForm[] }[] };

export type Start = { cwd: string; home: string; shell: 'zsh' | 'bash' };

export class Walker {
  readonly found: Found = { commands: [] };

  constructor(
    private readonly parser: Parser,
    private readonly start: Start,
  ) {}

  line(text: string): void {
    const tree = readTree(this.parser, text);
    try {
      this.statements(tree.rootNode.children);
    } finally {
      tree.delete();
    }
  }

  // ---- Statements --------------------------------------------------------

  private statements(nodes: Node[]): void {
    for (const node of nodes) this.statement(node);
  }

  private statement(node: Node): void {
    switch (node.type) {
      case 'comment':
      case ';':
      case '\n':
        return;
      case 'command':
        this.command(node);
        return;
      default:
        throw new Unreadable('unsupported');
    }
  }

  private command(node: Node): void {
    const form: TextForm = { assign: [], words: [] };
    let group: Node[] = [];
    const flush = (): void => {
      if (group.length > 0) form.words.push(this.word(group));
      group = [];
    };
    for (const child of node.children) {
      // Pieces that touch are one word to the shell, even where the grammar makes two (`$"hi"`).
      if (group.at(-1)?.endIndex !== child.startIndex) flush();
      if (child.type === 'variable_assignment') form.assign.push(this.assignment(child));
      else group.push(child);
    }
    flush();
    this.found.commands.push({ forms: [form] });
  }

  private assignment(node: Node): string {
    const [name, operator, value] = node.children;
    if (name?.type !== 'variable_name' || operator === undefined) throw new Unreadable('unsupported');
    return name.text + operator.text + (value === undefined ? '' : this.word([value]));
  }

  // ---- Words -------------------------------------------------------------

  private word(pieces: Node[]): string {
    const builder = new WordBuilder();
    this.pieces(pieces, builder);
    return builder.finish(this.start.home);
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
        builder.bare(node.text);
        return;
      case 'number':
        if (node.childCount > 0) builder.unknown();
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
      case 'translated_string': // `$"hi"`: bash translates it, zsh keeps the `$`
      case 'brace_expression': // `{1..3}`: several words
        builder.unknown();
        return;
      case 'simple_expansion':
        this.variable(node.children[1], builder, quoted);
        return;
      case 'expansion': {
        const name = node.children[1];
        if (node.childCount === 3 && name?.type === 'variable_name') this.variable(name, builder, quoted);
        else builder.unknown();
        return;
      }
      case 'arithmetic_expansion':
        builder.unknown();
        return;
      case '$':
        builder.add('$', true);
        return;
      default:
        throw new Unreadable('unsupported');
    }
  }

  private pieces(pieces: Node[], builder: WordBuilder): void {
    pieces.forEach((piece, index) => {
      const next = pieces[index + 1];
      if (next !== undefined && next.startIndex !== piece.endIndex) throw new Unreadable('unsupported');
      if (piece.type === '$' && (next?.type === 'string' || next?.type === 'raw_string')) builder.unknown(); // `$"hi"`
      else this.piece(piece, builder, false);
    });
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
}

