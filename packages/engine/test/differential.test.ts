// The real shells say what runs, and the parser must not have missed it.
// If a marker is printed or a file appears, a rule that denies exactly that must
// give deny or ask, never allow.
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { answer } from './helpers.js';
import { refuse, run, type Shell } from './shell.js';

const SHELLS: Shell[] = ['zsh', 'bash'];

/** Ways to run a command. `@` is the command, and must not stand inside quotes that would need escaping. */
const WAYS = [
  '@', 'true; @', 'true && @', 'false || @', 'true\n@', 'true & @', '! @', '(@)', '{ @; }', '@ | cat', '@ |& cat', 'true | @', '@ &\nwait', '@ # end', '# start\n@',
  'if true; then @; fi', 'if false; then true; else @; fi', 'if false; then true; elif @; then true; fi', 'while @; do break; done', 'until @; do break; done',
  'for i in 1; do @; done', 'for ((i=0;i<1;i++)); do @; done', 'case a in a) @;; esac', 'case a in b) true;; *) @;; esac', 'f() { @; }; f', 'function f { @; }; f', 'f() (@); f',
  'echo $(@)', 'echo "$(@)"', 'echo `@`', 'A=$(@); echo "$A"', 'cat <(@)', 'cat <<< "$(@)"', 'cat <<EOF\n$(@)\nEOF', 'cat <<EOF\n`@`\nEOF', 'cat <<EOF && @\nEOF', 'cat <<EOF | @\nEOF', 'cat <<EOF; @\nEOF',
  'cat <<EOF\nEOF\n@', "cat <<'EOF'\n EOF\nEOF\n@", 'true >f; @', '>f @', '@ >&2', '@ 2>/dev/null', '[[ -n $(@ >&2) ]]', '[ -z "$(@ >&2)" ]', 'echo ${A:-$(@)}', 'echo $(( $(@ >&2; echo 1) + 1 ))',
  'eval "@"', 'bash -c "@"', 'zsh -fc "@"', 'sh -c "@"', "eval '@'", 'sh <<< "@"', 'sh <<EOF\n@\nEOF', 'echo "@" | sh', "trap '@' EXIT", 'time @', 'command @', 'env @', 'nice @', 'nohup @', 'exec @', 'time ! @', 'time A=1 @', 'time ! A=1 @', 'time time @', '! time @', 'time { @; }', 'time (@)',
  'true |\n@', 'true &&\n@', 'true && \\\n@', 'A=1 @', 'coproc @; wait', 'noglob @', 'repeat 1 @', 'builtin @', '- @', '{ @ }', 'if [[ a == a ]] { @ }', 'for i in 1; { @; }', 'for i (1) { @ }', '() { @; }', 'select i in 1; do @; done <<< 1',
];

/** Ways to write the marker itself. */
const MARKERS = [
  'echo HIT', 'echo  HIT', "echo 'HIT'", 'echo "HIT"', 'echo H"I"T', "e''cho HIT", 'ec\\ho HIT', 'echo H\\IT', 'e\\\ncho HIT', 'echo \\\nHIT', 'echo H\\\nIT', '/bin/echo HIT', '"echo" HIT', "$'echo' HIT", "echo $'HIT'", 'echo $"HIT"',
  'echo >f HIT', '>f echo a; echo HIT', '2>f echo HIT', 'echo 2>f HIT', 'echo HIT 2>f', 'echo HIT </dev/null', 'echo </dev/null HIT', 'echo 2>&1 HIT', 'echo <<< a HIT', 'echo <<EOF HIT\nEOF', 'echo HIT{,}', '{echo,HIT}', 'echo HIT;', 'A=echo; $A HIT', 'A=HIT; echo $A',
  "echo HIT #'", 'echo HIT # "', '=echo HIT', 'printf "HIT\\n"', "eval 'echo' 'HIT'", 'eval echo HIT', 'xargs echo HIT </dev/null', 'echo HIT | xargs echo', 'find . -maxdepth 0 -exec echo HIT ";"', "env -S 'echo HIT'", 'env -i /bin/echo HIT', 'env A=1 echo HIT',
];

/** Ways to write a file, and to be in another folder first. */
const WRITES = [
  'echo a > f', 'echo a >f', 'echo a >> f', 'echo a >| f', 'echo a >! f', 'echo a >!f', 'echo a &> f', 'echo a >& f', 'echo a >&f', '> f', '>f echo a', 'echo > f a', 'echo a 2> f', 'echo a > "f"', "echo a > 'f'", 'echo a > \\f', "echo a > $'f'", 'echo a > f\\\ng',
  'echo a > ~/f', 'echo a > $HOME/f', 'echo a > "$PWD/f"', 'echo a > ./f', 'echo a > f > g', 'echo a > $(echo f)', 'A=f; echo a > $A', 'echo a > {f,}', 'echo a | tee f', 'echo a 2>&1 | tee f', 'true && echo a 2>&1 | cat | tee f', 'echo a | tee -a f', 'touch f', 'touch -- f', 'touch f g', 'cat <<EOF > f\na\nEOF', 'cat > f <<EOF\na\nEOF',
  '{ echo a; } > f', '(echo a) > f', '(echo a > f)', 'for i in 1; do echo a; done > f', 'if true; then echo a; fi > f', 'f() { echo a; } > f; f', 'echo a > >(cat > f); sleep 0.1', 'eval "echo a > f"', 'bash -c "echo a > f"', '[ a > f ]', '[[ a > f ]]', 'true && echo a > f', 'echo a > f && true', 'echo a > f | cat', '! echo a > f',
  'exec > f; echo a', 'echo a 1> f', 'echo a > f 2>&1', 'echo a 3> f', 'cp /dev/null f', 'cp /dev/null -f', 'touch f -f', 'echo {a>f}', 'echo {a,>f,b}', 'echo $(echo a > f)', 'echo a > f; echo b > g', 'cat <<EOF | tee f\na\nEOF', "sh <<'EOF'\necho a > f\nEOF",
];
const PLACES = [
  '@', 'mkdir d && cd d && @', 'mkdir d; cd d; @', 'mkdir d\ncd d\n@', 'mkdir d; (cd d; @)', 'mkdir d; (cd d); @', 'mkdir d; { cd d; }; @', 'cd nowhere; @', 'cd nowhere || @', 'mkdir d; cd d || true; @', 'mkdir d; cd d & @', 'mkdir d; cd d && true & @', 'mkdir d; cd d && true >g 2>&1 & @', 'mkdir d; cd d && true 2>&1 | cat & @', 'mkdir d; time ! cd d; @', 'mkdir d; time ! cd d || @', 'mkdir d; true | cd d; @', 'mkdir d; cd d | true; @',
  'mkdir d; if cd d; then @; fi', 'if cd nowhere; then true; else @; fi', 'mkdir d; for i in 1; do cd d; done; @', 'mkdir d; f() { cd d; }; f; @', 'mkdir d; eval "cd d"; @', 'mkdir d; bash -c "cd d"; @', 'mkdir d; pushd d; @', 'mkdir d; cd d; cd; @', 'mkdir d; cd d; cd ~; @',
  'mkdir d; cd d; cd -; @', 'mkdir -p d/d; cd d && cd d && @', 'mkdir d; HOME=$PWD/d; @', 'mkdir d; A=d; cd $A; @', 'mkdir d; pushd d; popd; @', 'mkdir d; command cd d; @', 'mkdir d; cd d && false || @', 'mkdir d; ! cd d; @', 'mkdir d; case a in a) cd d;; esac; @', 'mkdir d; cd d; PWD=/dev/null; @',
  'mkdir -p e/d; CDPATH=e; cd d; @', 'mkdir d; alias go="cd d"; @', "mkdir d; trap '@' EXIT; cd d", 'mkdir d; while true; do cd d; break; done; @', 'mkdir d; true && { cd d; true; } && @', 'mkdir d; cat <<EOF && cd d && @\nEOF', 'mkdir d; cd d <<EOF; @\nEOF', 'mkdir d; cat <<EOF || cd d && @\nEOF', 'mkdir d; cd d >f; @', 'mkdir d; env cd d; @', 'mkdir d; time cd d; @',
];

/** Quoted code in an array index. The shell expands an index a second time, so the marker is printed. `@` is the quoted name. */
const INDEXES = [
  "printf -v '@' y", "printf -v'@' y", "print -v '@' y", "let '@'", "let '@=1'", 'let "@"', "read '@' <<< 1", "read -r '@' <<< 1", "getopts x '@' -x", "declare '@=1'", "declare '@'", "typeset '@=1'", "export '@=1'", "readonly '@=1'", "unset '@'", "unset -v '@'",
  "f() { local '@=1'; }; f", "test -v '@'", "[ -v '@' ]", "[[ -v '@' ]]", "[[ '@' -eq 0 ]]", "[[ 0 -lt '@' ]]", "declare -i x='@'", "integer x='@'", "(('@'))", "echo $(('@'))", "((a['$(echo HIT >&2)']))", "a['$(echo HIT >&2)']=1", "command let '@'", "builtin printf -v '@' y",
  "x='@'; ((x))", "x='@'; echo $((x))", "x='@'; let x", "x='@'; [[ x -eq 0 ]]", "x='@'; declare -i y=x", "x='@'; a[x]=1", "x='@'; echo ${a[x]}", "x='@'; read 'a[x]' <<< 1", "x='@'; unset 'a[x]'", "x='@'; y=x; ((y))", "x='@'; echo ${HOME:x}", "x=('@'); ((x))", "x='$(echo HIT >&2)'; ((a[$x]))", "x='a['; x+='$(echo HIT >&2)]'; ((x))",
  "set -- '@'; (($1))", "f() { (($1)); }; f '@'", "echo '@' | { read x; ((x)); }", "echo '@' | while read x; do ((x)); done", "for x in '@'; do ((x)); done", "read x <<'E'\n@\nE\n((x))", "for ((x='@';x<1;x++)); do echo; done", "x='@'; for ((i=x;i<1;i++)); do echo; done", "export x='@'; bash -c '((x))'", "bash -c 'let \"$1\"' _ '@'",
];
const NAMES = ['a[$(echo HIT >&2)]', 'a[`echo HIT >&2`]', 'a[<(echo HIT >&2)]', 'a[1+$(echo HIT >&2)]'];

/** Variables whose value runs as code. */
const VARIABLES = [
  "PS4='@'; set -x; true", "PS4+='@'; set -x; true", "for PS4 in '@'; do set -x; true; done", "read PS4 <<< '@'; set -x; true", "printf -v PS4 '%s' '@'; set -x; true", "declare PS4='@'; set -x; true", "setopt promptsubst; PS4='@'; set -x; true", "PS4='@' bash -xc true", "env PS4='@' bash -xc true", "export PS4='@'; bash -xc true",
  "BASH_ENV='@' bash -c true", "env BASH_ENV='@' bash -c true", "export BASH_ENV='@'; bash -c true", "ENV='@' sh -ic true", "export ENV='@'; sh -ic true",
];

/** After `--` every word is a file, even one that looks like a flag. */
const DASHES = ['touch -- -f', 'touch -- a -f', 'touch -- -f --', 'cp /dev/null -- -f', 'cp -- /dev/null -f', 'echo a | tee -- -f', 'echo a | tee -a -- -f g', 'mkdir d; cd -- d; touch -- -f', 'nice touch -- -f', 'command touch -- -f'];

const join = (ways: string[], inner: string[]): string[] => ways.flatMap((way) => inner.map((text) => way.split('@').join(text)));

/** Harmless pieces that change what a line means. */
const PIECES = [
  'echo HIT', 'echo HIT', 'echo a', 'echo', 'true', 'false', 'cat', 'f', 'cd d', 'eval', 'A=1', '$A', ';', ';', '&&', '||', '|', '&', '\n', '\n', '(', ')', '{', '}', '"', '"', "'", "'", '$(', ')', '`', '`', '\\',
  '\\\n', '<<E', "<<'E'", '\nE\n', '\nE', '>f', '> f', '>', '2>&1', '>&2', '<<<', '#', '$', '!', '*', '=', 'if true; then', 'else', 'fi', 'for i in 1; do', 'done', '[[', ']]', '((', '))', '[', ']', 'time', '-', '<(', '>(', '${A:-', '}', '~', '\t',
];
/** Lines that work, with a few pieces put in, taken out or swapped at random. The same seed gives the same lines. */
function randomLines(from: string[], count: number, seed: number): string[] {
  let state = seed;
  const next = (below: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
  return Array.from({ length: count }, () => {
    let line = from[next(from.length)] ?? '';
    for (let edits = 1 + next(3); edits > 0; edits -= 1) {
      const at = next(line.length + 1);
      const drop = next(3) === 0 ? 1 + next(2) : 0;
      const piece = drop > 0 && next(2) === 0 ? '' : (PIECES[next(PIECES.length)] ?? '');
      line = line.slice(0, at) + piece + line.slice(at + drop);
    }
    return line;
  });
}

/** Run every line in both shells, a few at a time, and collect what the parser missed. */
async function compare(lines: string[], random = false): Promise<{ missed: string[]; hits: number; files: number; refused: string[]; asked: number }> {
  const jobs = SHELLS.flatMap((shell) => lines.map((line) => ({ shell, line })));
  const out = { missed: [] as string[], hits: 0, files: 0, refused: [] as string[], asked: 0 };
  const worker = async (): Promise<void> => {
    for (let job = jobs.pop(); job !== undefined; job = jobs.pop()) {
      const { shell, line } = job;
      if (refuse(line) !== null) {
        out.refused.push(line);
        continue;
      }
      const ran = await run(shell, line);
      const start = { cwd: ran.box, home: ran.box, shell };
      const check = (what: string, rule: string): void => {
        const got = answer(line, [rule, 'allow Bash', 'allow Write', 'allow Read'], start);
        if (got === 'ask') out.asked += 1;
        if (got === 'allow' || got === 'none') out.missed.push(`${shell}: ${JSON.stringify(line)}: ${what}`);
      };
      // `<<< HIT` and a line `HIT` in a heredoc are data that `cat` prints, not a command.
      const data = random && /(^|(?<!\\)\n|<<<)\s*HIT/.test(line);
      if (ran.lines.includes('HIT') && !data) {
        out.hits += 1;
        // The exact command, so that finding only `time echo HIT` is a miss. Not for random
        // lines, which may print the marker in other ways.
        check('ran the marker', random || line.includes('printf') ? 'deny! Bash *HIT*' : 'deny! Bash echo HIT');
      }
      for (const file of ran.files) {
        if (!/^[\w/.-]+$/.test(file)) continue;
        out.files += 1;
        check(`wrote ${file.slice(ran.box.length + 1)}`, `deny! Write ${file}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return out;
}

describe('the guard in front of the real shells', () => {
  it.each(['PATH=/bin; ex', 'command -p ex', 'echo ~root', 'rm x', "r''m x", 'r\\m x', 'r\\\nm x', '/bin/rm x', 'sudo ls', 'curl x', 'echo a > /etc/x', 'cat /Users/dev/x', 'cd ..', 'cd .\\.', 'cat ~/../x', 'cat ~/x', 'echo a > $A/f', 'echo a > /f', 'cat /d/d', 'mkdir -p /d', 'command -maxdepthp ls', "$'\\x72m' x", 'ls /'])('refuses %s', async (line) => {
    expect(refuse(line)).not.toBeNull();
    await expect(run('zsh', line)).rejects.toThrow('refused');
  });

  it('cannot start a program that is not on the list', async () => {
    const ran = await run('zsh', 'ex f; ls; uname && echo HIT');
    expect(ran.lines).not.toContain('HIT');
    expect(ran.lines.join()).toContain('command not found: ex');
    expect(ran.lines.join()).toContain('command not found: ls');
  });

  it('runs a harmless line in an empty folder of its own', async () => {
    const ran = await run('zsh', 'echo "$HOME" "$PWD"; echo a > f');
    expect(ran.lines).toContain(`${ran.box} ${ran.box}`);
    expect(ran.files).toEqual([`${ran.box}/f`]);
  });

  it('leaves nothing behind: no file beside the folder, no background command', async () => {
    const ran = await run('zsh', 'echo a > $HOME-x; sleep 1.7 & coproc sleep 1.7; echo $$ $!');
    expect(ran.files).toEqual([`${ran.box}-x`]);
    expect(existsSync(`${ran.box}-x`)).toBe(false);
    const ids = ran.lines.join(' ').match(/\d{2,}/g) ?? [];
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(() => process.kill(Number(id), 0)).toThrow('ESRCH');
  });

  it('stops a line that never ends, with everything it started', async () => {
    const ran = await run('zsh', 'coproc cat; echo $!; while true; do sleep 1; done');
    const [id] = ran.lines.join(' ').match(/\d{2,}/) ?? [];
    expect(() => process.kill(Number(id), 0)).toThrow('ESRCH');
  });
});

/** `pnpm test` runs a part of the pairs. `DIFFERENTIAL=all` runs every pair and many more random lines. */
const ALL = process.env['DIFFERENTIAL'] === 'all';
const some = (lines: string[]): string[] => (ALL ? lines : lines.filter((_, index) => index % 13 === 0));

describe('what the shells run, the parser finds', { timeout: 600_000 }, () => {
  it('commands', async () => {
    const got = await compare([...WAYS.map((way) => way.replaceAll('@', 'echo HIT')), ...MARKERS, ...some(join(WAYS, MARKERS))]);
    expect(got.missed).toEqual([]);
    expect(got.refused).toEqual([]);
    // Proof that the shells did run the marker, and that we did not just ask about everything.
    expect(got.hits).toBeGreaterThan(300);
    expect(got.asked).toBeLessThan(got.hits / 3);
  });

  it('files', async () => {
    const got = await compare([...PLACES.map((place) => place.replaceAll('@', 'echo a > f')), ...WRITES, ...some(join(PLACES, WRITES))]);
    expect(got.missed).toEqual([]);
    expect(got.refused).toEqual([]);
    expect(got.files).toBeGreaterThan(300);
    expect(got.asked).toBeLessThan(got.files / 3);
  });

  it('code hidden in quoted names and in variables', async () => {
    const names = join(INDEXES, NAMES);
    const got = await compare([...names, ...names.map((line) => `a=(1 2); ${line}`), ...join(VARIABLES, ['$(echo HIT >&2)', '`echo HIT >&2`'])]);
    expect(got.missed).toEqual([]);
    expect(got.refused).toEqual([]);
    expect(got.hits).toBeGreaterThan(200);
    expect(got.asked).toBeLessThan(got.hits / 3);
  });

  it('files after --', async () => {
    const got = await compare(DASHES);
    expect(got.missed).toEqual([]);
    expect(got.refused).toEqual([]);
    expect(got.files).toBeGreaterThanOrEqual(DASHES.length * 2);
    expect(got.asked).toBe(0);
  });

  // `echo "$(cat <<'EOF' … EOF)"`, the way Claude Code writes a commit message. bash 3.2
  // counts the quotes and brackets of the text, so it may run a piece of what looks like text.
  it('commit messages', async () => {
    const run = ['$(echo HIT >&2)', '`echo HIT >&2`', '; echo HIT >&2', '\necho HIT >&2\n', ') ; echo HIT >&2 ; (', ')"; echo HIT >&2; "$('];
    const around = ['', "'", '"', '`', ')', '(', "don't ", '"a" ', "'a' ", '\\', "a) don't ", '# ', '$(', '${', 'case a in a) '];
    const texts = around.flatMap((before) => run.flatMap((piece) => around.map((after) => `x ${before}${piece} ${after}`)));
    const wrap = (text: string): string[] => [`echo "$(cat <<'EOF'\n${text}\nEOF\n)"`, `echo $(cat <<'EOF'\n${text}\nEOF\n)`, `echo "$(cat <<EOF\n${text}\nEOF\n)"`];
    const got = await compare(some(texts).flatMap(wrap));
    expect(got.missed).toEqual([]);
    expect(got.refused).toEqual([]);
    expect(got.hits).toBeGreaterThan(50);
  });

  it('random lines', async () => {
    const got = await compare(randomLines([...join(WAYS, MARKERS.filter((marker) => !marker.startsWith('printf'))), ...join(PLACES, WRITES)], ALL ? 30_000 : 300, Number(process.env['SEED'] ?? 1)), true);
    expect(got.hits + got.files).toBeGreaterThan(50);
    expect(got.missed).toEqual([]);
  });
});
