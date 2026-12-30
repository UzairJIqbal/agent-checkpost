// The decision engine: a pure function, tool call plus rules in, decision plus reason out.
// No file, network or clock access (see AGENTS.md), so the hook and replay always agree.

export { loadRules } from './load.js';
export { decide, type Decision, type Part } from './decide.js';
export type { Answer, BashCall, LoadedRules, Outcome, Problem, Rule, ToolCall, Where } from './schema.js';

export function version(): string {
  return '0.0.0';
}
