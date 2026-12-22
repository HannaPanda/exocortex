import {
  CALL_APPROVAL_TOOL_NAME,
  CODE_EXECUTION_TOOL_NAME,
  type UntrustedOrigin,
} from '@exocortex/contracts';
import { type AnyToolDefinition } from '@exocortex/mcp-tools';

import { type CreateToolRunnerInput, type ToolCallOutcome } from './tool-runner';

/**
 * `exo_chat_call_approval`: lays a call this run froze before the person
 * (issue #427). Only the number travels; the tool and the values are the ones
 * the loop kept when it refused them.
 */
async function presentFrozenCall(
  input: CreateToolRunnerInput,
  args: unknown,
  correlationId: string,
): Promise<ToolCallOutcome> {
  const call =
    typeof args === 'object' && args !== null && 'call' in args && typeof args.call === 'number'
      ? args.call
      : null;
  if (input.callApprovals == null || call === null) {
    return {
      text: 'Dieser Lauf kann keinen Aufruf zur Freigabe vorlegen.',
      isError: true,
      refused: false,
      failureCode: 'call_not_presentable',
    };
  }
  return input.callApprovals.present(call, correlationId);
}

/** Named although switched off: said as that, so the model does not try again. */
export function codeExecutionOff(): ToolCallOutcome {
  return {
    text:
      'Python ist in diesem Arbeitsbereich nicht eingeschaltet. Rechne nichts Größeres im Kopf ' +
      'aus: sag, dass die Zahl ungeprüft ist.',
    isError: true,
    refused: true,
    failureCode: 'code_off',
  };
}

/** The tools the loop answers itself, without a route behind them; null for every other one. */
export function answeredByLoop(call: {
  input: CreateToolRunnerInput;
  tool: AnyToolDefinition;
  args: unknown;
  untrustedOrigins: readonly UntrustedOrigin[];
  correlationId: string;
}): Promise<ToolCallOutcome> | null {
  const { input, args, untrustedOrigins, correlationId } = call;
  switch (call.tool.name) {
    // The number names a call the loop froze, never values (issue #427).
    case CALL_APPROVAL_TOOL_NAME:
      return presentFrozenCall(input, args, correlationId);
    case CODE_EXECUTION_TOOL_NAME:
      return (
        input.codeExecution?.execute({ args, untrustedOrigins, correlationId }) ??
        Promise.resolve(codeExecutionOff())
      );
    default:
      return null;
  }
}
