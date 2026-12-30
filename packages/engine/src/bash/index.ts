// The Bash parser: one command line in, the commands and files inside it out.
// Its own entry point (`@agent-checkpost/engine/bash`), so a call that is not
// Bash never loads it. The caller reads the two WASM files and passes them in:
// this code has no file, network or clock access.
import { Language, Parser } from 'web-tree-sitter';
import { normalizeFolder } from '../paths.js';
import type { BashCall } from '../schema.js';
import { Unreadable, toWord } from './words.js';
import { Walker, type Start } from './walk.js';

export type GrammarFiles = {
  /** `web-tree-sitter.wasm`, from the `web-tree-sitter` package. */
  runtime: Uint8Array;
  /** `tree-sitter-bash.wasm`, shipped with the engine. */
  grammar: Uint8Array;
};

export type BashParser = {
  /**
   * Find every command and file in a line. Never throws: a line it cannot read
   * comes back with `problem` set, and `decide` denies it.
   * `shell` is the shell that will run the line. If you do not know, pass `bash`.
   */
  parse(line: string, start: Start): BashCall;
};

/** Load the parser. Rejects if a file is missing or damaged: the caller must then deny. */
export async function createBashParser(files: GrammarFiles): Promise<BashParser> {
  await Parser.init({ wasmBinary: files.runtime });
  const parser = new Parser();
  parser.setLanguage(await Language.load(files.grammar));
  return { parse: (line, start) => parse(parser, line, start) };
}

function parse(parser: Parser, line: string, { cwd, home, shell }: Start): BashCall {
  const refuse = (problem: NonNullable<BashCall['problem']>): BashCall => ({ kind: 'bash', commands: [], files: [], problem });
  try {
    if (!cwd.startsWith('/') || !home.startsWith('/')) return refuse('unsupported');
    const walker = new Walker(parser, { cwd: normalizeFolder(cwd), home: normalizeFolder(home), shell });
    walker.read(line);
    return {
      kind: 'bash',
      commands: walker.found.commands.map(({ forms }) => ({
        forms: forms.map(({ assign, words }) => ({ assign: assign.map(toWord), words: words.map(toWord) })),
      })),
      files: walker.found.files.map(({ access, path, from }) => ({ access, path: toWord(path), from })),
    };
  } catch (error) {
    if (error instanceof Unreadable) return refuse(error.problem);
    // A crash in the library, or a stack overflow. The limits in walk.ts are there to stop a line long before that.
    return refuse(error instanceof RangeError ? 'too-deep' : 'syntax');
  }
}

export type { Start };
