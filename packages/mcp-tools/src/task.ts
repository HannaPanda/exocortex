import { type RenderJob, renderJobResponseSchema } from '@exocortex/contracts';

import { type ExocortexApiClient, ExocortexApiError } from './client.js';
import { JSON_RPC_ERROR_CODES, type JsonRpcRequest, type JsonRpcResponse } from './json-rpc.js';
import { clientCapabilitiesOf, TASKS_EXTENSION } from './modern.js';
import { type AnyToolDefinition, type ToolResult } from './tool.js';
import { toMcpResult } from './tool-result.js';
import { describeJob, renderStartTool } from './tools/render.js';

/**
 * A PDF export as an MCP task (issue #446, ADR-152).
 *
 * The client gets a handle instead of an answer, asks for itself how far the
 * export is and hands the finished file to the model. Nothing is kept for it
 * here: the handle names the export's own row, and every question about it is
 * the ordinary REST call as the caller, so the rights are asked every time and
 * a restart forgets nothing.
 */

const TASK_METHODS: ReadonlySet<string> = new Set(['tasks/get', 'tasks/update', 'tasks/cancel']);
/** An export takes a few seconds to a minute. */
const POLL_INTERVAL_MS = 3_000;
const TASK_ID = /^render:([a-z0-9]{1,64})$/i;

const WAITING: Partial<Record<RenderJob['status'], string>> = {
  PENDING: 'Der PDF-Bau wartet auf seinen Start.',
  RUNNING: 'Das PDF wird gebaut.',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether this server answers anything about tasks: it lists the tool that starts one. */
export function offersTasks(byName: ReadonlyMap<string, AnyToolDefinition>): boolean {
  return byName.has(renderStartTool.name);
}

/**
 * Whether the client of this very request takes a task. Read per request and
 * never remembered: Claude Code leaves the extension out where it could not
 * follow one up, and a handle sent anyway fails there.
 */
export function clientTakesTasks(request: JsonRpcRequest): boolean {
  const { extensions } = clientCapabilitiesOf(request);
  return isRecord(extensions) && isRecord(extensions[TASKS_EXTENSION]);
}

/** The fields every task carries, whichever state it is in. */
function taskBase(job: RenderJob): Record<string, unknown> {
  return {
    taskId: `render:${job.id}`,
    createdAt: job.createdAt,
    lastUpdatedAt: job.finishedAt ?? job.startedAt ?? job.createdAt,
    // The row stays until somebody deletes it, so the handle does too.
    ttlMs: null,
    pollIntervalMs: POLL_INTERVAL_MS,
  };
}

/**
 * The export as the extension words it. A build that failed is a *completed*
 * task whose result is an error: `failed` is reserved for a protocol error.
 */
function toTask(job: RenderJob): Record<string, unknown> {
  const base = taskBase(job);
  const waiting = WAITING[job.status];
  if (waiting !== undefined) return { ...base, status: 'working', statusMessage: waiting };
  if (job.status === 'CANCELLED') {
    return { ...base, status: 'cancelled', statusMessage: 'Der PDF-Bau wurde abgebrochen.' };
  }
  const failed = job.status === 'FAILED';
  const hint = failed ? '\nDie ausführliche Begründung steht in exo_render_log.' : '';
  return {
    ...base,
    status: 'completed',
    result: toMcpResult({ text: `${describeJob(job)}${hint}`, isError: failed, data: { job } }),
  };
}

/**
 * The handle for a call that has just started an export, or `null` where the
 * ordinary answer goes out: another tool, a client that takes no task, a
 * refusal, or a PDF that was there already.
 */
export function taskForCall(
  request: JsonRpcRequest,
  tool: AnyToolDefinition,
  ran: ToolResult,
): Record<string, unknown> | null {
  if (tool.name !== renderStartTool.name || ran.isError === true) return null;
  if (!clientTakesTasks(request)) return null;
  const started = renderJobResponseSchema.safeParse(ran.data);
  if (!started.success || WAITING[started.data.job.status] === undefined) return null;
  return { ...toTask(started.data.job), resultType: 'task' };
}

/** Reads the export behind a task, or cancels it first. */
async function readJob(
  client: ExocortexApiClient,
  jobId: string,
  cancel: boolean,
): Promise<RenderJob> {
  const path = `/api/render/jobs/${jobId}`;
  const read = (): Promise<{ job: RenderJob }> =>
    client.request({ method: 'GET', path, responseSchema: renderJobResponseSchema });
  if (!cancel) return (await read()).job;
  try {
    const answer = await client.request({
      method: 'POST',
      path: `${path}/cancel`,
      responseSchema: renderJobResponseSchema,
    });
    return answer.job;
  } catch (error) {
    // Finished in the meantime: cancelling is a wish, and it came too late.
    if (error instanceof ExocortexApiError && error.status === 409) return (await read()).job;
    throw error;
  }
}

/**
 * `tasks/get`, `tasks/cancel` and `tasks/update`; `null` for any other method.
 *
 * An export asks nobody anything, so an update is acknowledged and changes
 * nothing. A task of somebody else, a deleted one and an invented one read the
 * same.
 */
export async function answerTaskMethod(
  client: ExocortexApiClient,
  request: JsonRpcRequest,
): Promise<JsonRpcResponse | null> {
  const { id, method } = request;
  if (id === undefined || id === null || !TASK_METHODS.has(method)) return null;
  const refuse = (code: number, message: string): JsonRpcResponse => ({
    jsonrpc: '2.0',
    id,
    error: { code, message },
  });

  const params = isRecord(request.params) ? request.params : {};
  const taskId = typeof params.taskId === 'string' ? params.taskId : '';
  const jobId = TASK_ID.exec(taskId)?.[1];
  if (jobId === undefined) {
    return refuse(JSON_RPC_ERROR_CODES.invalidParams, 'Unknown task');
  }
  try {
    const job = await readJob(client, jobId, method === 'tasks/cancel');
    return { jsonrpc: '2.0', id, result: method === 'tasks/get' ? toTask(job) : {} };
  } catch (error) {
    if (!(error instanceof ExocortexApiError)) throw error;
    return error.status === 404 || error.status === 403
      ? refuse(JSON_RPC_ERROR_CODES.invalidParams, 'Unknown task')
      : refuse(JSON_RPC_ERROR_CODES.internalError, `The task could not be read (${error.code})`);
  }
}
