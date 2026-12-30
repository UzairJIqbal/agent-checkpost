// The programs that start another program, and the flags each one takes.
// Data only: `wrappers.ts` reads it.

export type Wrapper = {
  /** Short flags without a value, and with one. `flags: 'nS'` means `-n` and `-S`. A `-` in it means a lone `-` is a flag. */
  flags?: string;
  values?: string;
  /** Short flags whose value, if any, is glued on: `watch -d1`. */
  glued?: string;
  long?: string[];
  longValues?: string[];
  /** Flags are whole words with one dash or two, never bundled: `xcrun -sdk x`, `npx -package x`. */
  whole?: boolean;
  /** Words between the flags and the inner command: 1 for `timeout 5 cmd`. */
  skip?: number;
  /** `VAR=x` may stand before the inner command. */
  assigns?: boolean;
  /** The inner command runs in the same shell, so `cd` in it counts for the rest of the line. */
  local?: boolean;
  /** Only these subcommands start a program: `npm exec rm x` does, `npm rm x` does not. */
  subcommands?: string[];
  /** Flags whose value is the folder of the inner command. */
  folder?: string[];
  /** Flags that run it in a folder we do not know. */
  elsewhere?: string[];
  /** Flags whose value is text that a shell runs. */
  text?: string[];
  /** With these flags the words are joined and a shell runs them as text. `always`: unless the flag is there. */
  joined?: { always: boolean; flags: string[] };
  /** Flags that only print something: nothing is started. */
  prints?: string[];
  /** Without a command it starts a shell, which may read its commands from a pipe. */
  shell?: boolean;
};

const TIMEOUT: Wrapper = {
  flags: 'fpv',
  values: 'ks',
  long: ['foreground', 'preserve-status', 'verbose'],
  longValues: ['kill-after', 'signal'],
  skip: 1,
};

const NPM_LONG = [
  'yes', 'no', 'no-yes', 'no-install', 'quiet', 'silent', 'offline', 'prefer-offline', 'prefer-online', 'ignore-scripts', 'workspaces', 'include-workspace-root',
  'version', 'help',
];
const NPM_VALUES = ['package', 'call', 'workspace', 'registry', 'loglevel', 'cache', 'prefix'];
const NPM: Wrapper = {
  flags: 'yqsdvh',
  values: 'cwC',
  long: NPM_LONG,
  longValues: NPM_VALUES,
  whole: true,
  text: ['c', 'call'],
  elsewhere: ['w', 'workspace', 'workspaces'],
  prints: ['v', 'version', 'h', 'help'],
  shell: true,
};

const PNPM: Wrapper = {
  flags: 'crwys',
  values: 'CF',
  long: [
    'shell-mode', 'yes', 'recursive', 'workspace-root', 'parallel', 'sort', 'no-sort', 'reverse', 'stream', 'aggregate-output', 'use-stderr', 'no-progress',
    'fail-if-no-match', 'include-workspace-root', 'no-include-workspace-root', 'ignore-workspace', 'silent', 'color', 'no-color', 'no-bail',
  ],
  longValues: ['dir', 'filter', 'filter-prod', 'package', 'allow-build', 'workspace-concurrency', 'reporter', 'loglevel', 'registry', 'color'],
  whole: true,
  folder: ['C', 'dir'],
  elsewhere: ['r', 'recursive', 'F', 'filter', 'filter-prod', 'w', 'workspace-root', 'parallel'],
  joined: { always: false, flags: ['c', 'shell-mode'] },
};

/** A flag that is not listed here makes the inner command unknown, so it asks. */
export const WRAPPERS: Record<string, Wrapper> = {
  sudo: {
    flags: 'ABbEHiKklNnPSsVv',
    values: 'CDgpRTUu',
    long: ['askpass', 'background', 'bell', 'login', 'non-interactive', 'preserve-env', 'preserve-groups', 'reset-timestamp', 'set-home', 'shell', 'stdin'],
    longValues: ['chdir', 'chroot', 'close-from', 'command-timeout', 'group', 'other-user', 'preserve-env', 'prompt', 'user'],
    assigns: true,
    folder: ['D', 'chdir'],
  },
  doas: { flags: 'Lns', values: 'Cu' },
  env: {
    flags: '-i0v',
    values: 'uPCS',
    long: ['ignore-environment', 'null', 'debug'],
    longValues: ['unset', 'chdir', 'split-string'],
    assigns: true,
    folder: ['C', 'chdir'],
  },
  command: { flags: 'p', local: true },
  builtin: { local: true },
  exec: { flags: 'cl', values: 'a' },
  nohup: {},
  nice: { flags: '0123456789', values: 'n', longValues: ['adjustment'] },
  time: { flags: 'ahlp', local: true, assigns: true },
  timeout: TIMEOUT,
  gtimeout: TIMEOUT,
  xargs: {
    flags: '0oprtx',
    values: 'dEIJLnPRSs',
    long: ['null', 'interactive', 'no-run-if-empty', 'verbose', 'exit'],
    longValues: ['max-args', 'max-procs', 'max-chars', 'max-lines', 'delimiter'],
  },
  caffeinate: { flags: 'dimsu', values: 'tw' },
  // zsh: `noglob rm x`, `nocorrect rm x`, `- rm x`, `repeat 2 rm x`. `coproc` is in both shells.
  noglob: { local: true },
  nocorrect: { local: true },
  '-': { local: true },
  repeat: { skip: 1, local: true },
  coproc: {},

  // macOS tools.
  arch: { flags: 'c', values: 'de', long: ['32', '64', 'i386', 'x86_64', 'x86_64h', 'arm64', 'arm64e'], longValues: ['arch'], whole: true },
  stdbuf: { values: 'ioe', longValues: ['input', 'output', 'error'] },
  xcrun: {
    flags: 'vnklrfh',
    long: [
      'verbose', 'no-cache', 'kill-cache', 'log', 'run', 'find', 'help', 'version',
      'show-sdk-path', 'show-sdk-version', 'show-sdk-build-version', 'show-sdk-platform-path', 'show-sdk-platform-version', 'show-toolchain-path',
    ],
    longValues: ['sdk', 'toolchain'],
    whole: true,
    prints: [
      'f', 'find', 'h', 'help', 'version',
      'show-sdk-path', 'show-sdk-version', 'show-sdk-build-version', 'show-sdk-platform-path', 'show-sdk-platform-version', 'show-toolchain-path',
    ],
  },
  // `script file cmd` on macOS, `script -c "cmd" file` on Linux. `-p` plays a recording.
  script: {
    flags: 'adeFfkpqr',
    values: 'ct',
    long: ['append', 'return', 'flush', 'quiet'],
    longValues: ['command'],
    text: ['c', 'command'],
    prints: ['p'],
    shell: true,
  },
  // Its `-c` is the shell's own flag, so `wrappers.ts` reads it.
  su: {
    flags: '-flmpPT',
    values: 'cgGsw',
    long: ['fast', 'login', 'preserve-environment', 'pty', 'no-pty'],
    longValues: ['command', 'session-command', 'group', 'supp-group', 'shell', 'whitelist-environment'],
    elsewhere: ['-', 'l', 'login'],
  },

  // Often installed with Homebrew.
  setsid: { flags: 'cfwhV', long: ['ctty', 'fork', 'wait', 'help', 'version'], prints: ['h', 'V', 'help', 'version'] },
  watch: {
    flags: 'bcCefgprtwxhv',
    values: 'nq',
    glued: 'd',
    long: ['beep', 'color', 'no-color', 'differences', 'errexit', 'follow', 'chgexit', 'precise', 'no-rerun', 'no-title', 'no-wrap', 'exec', 'help', 'version'],
    longValues: ['interval', 'equexit', 'differences'],
    joined: { always: true, flags: ['x', 'exec'] },
    prints: ['h', 'v', 'help', 'version'],
  },
  parallel: {
    flags: '0kmqrtuvX',
    values: 'jPnNLsd',
    long: [
      'bar', 'eta', 'progress', 'keep-order', 'null', 'no-run-if-empty', 'quote', 'tag', 'verbose', 'group', 'ungroup', 'line-buffer', 'lb', 'dry-run', 'pipe',
      'link', 'xargs', 'will-cite',
    ],
    longValues: ['jobs', 'max-procs', 'max-args', 'max-replace-args', 'max-chars', 'delimiter', 'delay', 'timeout', 'retries', 'halt', 'nice', 'load', 'memfree', 'block'],
    shell: true,
  },
  busybox: { long: ['help', 'list', 'list-full'], prints: ['help', 'list', 'list-full'] },

  // Package runners.
  npm: { ...NPM, subcommands: ['exec', 'exe', 'x'] },
  npx: { ...NPM, values: 'cwCp' },
  pnpm: { ...PNPM, subcommands: ['exec', 'dlx'] },
  pnpx: PNPM,
};

/** git's own flags, before `rebase`. Its `--exec` text is read in `wrappers.ts`. */
export const GIT: Wrapper = {
  flags: 'pP',
  values: 'Cc',
  long: ['paginate', 'no-pager', 'bare', 'exec-path', 'no-replace-objects', 'no-optional-locks', 'literal-pathspecs', 'no-advice', 'no-lazy-fetch'],
  longValues: ['git-dir', 'work-tree', 'namespace', 'config-env', 'exec-path'],
};

/** fish reads its commands from `-c`, and runs `-C` first. */
export const FISH: Wrapper = {
  flags: 'ilNnPv',
  values: 'cCdf',
  long: ['interactive', 'login', 'no-config', 'no-execute', 'private', 'version'],
  longValues: ['command', 'init-command', 'debug', 'features'],
  text: ['c', 'command', 'C', 'init-command'],
  prints: ['v', 'version'],
};
