// The command line and, later, the hook. Plan 01 only sets up the package.
import { version as engineVersion } from '@agent-checkpost/engine';

export function versions(): { cli: string; engine: string } {
  return { cli: '0.0.0', engine: engineVersion() };
}
