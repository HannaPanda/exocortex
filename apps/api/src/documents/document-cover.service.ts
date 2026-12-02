import { Inject, Injectable } from '@nestjs/common';

import { assertPolicy, canEditDocument, WorkspaceAccessService } from '@exocortex/auth';
import {
  type DocumentSummary,
  type GenerateDocumentCoverResponse,
  QUEUE_NAMES,
} from '@exocortex/contracts';
import { type PrismaClient } from '@exocortex/database';
import { type ProseMirrorNode } from '@exocortex/editor';
import { QueueRegistry } from '@exocortex/queue';

import { AttachmentsService } from '../attachments/attachments.service';
import { requireUploadRole } from '../attachments/upload-access';
import { AppError } from '../common/app-error';
import { confinedMembershipWhere, currentAiRunId } from '../common/correlation';
import { PRISMA, QUEUES } from '../platform/platform.module';
import { SettingsService } from '../platform/settings.service';

import { composeCoverPrompt } from './cover-context';
import { type CoverPayer, resolveCoverPayer } from './cover-payer';
import { DocumentsService } from './documents.service';

/**
 * Uploading a cover image in one call.
 *
 * The image itself is an ordinary attachment — the same upload, the same
 * magic-byte check, the same access control — so this service only does the
 * three things that make it a cover: reject anything that is not an image,
 * mark the file as cover-only so maintenance may collect it once it stops
 * being one, and point the page at it.
 *
 * Setting an *existing* attachment as the cover needs none of this and goes
 * through `PATCH /api/documents/:id` like every other page property.
 */
@Injectable()
export class DocumentCoverService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(QUEUES) private readonly queues: QueueRegistry,
    private readonly access: WorkspaceAccessService,
    private readonly attachments: AttachmentsService,
    private readonly documents: DocumentsService,
    private readonly settings: SettingsService,
  ) {}

  async uploadAndSet(input: {
    documentId: string;
    userId: string;
    filename: string;
    declaredMimeType: string | undefined;
    body: Buffer;
    correlationId: string;
  }): Promise<DocumentSummary> {
    const context = await this.access.requireDocumentContext(input.documentId, input.userId);
    assertPolicy(canEditDocument(context.role, context.document));

    const uploaded = await this.attachments.upload({
      workspaceId: context.workspaceId,
      userId: input.userId,
      documentId: input.documentId,
      filename: input.filename,
      declaredMimeType: input.declaredMimeType,
      body: input.body,
      correlationId: input.correlationId,
    });

    return this.makeCover(uploaded.attachment, input);
  }

  /**
   * The same, from an address on the web (issue #335): the API fetches the
   * picture through the address check every other import uses (#212), and
   * the browser never loads the foreign address itself.
   */
  async importAndSet(input: {
    documentId: string;
    userId: string;
    url: string;
    correlationId: string;
  }): Promise<DocumentSummary> {
    const context = await this.access.requireDocumentContext(input.documentId, input.userId);
    assertPolicy(canEditDocument(context.role, context.document));

    const imported = await this.attachments.uploadFromUrl({
      workspaceId: context.workspaceId,
      userId: input.userId,
      request: { url: input.url, documentId: input.documentId, filename: null, propertyId: null },
      correlationId: input.correlationId,
    });
    return this.makeCover(imported.attachment, input);
  }

  /** What makes a stored file a cover: an image, marked as cover-only, pointed at. */
  private async makeCover(
    attachment: { id: string; mimeType: string },
    input: { documentId: string; userId: string; correlationId: string },
  ): Promise<DocumentSummary> {
    // The upload accepts every allowed type; a cover is narrower than that. The
    // file is already stored at this point, so a wrong one is removed again
    // rather than left behind as an attachment nobody asked for.
    if (!attachment.mimeType.startsWith('image/')) {
      await this.attachments.delete({
        attachmentId: attachment.id,
        userId: input.userId,
        correlationId: input.correlationId,
      });
      throw AppError.validation('A cover image must be an image file');
    }

    await this.prisma.attachment.update({
      where: { id: attachment.id },
      data: { isCover: true },
    });

    // A new image makes the old crop meaningless, so the position starts over
    // in the middle.
    return this.documents.update({
      documentId: input.documentId,
      userId: input.userId,
      request: { coverAttachmentId: attachment.id, coverPosition: 50 },
      correlationId: input.correlationId,
    });
  }

  /**
   * Queues a cover the AI draws from a prompt.
   *
   * Answers as soon as the job is enqueued. Drawing an image is a slow external
   * call, so it belongs in the worker like every other AI run; the finished
   * picture comes back through the ordinary upload route above, and the page
   * hears about the outcome over `document.cover.generated`.
   *
   * Both gates are checked here rather than in the worker, so a request that
   * cannot succeed is refused while someone is still looking at it.
   *
   * With `pageContext` the prompt also names what the page is about (issue
   * #224): its title, its headings and its summary or opening, cut short
   * (`cover-context.ts`). Composed here, where the page was just authorized,
   * so the job carries the finished prompt and the worker reads no page.
   */
  async requestGeneration(input: {
    documentId: string;
    userId: string;
    prompt: string;
    /** Issue #224: add the page's title, topics and summary or opening. */
    pageContext?: boolean;
    correlationId: string;
  }): Promise<GenerateDocumentCoverResponse> {
    const context = await this.access.requireDocumentContext(input.documentId, input.userId);
    assertPolicy(canEditDocument(context.role, context.document));
    // The finished picture is installed through the ordinary upload above, so
    // its question is asked here too, before anything is paid for: a picture
    // that could never be set must not be drawn (issue #264). Since the
    // addendum to ADR-044 any writing grant on the page carries it, the page
    // alone included; the check stays so the two can never drift apart.
    await requireUploadRole(this.access, {
      workspaceId: context.workspaceId,
      userId: input.userId,
      documentId: input.documentId,
    });

    // Who pays: the page's workspace for a member, the reader's own for
    // somebody who reached the page through a share (issue #264).
    const payer = await this.coverPayer(context, input.userId);

    // The paying workspace's configuration, not the deployment's: whether
    // covers may be drawn and which model draws them are workspace-scoped
    // (ADR-023), and the workspace that pays is the one that decides.
    const settings = await this.settings.getForWorkspace(payer.workspaceId);
    if (!settings['ai.enabled'] || !settings['ai.imageGenerationEnabled']) {
      throw new AppError(
        'ai_image_unavailable',
        'Image generation is switched off for this deployment',
      );
    }
    if (settings['ai.imageModelSlug'] === null) {
      throw new AppError(
        'ai_image_unavailable',
        'No image model is configured for this deployment',
      );
    }

    const composed = input.pageContext === true ? await this.withPageContext(input) : null;
    const prompt = composed?.prompt ?? input.prompt;
    if (prompt.trim().length === 0) {
      throw AppError.validation('The page offers nothing to draw from; describe the picture.');
    }

    await this.queues.enqueue(
      QUEUE_NAMES.documentCover,
      {
        correlationId: input.correlationId,
        documentId: input.documentId,
        workspaceId: context.workspaceId,
        // Only when it differs, so a member's job reads exactly as before.
        ...(payer.workspaceId === context.workspaceId
          ? {}
          : { billingWorkspaceId: payer.workspaceId }),
        userId: input.userId,
        prompt,
      },
      // One attempt: every retry is a second paid image, and the processor
      // reports its own failures rather than throwing, so a retry would only
      // ever repeat an infrastructure problem.
      { attempts: 1 },
    );

    return {
      status: 'pending',
      documentId: input.documentId,
      pageContext: composed?.context ?? null,
    };
  }

  /** The prompt with the page's title, topics and summary or opening added. */
  private async withPageContext(input: { documentId: string; prompt: string }) {
    const page = await this.prisma.document.findUnique({
      where: { id: input.documentId },
      select: {
        title: true,
        content: { select: { proseMirrorJson: true } },
        digest: { select: { summary: true } },
      },
    });
    if (page === null) throw AppError.notFound('Document');
    const json = page.content?.proseMirrorJson;
    return composeCoverPrompt({
      prompt: input.prompt,
      title: page.title,
      summary: page.digest?.summary ?? null,
      document: isProseMirrorNode(json) ? json : null,
    });
  }

  /**
   * The workspace a cover is paid for by (issue #264). The run is read from
   * the signed service token, never from the request, so a run cannot name a
   * workspace of somebody else's to pay with.
   */
  private coverPayer(
    context: Parameters<typeof resolveCoverPayer>[0]['context'],
    userId: string,
  ): Promise<CoverPayer> {
    return resolveCoverPayer(
      { context, userId, runId: currentAiRunId() },
      {
        runWorkspace: (runId) =>
          this.prisma.aiRun.findUnique({
            where: { id: runId },
            select: { workspaceId: true, createdById: true },
          }),
        firstOwnWorkspace: async (ownerId) => {
          // The order of the reader's own list, as `listForUser` keeps it, so
          // this is the workspace the chat panel offers first on a shared page.
          const membership = await this.prisma.workspaceMember.findFirst({
            where: {
              userId: ownerId,
              workspace: { archivedAt: null, isMemory: false },
              ...confinedMembershipWhere(),
            },
            orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
            select: { workspaceId: true },
          });
          return membership?.workspaceId ?? null;
        },
      },
    );
  }
}

/** Materialized JSON is written by the editor package; anything else reads as no content. */
function isProseMirrorNode(value: unknown): value is ProseMirrorNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof (value as { type: unknown }).type === 'string'
  );
}
