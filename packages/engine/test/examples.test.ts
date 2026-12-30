// The twelve examples from the plan, and the rules of the table above them.
import { describe, expect, it, vi } from 'vitest';
import { answer, commands, files, parse } from './helpers.js';

const RULES = [
  'deny! Bash rm -rf ~',
  'deny! [Read,Write,Edit] */.env',
  'allow Bash cat *',
  'allow Bash cd *',
  'allow Bash echo *',
  'allow Bash git *',
  'allow Bash npm test',
  'allow Write ~/app/*',
];
const MESSAGE = `git commit -m "$(cat <<'EOF'\nStop reading .env\nEOF\n)"`;

describe('the twelve examples', () => {
  it.each<[string, string[], string]>([
    ['git status && rm -rf ~', ['git|status', 'rm|-rf|/Users/dev'], 'deny'],
    ['echo "rm -rf ~"', ['echo|rm -rf ~'], 'allow'],
    ['sudo /bin/rm -rf ~', ['sudo|/bin/rm|-rf|/Users/dev'], 'deny'],
    ['bash -c "cd .. && cat .env"', ['bash|-c|cd .. && cat .env', 'cd|..', 'cat|.env'], 'deny'],
    ['rm >log -rf ~', ['rm|-rf|/Users/dev'], 'deny'],
    ['cat .e*', ['cat|.e¿'], 'ask'],
    ['cd $X && cat .env', ['cd|¿', 'cat|.env'], 'deny'],
    [MESSAGE, ['git|commit|-m|Stop reading .env'], 'allow'],
    ['npm test 2>/dev/null', ['npm|test'], 'allow'],
    ['echo x > ~/.zshrc', ['echo|x'], 'none'],
    ['xxd .env', ['xxd|.env'], 'deny'],
    ['echo "hi', ['problem: syntax'], 'deny'],
  ])('%s', (line, found, decision) => {
    expect(commands(line)).toEqual(found);
    expect(answer(line, RULES)).toBe(decision);
  });

  it('their files', () => {
    expect(files('git status && rm -rf ~')).toContain('Write /Users/dev');
    expect(files('bash -c "cd .. && cat .env"')).toContain('Read /Users/dev/.env');
    expect(files('rm >log -rf ~')).toEqual(expect.arrayContaining(['Write /Users/dev/app/log', 'Write /Users/dev']));
    expect(files('cat .e*')).toEqual(['Read /Users/dev/app/.e¿']);
    expect(files('cd $X && cat .env')).toEqual(['Read ¿/.env']);
    expect(files('npm test 2>/dev/null')).toEqual(['Read /Users/dev/app/test ?', 'Write /Users/dev/app/test ?']);
    expect(files('echo x > ~/.zshrc')).toEqual(['Write /Users/dev/.zshrc']);
    expect(parse('echo "hi').problem).toBe('syntax');
  });
});

describe('everyday lines are not denied', () => {
  it.each([
    'git add -A && git commit -m "fix: a thing" && git push', 'cd packages/engine && pnpm test 2>&1 | tail -20', 'npm run build > build.log 2>&1', 'ls -la | grep foo | wc -l',
    'find . -name "*.ts" -not -path "./node_modules/*" | head', 'python3 - <<\'EOF\'\nprint("hi")\nEOF', 'cat > a.txt <<\'EOF\'\nhi $x `y`\nEOF', 'for f in *.ts; do echo "$f"; done', 'if [ -f x ]; then cat x; fi',
    'curl -s https://x.dev | jq .name', 'docker compose up -d', 'FOO=1 BAR=2 node a.js', 'ps aux | awk \'{print $2}\'', 'sed -n "1,5p" a.ts', 'git log --oneline -5; git status --short', 'kill $(lsof -ti :3000)', 'npm run dev &', 'sleep 1 && curl localhost:3000',
    'test -d x || mkdir -p x', 'export A=1; node a.js', 'while read -r l; do echo "$l"; done < a.txt', 'gh pr list --json number,title -q ".[] | .title"', '[[ "$A" == "b" ]] && echo yes', 'tar xzf a.tgz -C out', 'node -e "console.log(1)"', 'source .venv/bin/activate && pytest -q',
    MESSAGE, `gh pr create --title "x" --body "$(cat <<'EOF'\n## Summary\n- don't\nEOF\n)"`, 'cat a.txt | while read l; do echo $l; done', 'echo $((1 + 2))', 'diff <(ls a) <(ls b)', 'X=$(git rev-parse HEAD) && echo $X', 'time npm test', 'ls *.{ts,js}', 'echo "a\nb"',
    'npx tsc --noEmit', 'npx -y create-vite@latest app', 'npm exec vitest', 'pnpm exec vitest run', 'pnpm --filter web exec vitest run', 'pnpm dlx create-vite app', 'git rebase -i main', "git rebase -x 'pnpm test' main",
    'xcrun simctl list', 'arch -arm64 brew install jq', 'script -q out.txt ls', 'ls *.ts | parallel wc -l {}',
  ])('%s', (line) => {
    expect(parse(line).problem).toBeUndefined();
    expect(answer(line, ['allow Bash'])).not.toBe('deny');
  });
});

it('parsing uses no network, and gives the same answer twice', () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  for (const line of ['git status && rm -rf ~', 'cat .e*', MESSAGE]) expect(parse(line)).toEqual(parse(line));
  expect(fetch).not.toHaveBeenCalled();
});
