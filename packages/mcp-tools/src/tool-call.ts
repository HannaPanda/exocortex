import { type HeldCall } from './ask-person.js';
import { JSON_RPC_ERROR_CODES, type JsonRpcRequest, type JsonRpcResponse } from './json-rpc.js';
import { type AnyToolDefinition, type ToolResult } from './tool.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function toMcpResult(result: ToolResult): Record<string, unknown> {
  return {
    content: [
      { type: 'text', text: result.text },
      // MCP's own content type for a picture (issue #204): a client that
      // speaks to a multimodal model hands it over as an image, not as text.
      ...(result.images ?? []).map((image) => ({
        type: 'image',
        data: image.data,
        mimeType: image.mimeType,
      })),
    ],
    structuredContent: result.data,
    isError: result.isError ?? false,
  };
}

/**
 * `tools/call`: finds the tool, has the person asked where they want to be
 * (issue #445), and runs it. A call without an id is run and not answered.
 */
export function createToolCallAnswerer(input: {
  byName: ReadonlyMap<string, AnyToolDefinition>;
  callTool: (
    tool: AnyToolDefinition,
    rawInput: unknown,
    options: { confirmed: boolean },
  ) => Promise<ToolResult>;
  heldForPerson: (request: JsonRpcRequest, tool: AnyToolDefinition) => Promise<HeldCall>;
}): (request: JsonRpcRequest) => Promise<JsonRpcResponse | null> {
  return async (request) => {
    const { id } = request;
    const params = isRecord(request.params) ? request.params : {};
    const name = typeof params.name === 'string' ? params.name : '';
    const tool = input.byName.get(name);
    if (tool === undefined) {
      if (id === undefined || id === null) return null;
      const error = { code: JSON_RPC_ERROR_CODES.invalidParams, message: `Unknown tool: ${name}` };
      return { jsonrpc: '2.0', id, error };
    }

    const held = await input.heldForPerson(request, tool);
    let result: unknown;
    if (held.state === 'ask') {
      result = held.result;
    } else if (held.state === 'refused') {
      result = toMcpResult(held.result);
    } else {
      const confirmed = held.state === 'confirmed';
      const ran = await input.callTool(tool, params.arguments ?? {}, { confirmed });
      // The description announces two calls, and the model saw only one.
      const text = confirmed
        ? `${ran.text}\n\n(Die Person hat der Rückfrage im Programm zugestimmt.)`
        : ran.text;
      result = toMcpResult({ ...ran, text });
    }
    return id === undefined || id === null ? null : { jsonrpc: '2.0', id, result };
  };
}
