import type { CallEstimate } from '../core/platforms.ts';

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "About 4 agent runs", "About 13–26 agent runs", or "No subagent runs" for human-only flows. */
export function agentRunsLabel(calls: CallEstimate): string {
  if (calls.baseCalls === 0 && calls.maxCallsWithRetries === 0) {
    return 'No subagent runs';
  }
  if (calls.maxCallsWithRetries > calls.baseCalls) {
    return `About ${calls.baseCalls}–${calls.maxCallsWithRetries} agent runs`;
  }
  return `About ${plural(calls.baseCalls, 'agent run')}`;
}

export function agentRunsExplanation(calls: CallEstimate): string {
  if (calls.baseCalls === 0 && calls.maxCallsWithRetries === 0) {
    return 'Pauses for you — no separate agent runs needed.';
  }
  if (calls.maxCallsWithRetries > calls.baseCalls) {
    if (calls.hasVariableItems && calls.hasRetries) {
      return `An estimate: around ${calls.baseCalls} agent runs on a typical pass, up to ${calls.maxCallsWithRetries} depending on item count and retries.`;
    }
    if (calls.hasVariableItems) {
      return `An estimate: around ${calls.baseCalls} agent runs for a small list, up to ${calls.maxCallsWithRetries} at the item limit.`;
    }
    return `An estimate: ${calls.baseCalls} agent runs on a first pass, up to ${calls.maxCallsWithRetries} if a reviewer sends work back.`;
  }
  return `An estimate: ${plural(calls.baseCalls, 'agent run')} for one complete pass.`;
}
