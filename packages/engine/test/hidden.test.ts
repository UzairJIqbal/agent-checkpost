import { describe, expect, it } from 'vitest';
import { answer, parse } from './helpers.js';

const ALLOW = ['allow Bash'];
const DENY = ['deny! Bash rm *', 'allow Bash'];

/** The line never passes on a broad allow, and a deny on the hidden command applies. */
function hides(line: string): void {
  expect(answer(line, ALLOW)).toBe('ask');
  expect(answer(line, DENY)).toBe('deny');
}

// The shell expands an array index a second time, so `$( )` in it runs even from single quotes.
describe('code hidden in an array index', () => {
  it.each([
    "printf -v 'a[$(rm x)]' y", "printf -v'a[$(rm x)]' y", "print -v 'a[$(rm x)]' y", "let 'a[$(rm x)]'=1", "let 'a[$(rm x)]'", "test -v 'a[$(rm x)]'", "[ -v 'a[$(rm x)]' ]", "[[ -v 'a[$(rm x)]' ]]", "[[ 'a[$(rm x)]' -eq 0 ]]",
    "[[ 0 -lt 'a[$(rm x)]' && a == b ]]", "[[ ! 'a[$(rm x)]' -ge 1 ]]", "read 'a[$(rm x)]' <<< 1", "read -r 'a[$(rm x)]'", "declare 'a[$(rm x)]'=1", "declare 'a[$(rm x)]'", "declare -i x='a[$(rm x)]'", "declare -i 'x=a[$(rm x)]'",
    "typeset 'a[$(rm x)]'=1", "export 'a[$(rm x)]'", "local 'a[$(rm x)]'=1", "readonly 'a[$(rm x)]'=1", "integer x='a[$(rm x)]'", "unset 'a[$(rm x)]'", "mapfile 'a[$(rm x)]'", "readarray -t 'a[$(rm x)]'",
    "getopts x 'a[$(rm x)]' -x", "wait -p 'a[$(rm x)]'", "wait -n -p 'a[$(rm x)]'", "let 'a[`rm x`]'", "let 'a[<(rm x)]'", 'let "a[\\$(rm x)]"', `let "a['\\$(rm x)']"`, "let 'a[\\$(rm x)]'", "let $'a[$(rm x)]'", "(('a[$(rm x)]'))",
    "echo $(('a[$(rm x)]'))", "((a['$(rm x)']))", "echo $((a['$(rm x)']))", "a['$(rm x)']=1", "echo ${a['$(rm x)']}", '(("a[\\$(rm x)]"))', "command let 'a[$(rm x)]'", "builtin printf -v 'a[$(rm x)]' y", "sudo read 'a[$(rm x)]'",
    `bash -c "let 'a[\\$(rm x)]'"`,
  ])('in a name: %s', hides);

  // Here the name is only text at first, and arithmetic later reads it as a name.
  it.each([
    "x='a[$(rm x)]'; ((x))", "x='a[$(rm x)]'; echo $((x))", "x='a[$(rm x)]'; let x", "x='a[$(rm x)]'; [[ x -eq 0 ]]", "x='a[$(rm x)]'; declare -i y=x", "x='a[$(rm x)]'; a[x]=1", "x='a[$(rm x)]'; echo ${a[x]}",
    "x='a[$(rm x)]'; read 'a[x]'", "x='a[$(rm x)]'; unset 'a[x]'", "x=('a[$(rm x)]'); ((x))", "set -- 'a[$(rm x)]'; (($1))", "f() { (($1)); }; f 'a[$(rm x)]'", "echo 'a[$(rm x)]' | { read x; ((x)); }",
    "echo 'a[$(rm x)]' | while read x; do ((x)); done", "for x in 'a[$(rm x)]'; do ((x)); done", "read x <<'E'\na[$(rm x)]\nE\n((x))", "export x='a[$(rm x)]'; bash -c '((x))'", "x='$(rm x)'; ((a[$x]))",
    "x='a['; x+='$(rm x)]'; ((x))", "((x)); x='a[$(rm x)]'", "printf -v x '%s' 'a[$(rm x)]'; ((x))", "y=1; for ((i=x;i<1;i++)); do x='a[$(rm x)]'; done",
  ])('through a variable: %s', hides);

  it.each([
    "echo 'a[$(rm x)]'", "printf '%s' 'a[$(rm x)]'", "x='a[$(rm x)]'", "export x='a[$(rm x)]'", "[[ -n 'a[$(rm x)]' ]]", "[[ a == 'a[$(rm x)]' ]]", '((i++))', '[[ 3 -eq 3 ]]', '[[ x -eq 0 ]]', "unset 'a[1]'", 'unset x',
    "let 'x=(1+2)*3'", "let 'x=1<(2+3)'", 'let i++', 'read -r name', 'declare -i n=3', 'declare -A m', 'local x=1', 'test -f a', '[ -f a ]', '[ 1 -eq 1 ]', 'a[1]=x', "printf -v x '%s' y", 'wait', 'wait 12', 'getopts ab: o',
    'for ((i=0;i<3;i++)); do echo hi; done', "git commit -m 'use `rm x` and $(rm x) [y]'", "grep -E '[a]$(b)' f", '((i++)); echo it', "read -p 'ok [y/n]' x", 'typeset -f', "awk 'a[$(1)]' f", "jq '.a[`x`]' f",
  ])('look-alike: %s', (line) => {
    expect(answer(line, ALLOW)).toBe('allow');
    expect(answer(line, DENY)).toBe('allow');
  });

  it('prose we cannot read as code only asks', () => {
    expect(answer("((i++)); git commit -m 'it is a ` tick'", ALLOW)).toBe('ask');
    expect(answer("((i++)); echo 'cost $( open'", ALLOW)).toBe('ask');
  });

  it('a line full of quoted code still gets an answer', () => {
    const line = `((i++)); echo ${Array.from({ length: 5000 }, (_, i) => `'$(a${String(i)})'`).join(' ')}`;
    expect(answer(line, ALLOW)).toBe('ask');
  });

  // One row of 99,000 characters took 22 seconds. Counted per row, so long text with line breaks is still read.
  it('quoted code in one very long row is not read', () => {
    const row = '$(a) '.repeat(500);
    expect(parse(`ENV='${row}' ls`).problem).toBe('too-long');
    expect(parse(`let 'x[${row}]'`).problem).toBe('too-long');
    expect(answer(`((i++)); echo '${row}'`, ALLOW)).toBe('ask');
    hides(`ENV='${'$(a) b\n'.repeat(500)}$(rm x)' ls`);
  });
});

describe('variables and git settings that run code', () => {
  it.each([
    "PS4='$(rm x)'; set -x; true", "PS4+='$(rm x)' bash -xc true", "env PS4='$(rm x)' bash -xc true", "export BASH_ENV='$(rm x)'", "ENV='`rm x`' sh -i", "PAGER='rm x' git log", 'export PAGER="rm x"', "EDITOR='rm x' git commit",
    "GIT_PAGER='rm x' && git log", "GIT_SSH_COMMAND='rm x' git fetch", "LESSOPEN='|rm %s' less a", "LESSOPEN='||-rm %s' less a", "PROMPT_COMMAND='rm x'", "PROMPT_COMMAND+='; rm x'", "PROMPT_COMMAND[0]='rm x'",
    "declare -x GIT_EDITOR='rm x'", "typeset PAGER='rm x'", "readonly PAGER='rm x'", "command export PAGER='rm x'", "sudo PAGER='rm x' git log", "for EDITOR in 'rm x'; do git commit; done", "read EDITOR <<< 'rm x'",
    "printf -v PAGER 'rm x'", "printf -vPAGER 'rm x'", `bash -c "PAGER='rm x' git log"`, "git -c alias.x='!rm x' x", "git -c core.pager='rm x' log", "git -c Core.SSHCommand='rm x' fetch", "git -c core.editor='rm x' commit",
    "git -C a -c user.name=b -c core.editor='rm x' commit", "sudo git -c alias.x='!rm x' x",
  ])('%s', hides);

  it.each([
    'PAGER=cat git log', 'ENV=production npm start', 'EDITOR=$X git commit', 'PAGER= git log', "PS4='+ ' bash -x a.sh", "PS4='+ ${BASH_SOURCE}:${LINENO}: ${FUNCNAME[0]:+${FUNCNAME[0]}(): }' bash -x a.sh", 'getopts a PAGER',
    'mapfile PAGER', 'git -c core.pager=cat log', 'git -c alias.st=status st', 'git --config-env=core.pager=P log', 'git --config-env core.pager=P log',
  ])('asks: %s', (line) => {
    expect(answer(line, ALLOW)).toBe('ask');
  });

  // Each level is read twice, so five levels took 17 seconds.
  it('a pager inside a pager stops at a total length', () => {
    const quote = (text: string): string => `"${text.replace(/[\\"]/g, '\\$&')}"`;
    const nest = (levels: number, tail: string): string => (levels === 0 ? tail : `PAGER=${quote(nest(levels - 1, tail))}`);
    hides(nest(3, 'rm x'));
    expect(parse(nest(5, 'a;'.repeat(20_000))).problem).toBe('too-long');
    expect(parse(`bash -c "bash -c 'echo ${'a '.repeat(45_000)}'"`).problem).toBeUndefined();
  });

  it('a git alias runs git with its own words', () => {
    expect(answer("git -c alias.p='push -f' p", ['deny! Bash git push -f*', 'allow Bash'])).toBe('deny');
    expect(answer("git -c alias.p='push -f' p", ['deny! Bash push *', 'allow Bash'])).toBe('ask');
  });

  it.each([
    'git -c user.name=x commit -m "x"', 'git -c core.autocrlf=false status', 'git commit -m "core.pager=rm x"', 'git -p log', "printf '%s' PAGER", "printf 'EDITOR=vim\\n'", 'echo PAGER=cat', 'unset PAGER', 'export PAGER',
    "MYPAGER='rm x' ls", 'read NAME', 'python3 a.py --PAGER=x',
  ])('look-alike: %s', (line) => {
    expect(answer(line, ALLOW)).toBe('allow');
    expect(answer(line, DENY)).toBe('allow');
  });
});
