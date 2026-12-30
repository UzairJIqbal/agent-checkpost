import { describe, expect, it } from 'vitest';
import { commands, redirects, forms, parse } from './helpers.js';

const refused = (line: string): string | undefined => parse(line).problem;

describe('splitting a line', () => {
  it.each<[string, string[]]>([
    ['a && b || c; d | e & f\ng', ['a', 'b', 'c', 'd', 'e', 'f', 'g']],
    ['a |& b', ['a', 'b']],
    ['! a | b', ['a', 'b']],
    ['(a; b) && { c; d; }', ['a', 'b', 'c', 'd']],
    ['echo $(rm x) `rm y` "$(rm z)"', ['rm|x', 'rm|y', 'rm|z', 'echo|¿|¿|¿']],
    ['cat <(rm x) > >(rm y)', ['rm|x', 'rm|y', 'cat|¿']],
    ['if a; then b; elif c; then d; else e; fi', ['a', 'b', 'c', 'd', 'e']],
    ['while a; do b; done; until c; do d; done', ['a', 'b', 'c', 'd']],
    ['for i in x $(rm y); do a; done', ['rm|y', 'i=x', 'i=¿', 'a']],
    ['for PATH in /tmp/evil; do git status; done', ['PATH=/tmp/evil', 'git|status']],
    ['for ((i=0; i<$(rm x); i++)); do a; done', ['rm|x', 'let|¿', 'a']],
    ['case $(rm x) in `rm y`|c) a;; *) b;; esac', ['rm|x', 'rm|y', 'a', 'b']],
    ['f() { rm x; }; function g { rm y; } > z', ['rm|x', 'rm|y']],
    ['time (rm x)', ['rm|x', 'time']],
    ['X=1; X=$(rm x) Y=2; x[$(rm y)]=1; z=(a $(rm z))', ['X=1', 'rm|x', 'X=¿|Y=2', 'rm|y', '¿=1', 'rm|z', 'z=(a ¿)']],
    ['export A=1 B; unset C; export D=$(rm x)', ['export|A=1|B', 'unset|C', 'rm|x', 'export|D=¿']],
    ['(( i++ ))', ['let|i++']],
    ['[[ -n $a && x =~ ^[0-9]+$ ]]', ['[[|-n|¿|&&|x|=~|¿|]]']],
    ['[[ $(rm x) == *.ts ]]', ['rm|x', '[[|¿|==|¿.ts|]]']],
    ['[ -f x ] && a', ['[|-f|x|]', 'a']],
    ['echo "${X:-$(rm x)}" $((1+$(rm y))) {a,$(rm z)}', ['rm|x', 'rm|y', 'rm|z', 'echo|¿|¿|¿']],
  ])('%s', (line, expected) => {
    expect(commands(line)).toEqual(expected);
  });

  it('the same characters in quotes split nothing', () => {
    expect(commands(`echo "a && b; (c) | d" 'e $(f) \`g\`' # rm x`)).toEqual(['echo|a && b; (c) | d|e $(f) `g`']);
  });
});

describe('ways around it: where the grammar and the shell disagree', () => {
  it('rm >x -rf ~: words after a redirect belong to the command', () => {
    expect(commands('rm >x -rf ~')).toEqual(['rm|-rf|/Users/dev']);
    expect(commands('rm 2>&1 -rf ~')).toEqual(['rm|-rf|/Users/dev']);
    expect(commands('>x rm -rf ~')).toEqual(['rm|-rf|/Users/dev']);
    expect(redirects('rm >x -rf ~')).toEqual(['Write /Users/dev/app/x']);
    expect(commands('echo ">x -rf ~"')).toEqual(['echo|>x -rf ~']);
  });

  it('echo x >! .env: zsh writes .env, bash writes !', () => {
    expect(redirects('echo x >! .env')).toEqual(['Write /Users/dev/app/!', 'Write /Users/dev/app/.env']);
    expect(redirects('echo x >!.env')).toEqual(['Write /Users/dev/app/!.env', 'Write /Users/dev/app/.env']);
    expect(forms('rm >! x -rf ~')).toEqual([['rm|x|-rf|/Users/dev', 'rm|-rf|/Users/dev']]);
    expect(redirects('echo "x >! .env"')).toEqual([]);
  });

  it('cat <<EOF | rm x: the next command sits inside the heredoc', () => {
    expect(commands('cat <<EOF | rm x\nhi\nEOF')).toEqual(['cat', 'rm|x']);
    expect(commands('cat <<EOF && rm x || b\nhi\nEOF\nls')).toEqual(['cat', 'rm|x', 'b', 'ls']);
    expect(commands('cat <<EOF | a | rm x && c\nhi\nEOF')).toEqual(['cat', 'a', 'rm|x', 'c']);
    expect(commands('rm <<EOF -rf ~\nhi\nEOF')).toEqual(['rm|-rf|/Users/dev']);
    expect(commands('cat <<EOF\n| rm x\nEOF')).toEqual(['cat']);
  });

  it('a heredoc end with something after it is not the end', () => {
    expect(refused('cat <<EOF\nhi\nEOF \nrm x\nEOF')).toBe('unsupported');
    expect(refused('cat <<EOF\nhi\nEOF && ls\nEOF')).toBe('unsupported');
    expect(refused('cat <<EOF\nhi\n EOF\nEOF')).toBe('unsupported');
    expect(refused('cat <<EOF\nan EOF\nEOF')).toBeUndefined();
    expect(refused('cat <<-EOF\n\thi\n\tEOF\nls')).toBeUndefined();
  });

  it('a heredoc before other redirects and a pipe', () => {
    expect(commands("python3 - <<'EOF' 2>&1 | rm x\nhi\nEOF")).toEqual(['python3|-', 'rm|x']);
    expect(redirects("python3 - <<'EOF' 2>&1 >f | rm x\nhi\nEOF")).toEqual(['Write /Users/dev/app/f']);
    expect(refused("echo \"cat <<'EOF' 2>&1 | rm x\nhi\nEOF")).toBe('syntax');
  });

  it('a lone - before a heredoc, which the grammar drops', () => {
    expect(commands('git commit -F - <<EOF && b\nhi\nEOF')).toEqual(['git|commit|-F|-', 'b']);
    expect(commands('a | cat - 2>&1 <<EOF\nhi\nEOF')).toEqual(['a', 'cat|-']);
    expect(commands('cat - a -')).toEqual(['cat|-|a|-']);
  });

  it('nested backticks are read again', () => {
    expect(commands('echo `echo \\`rm x\\``')).toEqual(['rm|x', 'echo|¿', 'echo|¿']);
    expect(commands('echo "`echo \\"a b\\"`"')).toEqual(['echo|a b', 'echo|¿']);
    expect(commands("echo '`rm x`' \\`")).toEqual(['echo|`rm x`|`']);
  });

  it('backticks the grammar reads as plain text', () => {
    expect(commands('cat <<EOF\na `rm x` $(rm y)\nEOF')).toEqual(['rm|x', 'rm|y', 'cat']);
    expect(commands("cat <<'EOF'\na `rm x` $(rm y)\nEOF")).toEqual(['cat']);
    expect(commands('cat <<EOF\na \\`rm x\\` \\$(rm y)\nEOF')).toEqual(['cat']);
    expect(refused('echo ${X%`rm x`}')).toBe('unsupported');
    expect(refused('echo "${X:-`rm x`}"')).toBe('unsupported');
  });

  it('$(<.env) and < .env read a file with no command', () => {
    expect(redirects('echo $(<.env)')).toEqual(['Read /Users/dev/app/.env']);
    expect(redirects('< .env')).toEqual(['Read /Users/dev/app/.env']);
    expect(redirects('echo "<.env"')).toEqual([]);
  });

  it('[ a > b ] writes a file; [[ a > b ]] compares', () => {
    expect(redirects('[ a > .env ]')).toEqual(['Write /Users/dev/app/.env']);
    expect(redirects('[[ a > .env ]]')).toEqual([]);
  });
});

describe('redirects', () => {
  it.each<[string, string[]]>([
    ['a > f', ['Write /Users/dev/app/f']],
    ['a >> /f', ['Write /f']],
    ['a >| ~/f', ['Write /Users/dev/f']],
    ['a &> f', ['Write /Users/dev/app/f']],
    ['a &>> f', ['Write /Users/dev/app/f']],
    ['a >& f', ['Write /Users/dev/app/f']],
    ['a 2> "f g"', ['Write /Users/dev/app/f g']],
    ['a < f > g', ['Read /Users/dev/app/f', 'Write /Users/dev/app/g']],
    ['a > $X/.env', ['Write ¿/.env']],
    ['a >&$X', ['Write ¿']],
    ['a 2>&1 1>&2 3>&- <&3 2>/dev/null', []],
    ['{ a; }>f', ['Write /Users/dev/app/f']],
    ['a x2>f', ['Write /Users/dev/app/f']],
    ['a ${X}>f', ['Write /Users/dev/app/f']],
    ['{ a; } > f', ['Write /Users/dev/app/f']],
    ['while a; do b; done < f', ['Read /Users/dev/app/f']],
    ['cat <<EOF > f\nhi\nEOF', ['Write /Users/dev/app/f']],
  ])('%s', (line, expected) => {
    expect(redirects(line)).toEqual(expected);
  });
});

describe('syntax that would hide a command is refused', () => {
  it.each([
    '! { rm x; }',
    'time { rm x; }',
    '{ echo x } always { rm y }',
    '{ echo x } rm y; }',
    'rm -rf ~ {fd}> f',
    'rm -rf ~ {fd}>f',
    'cat *(e:rm:)',
    'cat =(rm x)',
    'if true; then',
    'cat <<A <<B\n1\nA\n2\nB',
  ])('%s', (line) => {
    expect(refused(line)).toBeDefined();
  });

  it('look-alikes that are fine', () => {
    expect(commands('find . -exec ls {} +; git stash pop stash@{0}; echo "{ a }"')).toEqual([
      'find|.|-exec|ls|{}|+',
      'ls|¿',
      'git|stash|pop|stash@{0}',
      'echo|{ a }',
    ]);
  });
});

it('nesting deeper than 8 is refused', () => {
  const nest = (depth: number): string => {
    let line = 'rm x';
    for (let i = 0; i < depth; i += 1) line = 'echo `' + line.replace(/[\\`$]/g, '\\$&') + '`';
    return line;
  };
  expect(refused(nest(3))).toBeUndefined();
  expect(refused(nest(9))).toBe('too-deep');
});

describe('misreadings that random lines found', () => {
  it.each([
    '[[a > f ]]', '[[ a]]', "sh <<'EOF'}\nls\nEOF}", 'echo >&-2', 'cp a -2>&1f', 'echo >&2\\a', '>! f ls', 'echo {a>b}', '[ a\nls\n]', 'time else', 'time ! {', `echo >&2"'a"`,
  ])('denied: %s', (line) => {
    expect(parse(line).problem).toBeDefined();
  });

  it.each(['[[ a > f ]]', '[[ (a) ]]', "cat <<'EOF'\nls\nEOF", 'echo >&-', 'echo a >&2', 'echo >! f', 'echo {a,b}>c', 'echo a > {b,c}', 'echo a > ${X}', '[ a \\\n = b ]', 'echo time else', 'time ls else', 'echo >&"a"'])('look-alike: %s', (line) => {
    expect(parse(line).problem).toBeUndefined();
  });

  it('`>&2-` writes a file named `2-` in zsh', () => {
    expect(redirects('echo a >&2-')).toEqual(['Write /Users/dev/app/2-']);
    expect(redirects('echo a >&2')).toEqual([]);
  });
});
