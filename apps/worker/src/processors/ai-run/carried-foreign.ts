import {
  addForeignMark,
  foreignContextPart,
  type ForeignMark,
  type ForeignMarkSource,
  markToolName,
  parseForeignOrigins,
  type UntrustedOrigin,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';

/**
 * Messages read to find where the carried foreign text came from. Each source
 * is named by its first message and counted, so the oldest are the ones that
 * matter; a conversation with more than this still marks the run with every
 * origin, through the distinct query below.
 */
const MARKING_MESSAGES_READ = 500;

interface MarkingMessage {
  role: string;
  isSummary: boolean;
  toolName: string | null;
  untrustedOrigin: string | null;
  createdAt: Date;
}

/**
 * Where one stored message's foreign text came from (issue #428): a person
 * never writes one, so a user message carrying an origin is the text a work
 * item hands its run (its goal, a report, a working state, a part's result).
 */
function markSourceOf(message: MarkingMessage): ForeignMarkSource {
  const at = message.createdAt.toISOString();
  if (message.role === 'USER') return { via: 'work_item', at };
  if (message.isSummary) return { via: 'conversation', message: 'summary', tool: null, at };
  if (message.role === 'TOOL') {
    return {
      via: 'conversation',
      message: 'tool_answer',
      tool: message.toolName === null ? null : markToolName(message.toolName),
      at,
    };
  }
  return { via: 'conversation', message: 'message', tool: null, at };
}

/** A mark as its place knows it: without origin and count. */
function markSource(mark: ForeignMark): ForeignMarkSource {
  switch (mark.via) {
    case 'tool_call':
      return { via: mark.via, tool: mark.tool, call: mark.call };
    case 'context':
      return { via: mark.via, part: mark.part };
    case 'conversation':
      return { via: mark.via, message: mark.message, tool: mark.tool, at: mark.at };
    case 'work_item':
      return { via: mark.via, at: mark.at };
  }
}

/**
 * The foreign text a run inherits from its conversation (issue #397,
 * ADR-030): a tool answer an earlier run fenced, a summary of such answers,
 * or a work item's first message that hands on a report written after
 * foreign text. All of it is in this run's context before its first turn, so
 * the run starts as if it had read it itself. Only the messages still in the
 * context count; `/clear` and a compaction retire them.
 *
 * Returned as marks (issue #428): each source with the time of its first
 * message and how many there are, so a refused write can name them.
 */
export async function carriedForeignMarks(
  prisma: PrismaClient,
  conversationId: string | null,
): Promise<ForeignMark[]> {
  if (conversationId === null) return [];
  const where = { conversationId, supersededAt: null, untrustedOrigin: { not: null } };
  const rows = await prisma.aiConversationMessage.findMany({
    where,
    select: {
      role: true,
      isSummary: true,
      toolName: true,
      untrustedOrigin: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'asc' },
    take: MARKING_MESSAGES_READ,
  });
  const marks: ForeignMark[] = [];
  for (const row of rows) {
    const [origin] = parseForeignOrigins(row.untrustedOrigin ?? []);
    if (origin !== undefined) addForeignMark(marks, origin, markSourceOf(row));
  }
  if (rows.length === MARKING_MESSAGES_READ) {
    // Beyond what was read: an origin only later messages carry still marks,
    // named by its own first message.
    for (const origin of await carriedForeignOrigins(prisma, conversationId)) {
      if (marks.some((mark) => mark.origin === origin)) continue;
      const first = await prisma.aiConversationMessage.findFirst({
        where: { ...where, untrustedOrigin: origin },
        select: {
          role: true,
          isSummary: true,
          toolName: true,
          untrustedOrigin: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
      });
      if (first !== null) addForeignMark(marks, origin, markSourceOf(first));
    }
  }
  return marks;
}

/** The origins alone, one each, for the readers that need no more. */
export async function carriedForeignOrigins(
  prisma: PrismaClient,
  conversationId: string | null,
): Promise<UntrustedOrigin[]> {
  if (conversationId === null) return [];
  const rows = await prisma.aiConversationMessage.findMany({
    where: { conversationId, supersededAt: null, untrustedOrigin: { not: null } },
    select: { untrustedOrigin: true },
    distinct: ['untrustedOrigin'],
  });
  return parseForeignOrigins(rows.flatMap((row) => row.untrustedOrigin ?? []));
}

/** The two parts that bring a requester's foreign pictures and files into the prompt. */
const UPLOADS = {
  page: { via: 'context', part: 'page_images' },
  chat: { via: 'context', part: 'chat_images' },
} as const satisfies Record<string, ForeignMarkSource>;

/**
 * Everything foreign in the prompt before the first turn marks the run
 * before the model sees it: the page's and the chat's uploaded files (issue
 * #56, #223; foreign unless the requester's own upload, screened clean,
 * ADR-096, ADR-102), the foreign text the system prompt carries (issue #425:
 * an open or pinned calendar mirror, a pinned search's snippet out of a
 * file), and what earlier runs of the conversation carried in. Each mark
 * names the part it came from (issue #428). Returns the carried origins,
 * which the context record names; the prompt's own are on its sections.
 */
export async function noteForeignBeforeFirstTurn(
  prisma: PrismaClient,
  run: { conversationId: string | null },
  runner: {
    noteUntrustedContent(origin: UntrustedOrigin, source?: ForeignMarkSource): void;
  } | null,
  prompt: {
    /** Whether the open page's pictures and files are foreign for the requester. */
    pageFiles: boolean;
    /** Whether the chat's own pictures and files are. */
    chatFilesForeign: boolean;
    /** The system prompt's parts; a foreign one names its origins (`PromptSection`). */
    promptSections: readonly { key: string; foreignOrigins?: readonly UntrustedOrigin[] }[];
  },
): Promise<UntrustedOrigin[]> {
  if (prompt.pageFiles) runner?.noteUntrustedContent('attachment', UPLOADS.page);
  if (prompt.chatFilesForeign) runner?.noteUntrustedContent('attachment', UPLOADS.chat);
  for (const section of prompt.promptSections) {
    for (const origin of section.foreignOrigins ?? []) {
      runner?.noteUntrustedContent(origin, {
        via: 'context',
        part: foreignContextPart(section.key),
      });
    }
  }
  const carried = await carriedForeignMarks(prisma, run.conversationId);
  for (const mark of carried) {
    // Every message of a source counts, so the refusal says how many there are.
    for (let index = 0; index < mark.count; index += 1) {
      runner?.noteUntrustedContent(mark.origin, markSource(mark));
    }
  }
  return [...new Set(carried.map((mark) => mark.origin))];
}
