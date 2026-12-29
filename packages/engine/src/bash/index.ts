// The Bash parser: one command line in, the commands and files inside it out.
// Its own entry point (`@agent-checkpost/engine/bash`), so a call that is not
// Bash never loads it. The caller reads the two WASM files and passes them in:
// this code has no file, network or clock access.
import { Language, Parser } from 'web-tree-sitter';

export type GrammarFiles = {
  /** `web-tree-sitter.wasm`, from the `web-tree-sitter` package. */
  runtime: Uint8Array;
  /** `tree-sitter-bash.wasm`, shipped with the engine. */
  grammar: Uint8Array;
};

/** Load the parser library. Throws if a file is missing or damaged: the caller must then deny. */
export async function loadGrammar(files: GrammarFiles): Promise<Parser> {
  await Parser.init({ wasmBinary: files.runtime });
  const parser = new Parser();
  parser.setLanguage(await Language.load(files.grammar));
  return parser;
}
