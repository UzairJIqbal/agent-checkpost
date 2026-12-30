// One shell word: from the text as typed to the text the program receives.
// Quotes are removed, `~` is expanded, and every piece the shell works out only
// when the line runs becomes the UNKNOWN character. Pure text in, text out.
import { UNKNOWN } from '../match.js';
import type { BashCall, Word } from '../schema.js';

/** Thrown when a line cannot be read with certainty. The parser turns it into `problem`, which denies. */
export class Unreadable extends Error {
  constructor(readonly problem: NonNullable<BashCall['problem']>) {
    super(problem);
  }
}

/** Text with UNKNOWN characters, as the pieces the engine receives. */
export function toWord(text: string): Word {
  return text.split(UNKNOWN).flatMap((piece, index) => {
    const known = piece === '' ? [] : [piece];
    return index === 0 ? known : [null, ...known];
  });
}

/**
 * Stands for UNKNOWN inside text that is parsed again, such as `bash -c "rm $X"`,
 * because the parser refuses NUL. A private-use letter: it has no meaning, and a
 * line that really contains it is only asked about.
 */
export const HOLE = '\uE000';

/** Characters that end a word when they are not quoted. The grammar should never leave one inside. */
const ENDS_WORD = /[\s;&|<>()'"`]/;

/** Collects a word piece by piece, remembering which characters were quoted. */
export class WordBuilder {
  private text = '';
  private quoted: boolean[] = [];
  /** Where the value of a known variable ends, and where it starts. */
  private readonly variables: { start: number; end: number }[] = [];

  add(text: string, quoted: boolean): void {
    this.text += text;
    for (let i = 0; i < text.length; i += 1) this.quoted.push(quoted);
  }

  unknown(): void {
    this.add(UNKNOWN, true);
  }

  /** The value of `$HOME` or `$PWD`. Unquoted, the shell would split it at a space. */
  variable(value: string, quoted: boolean): void {
    if (!quoted && /[\s*?[\]]/.test(value)) {
      this.unknown();
      return;
    }
    const start = this.text.length;
    this.add(value, true);
    this.variables.push({ start, end: this.text.length });
  }

  /** Text outside quotes. A backslash quotes the next character. */
  bare(text: string): void {
    for (let i = 0; i < text.length; i += 1) {
      const char = text.charAt(i);
      if (char === '\\') {
        i += 1;
        if (i >= text.length) throw new Unreadable('syntax');
        this.add(text.charAt(i), true);
      } else if (ENDS_WORD.test(char) || (char === '#' && this.text === '')) {
        throw new Unreadable('unsupported');
      } else {
        this.add(char, false);
      }
    }
  }

  /** Text inside double quotes, where a backslash is special only before `$`, backtick, `"` and itself. */
  double(text: string): void {
    for (let i = 0; i < text.length; i += 1) {
      const char = text.charAt(i);
      const next = text.charAt(i + 1);
      if (char === '\\' && next !== '' && '$`"\\'.includes(next)) {
        this.add(next, true);
        i += 1;
      } else if (char === '`' || char === '"') {
        throw new Unreadable('unsupported');
      } else {
        this.add(char, true);
      }
    }
  }

  /** The finished word. `home` is what `~` means here, or UNKNOWN. */
  finish(home: string): string {
    this.text = this.text.replaceAll(HOLE, UNKNOWN);
    const { text, quoted } = this;
    const bareAt = (index: number, char: string): boolean => text.charAt(index) === char && quoted[index] === false;

    // Each entry replaces the characters from `start` to `end`.
    const changes: { start: number; end: number; by: string }[] = [];

    // zsh reads `$PWD:h` and `$PWD[1]` as "a part of this value"; bash does not.
    for (const { start, end } of this.variables) {
      if (/^(:[a-zA-Z]|\[)/.test(text.slice(end, end + 2))) changes.push({ start, end, by: UNKNOWN });
    }

    // `~` at the start, and after `=` or `:` as in `--file=~/x`.
    for (let i = 0; i < text.length; i += 1) {
      if (!bareAt(i, '~')) continue;
      const first = i === 0;
      if (!first && !bareAt(i - 1, '=') && !bareAt(i - 1, ':')) continue;
      let end = i + 1;
      while (end < text.length && !bareAt(end, '/') && (first || !bareAt(end, ':'))) end += 1;
      if (end === i + 1) changes.push({ start: i, end, by: home });
      else if (first || bareAt(i - 1, '=')) {
        changes.push({ start: i, end, by: UNKNOWN }); // `~bob`, `~+`, `~"/x"`
        i = end - 1; // all of it is unknown now, so a `~` inside changes nothing
      }
    }

    // Globs, and braces that make several words: `*.ts`, `[a-z]`, `{a,b}`, `{1..3}`.
    const braces: { start: number; many: boolean }[] = [];
    let bracket = -1;
    for (let i = 0; i < text.length; i += 1) {
      if (quoted[i] !== false) continue;
      const char = text.charAt(i);
      const open = braces.at(-1);
      if (char === '*' || char === '?') changes.push({ start: i, end: i + 1, by: UNKNOWN });
      else if (char === '[' && bracket === -1) bracket = i;
      else if (char === ']' && bracket !== -1) {
        changes.push({ start: bracket, end: i + 1, by: UNKNOWN });
        bracket = -1;
      } else if (char === '{') braces.push({ start: i, many: false });
      else if (open !== undefined && (char === ',' || (char === '.' && bareAt(i + 1, '.')))) open.many = true;
      else if (open !== undefined && char === '}') {
        braces.pop();
        if (open.many) changes.push({ start: open.start, end: i + 1, by: UNKNOWN });
      }
    }

    changes.sort((a, b) => a.start - b.start || b.end - a.end);
    let out = '';
    let at = 0;
    for (const { start, end, by } of changes) {
      if (start < at) {
        // Two changes overlap: the wider one already made this part unknown.
        if (end > at) {
          out += UNKNOWN;
          at = end;
        }
        continue;
      }
      out += text.slice(at, start) + by;
      at = end;
    }
    return out + text.slice(at);
  }
}

const ESCAPES: Record<string, string> = {
  n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v',
  '\\': '\\', "'": "'", '"': '"', '?': '?',
};

/** The text between `$'` and `'`. An escape that zsh and bash 3.2 read differently is unknown. */
export function decodeAnsi(text: string): string {
  return text.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|[^])/g, (_, code: string) => {
    const named = ESCAPES[code];
    if (named !== undefined) return named;
    const value = /^x./.test(code) ? parseInt(code.slice(1), 16) : /^[0-7]/.test(code) ? parseInt(code, 8) : 0;
    return value > 0 && value < 0x80 ? String.fromCharCode(value) : UNKNOWN;
  });
}
