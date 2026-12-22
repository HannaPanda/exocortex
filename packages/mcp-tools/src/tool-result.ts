import { type ToolResult } from './tool.js';

/** A tool's answer in the shape `tools/call` returns. */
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
