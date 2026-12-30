import { Language, Parser } from 'web-tree-sitter';
import { beforeAll, describe, expect, it } from 'vitest';
import { KNOWN_TYPES, readTree } from '../src/bash/tree.js';
import { grammarFiles } from './grammar.js';

let parser: Parser;
let language: Language;

beforeAll(async () => {
  const files = grammarFiles();
  await Parser.init({ wasmBinary: files.runtime });
  language = await Language.load(files.grammar);
  parser = new Parser();
  parser.setLanguage(language);
});

describe('the list of known syntax', () => {
  it('a kind of syntax that is not on the list denies, wherever it sits', () => {
    const lines = ['a && b', 'a | b', '(a)', '{ a; }', 'for i in a; do b; done', 'a > b', 'x=$(a)', 'cat <(a)', 'a <<E\nb\nE'];
    for (const line of lines) {
      const { tree } = readTree(parser, line);
      const types = new Set(tree.rootNode.descendantsOfType([...KNOWN_TYPES]).map((node) => node.type));
      tree.delete();
      // A heredoc's inner pieces are read as text later, so they are not checked here.
      for (const type of types) {
        if (type === 'heredoc_content') continue;
        const known = new Set(KNOWN_TYPES);
        known.delete(type);
        expect(() => readTree(parser, line, known), `${line} without ${type}`).toThrow('unsupported');
      }
    }
  });

  it('names only kinds the grammar has, so a rename in an update is noticed', () => {
    const named = new Set<string>();
    for (let id = 0; id < language.nodeTypeCount; id += 1) {
      const name = language.nodeTypeForId(id);
      if (name !== null && language.nodeTypeIsNamed(id)) named.add(name);
    }
    expect([...KNOWN_TYPES].filter((type) => !named.has(type))).toEqual([]);
  });
});
