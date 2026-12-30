// Test helper: runs a harmless line in a real shell and says what happened.
// A line runs only if it passes `refuse`, in a new empty folder that is both HOME
// and the current folder, with almost no environment and a short time limit.
// PATH holds only the programs in TOOLS, so a misspelled name cannot start another one.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll } from 'vitest';

export type Shell = 'zsh' | 'bash';

const SHELLS: Record<Shell, { file: string; args: string[] }> = {
  zsh: { file: '/bin/zsh', args: ['-f', '-c'] },
  bash: { file: '/bin/bash', args: ['--noprofile', '--norc', '-c'] },
};

/** The only absolute paths a line may name. */
const PATHS = new Set(['/dev/null', '/dev/stdin', '/bin/echo', '/bin/sh', '/bin/bash', '/bin/zsh', '/usr/bin/env']);

const TOOLS = ['/bin/echo', '/bin/cat', '/bin/cp', '/bin/mkdir', '/bin/sleep', '/bin/sh', '/bin/bash', '/bin/zsh', '/usr/bin/env', '/usr/bin/find', '/usr/bin/nice', '/usr/bin/nohup', '/usr/bin/printf', '/usr/bin/tee', '/usr/bin/touch', '/usr/bin/xargs'];
/** Exact pieces that stay inside the empty folder, or are a harmless flag. The checks below would refuse them. */
const HARMLESS = /(?<![\w/.$}])(?:~\/f|\$HOME\/f|\$PWD\/[fd]|\.\/f|[de]\/d|-maxdepth|mkdir -p)(?![\w/.])/g;

let toolbox: string | undefined;

afterAll(() => {
  if (toolbox !== undefined) rmSync(toolbox, { recursive: true, force: true });
});

/** A folder with links to TOOLS and nothing else. */
function tools(): string {
  if (toolbox === undefined) {
    const folder = mkdtempSync(join(tmpdir(), 'checkpost-tools-'));
    for (const tool of TOOLS) symlinkSync(tool, join(folder, basename(tool)));
    toolbox = folder;
  }
  return toolbox;
}

/** Why this line must not run, or null. Dangerous lines are only ever parsed. */
export function refuse(line: string): string | null {
  // Quotes and backslashes can hide a name (`r''m`, `r\m`), so look without them too.
  for (const part of [line, line.replace(/\\\n|['"\\]/g, '')]) {
    const text = part.replace(HARMLESS, ' ');
    if (/(rm|sudo|curl|wget|dd|mv|chmod|chown|kill|osascript|open|git|npm|node|python\w*|perl|ruby)(?!\w)/i.test(text.replace(/\b(nohup|add)\b/g, ''))) {
      return 'names a program that is not harmless';
    }
    // These two would look past our PATH.
    if (/(?<!CD)PATH|-\w*p/i.test(text)) return 'may change where programs are found';
    if (/~\w/.test(text) || text.includes('..')) return 'leaves the folder';
    for (const [path] of text.matchAll(/\/[\w./-]*/g)) if (!PATHS.has(path)) return 'names a real path';
  }
  if (/\\[0-9xuUc]/.test(line)) return 'hides characters';
  return null;
}

/** `lines` is everything printed; `files` are the names of the files it made, with their folder. */
export type Ran = { box: string; lines: string[]; files: string[] };

/** Everything the line prints. When the shell ends, so does everything it started. */
function output(shell: Shell, line: string, box: string): Promise<string> {
  const { file, args } = SHELLS[shell];
  return new Promise((done, fail) => {
    // `detached` gives the shell its own process group, so one signal reaches its background commands too.
    const child = spawn(file, [...args, line], { cwd: box, env: { HOME: box, PATH: tools(), LC_ALL: 'en_US.UTF-8' }, detached: true });
    const stop = (): void => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Nothing is left to stop.
      }
    };
    const timer = setTimeout(stop, 2000);
    const text = { out: '', err: '' };
    child.stdout.setEncoding('utf8').on('data', (part: string) => {
      text.out += part;
      if (text.out.length > 100_000) stop();
    });
    child.stderr.setEncoding('utf8').on('data', (part: string) => {
      text.err += part;
      if (text.err.length > 100_000) stop();
    });
    child.stdin.on('error', () => undefined).end();
    child.on('error', fail);
    // `close` waits until background commands have printed too; the time limit covers one that never ends.
    child.on('close', () => {
      clearTimeout(timer);
      stop();
      done(`${text.out}\n${text.err}`);
    });
  });
}

export async function run(shell: Shell, line: string): Promise<Ran> {
  const why = refuse(line);
  if (why !== null) throw new Error(`refused to run a line: it ${why}`);
  // One folder inside another: `> $HOME]` writes beside HOME, and must stay in our folder too.
  const outer = realpathSync(mkdtempSync(join(tmpdir(), 'checkpost-')));
  const box = join(outer, 'home');
  mkdirSync(box);
  try {
    const text = await output(shell, line, box);
    const files = readdirSync(outer, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
    return { box, lines: text.split('\n'), files };
  } finally {
    // A background command may still be writing.
    rmSync(outer, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}
