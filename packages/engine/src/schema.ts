// The shapes the engine accepts: the rules file (format version 1) and the call.
// A schema is a written description of the allowed shape, checked by code.
// Objects are strict: an unknown key is an error, so `lokced: true` fails
// instead of quietly dropping a lock.
import * as v from 'valibot';
import { UNKNOWN } from './match.js';

export const FILE_TOOLS = ['Read', 'Write', 'Edit', 'NotebookEdit', 'Glob', 'Grep'] as const;
export const BASH = 'Bash';

/**
 * Claude Code's built-in tool names, from https://code.claude.com/docs/en/tools-reference.
 * Tool names are compared exactly, so a rule on `bash` would never match a Bash
 * call. A name that differs from one of these only in letter case is a load error.
 */
export const KNOWN_TOOLS = [
  'Agent', 'Artifact', 'AskUserQuestion', 'Bash', 'CodeHost', 'CronCreate', 'CronDelete', 'CronList',
  'Edit', 'EndConversation', 'EnterPlanMode', 'EnterWorktree', 'ExitPlanMode', 'ExitWorktree', 'Glob',
  'Grep', 'ListAgents', 'ListConnectors', 'ListMcpResourcesTool', 'ListPlugins', 'ListSkills', 'LSP',
  'McpEvents', 'Monitor', 'NotebookEdit', 'PowerShell', 'propose_skills', 'PushNotification', 'Read',
  'ReadMcpResourceTool', 'ReadNotifications', 'RemoteTrigger', 'REPL', 'ReportFindings', 'ScheduleWakeup',
  'SearchMcpRegistry', 'SearchPlugins', 'SearchSkills', 'SendMessage', 'SendUserFile', 'ShareOnboardingGuide',
  'Skill', 'SubagentHandback', 'SuggestConnectors', 'SuggestPluginInstall', 'SuggestSkills', 'TaskCreate',
  'TaskGet', 'TaskList', 'TaskStop', 'TaskUpdate', 'TodoWrite', 'ToolSearch', 'WaitForMcpServers',
  'WebFetch', 'WebSearch', 'Workflow', 'Write',
] as const;

/** The known spelling of a tool name that is wrong only in letter case, or null. */
export function caseMistake(tool: string): string | null {
  if ((KNOWN_TOOLS as readonly string[]).includes(tool)) return null;
  return KNOWN_TOOLS.find((known) => known.toLowerCase() === tool.toLowerCase()) ?? null;
}

export type Answer = 'allow' | 'ask' | 'deny';
export type Outcome = Answer | 'none';

/** One rule, as the engine uses it after loading. */
export type Rule = {
  id: string;
  tools: string[];
  /** What the rule looks at: a command, a path, or the whole tool. */
  target: { kind: 'command'; text: string } | { kind: 'path'; text: string } | { kind: 'tool' };
  /** The ladder step: exact (top), pattern with `*`, whole tool (bottom). */
  rung: 'exact' | 'pattern' | 'tool';
  decision: Answer;
  locked: boolean;
  reason: string;
  line: number | null;
};

export type Problem = { line: number | null; rule: string | null; message: string };

export type LoadedRules = { ok: true; rules: Rule[] } | { ok: false; problems: Problem[] };

export const ID_FORMAT = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const toolName = v.pipe(v.string(), v.regex(/^[^\s*]+$/));
const text = v.pipe(v.string(), v.minLength(1));

export const ruleSchema = v.strictObject({
  id: v.pipe(v.string(), v.regex(ID_FORMAT)),
  tool: v.union([toolName, v.pipe(v.array(toolName), v.minLength(1))]),
  command: v.optional(text),
  path: v.optional(text),
  decision: v.picklist(['allow', 'ask', 'deny']),
  locked: v.optional(v.boolean()),
  reason: v.pipe(
    v.string(),
    v.check((value) => value.trim() !== ''),
  ),
});

export const fileSchema = v.strictObject({
  version: v.literal(1),
  rules: v.array(v.unknown()), // each rule is checked on its own, for one problem per rule
});

/** Our own words for a schema problem on one key. Never the library's message: it quotes values. */
export const keyMessages: Record<string, string> = {
  version: 'version is required and must be 1',
  rules: 'rules is required and must be a list',
  id: 'id is required and may use only a-z, 0-9 and single dashes',
  tool: 'tool is required: one exact tool name, or a list of them (no spaces, no *)',
  command: 'command must be text',
  path: 'path must be text',
  decision: 'decision is required and must be allow, ask or deny',
  locked: 'locked must be true or false',
  reason: 'reason is required and must be text',
};

// The call, checked on the way in. `kind` and `tool` must agree, so a call
// cannot dodge the command or path rules by claiming to be another kind.
const isFileTool = (tool: string): boolean => (FILE_TOOLS as readonly string[]).includes(tool);

/**
 * One word of a command, in pieces. `null` is an unknown piece: a value that
 * exists only when the line runs, such as `$FOLDER`. `['/Users/dev/', null]` is
 * a known start with an unknown end.
 */
const wordSchema = v.array(v.nullable(v.pipe(v.string(), v.excludes(UNKNOWN))));

/** One way to write a command. `assign` is the `VAR=x` in front. */
const formSchema = v.strictObject({ assign: v.array(wordSchema), words: v.array(wordSchema) });

export const callSchema = v.variant('kind', [
  v.strictObject({
    kind: v.literal('bash'),
    /** `forms[0]` is the command as written; the others have wrappers such as `sudo` removed. */
    commands: v.array(v.strictObject({ forms: v.pipe(v.array(formSchema), v.minLength(1)) })),
    /** Paths are absolute, unless they start with an unknown piece. */
    files: v.array(
      v.strictObject({
        access: v.picklist(['Read', 'Write']),
        path: wordSchema,
        from: v.picklist(['redirect', 'argument', 'guess']),
      }),
    ),
    /** Set when the line could not be understood. The engine then denies. */
    problem: v.optional(v.picklist(['syntax', 'unsupported', 'too-long', 'too-deep'])),
  }),
  v.strictObject({ kind: v.literal('file'), tool: v.picklist(FILE_TOOLS), path: v.string() }),
  v.strictObject({
    kind: v.literal('other'),
    tool: v.pipe(
      toolName,
      v.check((tool) => tool !== BASH && !isFileTool(tool)),
    ),
  }),
]);

export type ToolCall = v.InferOutput<typeof callSchema>;
export type BashCall = Extract<ToolCall, { kind: 'bash' }>;
export type Command = BashCall['commands'][number];
export type Form = v.InferOutput<typeof formSchema>;
export type FileUse = BashCall['files'][number];
export type Word = v.InferOutput<typeof wordSchema>;

export const whereSchema = v.strictObject({
  cwd: v.pipe(v.string(), v.startsWith('/')),
  home: v.pipe(v.string(), v.startsWith('/')),
});

export type Where = v.InferOutput<typeof whereSchema>;

export { isFileTool };
