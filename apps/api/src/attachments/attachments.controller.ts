import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import { type FastifyReply, type FastifyRequest } from 'fastify';

import { type VerifiedSession } from '@exocortex/auth';
import { type ApiEnv } from '@exocortex/config';
import {
  type AttachmentDownloadUrlResponse,
  attachmentDownloadUrlResponseSchema,
  type AttachmentImageQuery,
  attachmentImageQuerySchema,
  type AttachmentImageResponse,
  attachmentImageResponseSchema,
  type AttachmentTextCorrectionInput,
  attachmentTextCorrectionInputSchema,
  type AttachmentTextInfoResponse,
  attachmentTextInfoResponseSchema,
  type AttachmentTextReadQuery,
  attachmentTextReadQuerySchema,
  type AttachmentTextReadResponse,
  attachmentTextReadResponseSchema,
  type AttachmentTextResponse,
  attachmentTextResponseSchema,
  type CopyAttachmentRequest,
  copyAttachmentRequestSchema,
  type EditImageRequest,
  editImageRequestSchema,
  type EditImageResponse,
  editImageResponseSchema,
  type UploadAttachmentFromUrlRequest,
  uploadAttachmentFromUrlRequestSchema,
  type UploadAttachmentResponse,
  uploadAttachmentResponseSchema,
} from '@exocortex/contracts';

import { type AuthenticatedRequest, CurrentSession } from '../auth/session.guard';
import { AppError } from '../common/app-error';
import { currentCorrelationId } from '../common/correlation';
import { API_ENV } from '../common/logger.provider';
import { readUploadedFile } from '../common/multipart';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { AttachmentsService } from './attachments.service';
import { DirectDownloadsService } from './direct-downloads.service';
import { rangeRequestOf, sendStoredFile } from './file-reply';
import { ImageEditService } from './image-edit.service';

/**
 * Multipart uploads are read through `@fastify/multipart`, which enforces the
 * size limit while streaming, so an oversized file never reaches memory in full.
 */
@ApiTags('attachments')
@Controller('api')
export class AttachmentsController {
  constructor(
    private readonly attachments: AttachmentsService,
    private readonly imageEdits: ImageEditService,
    private readonly directDownloads: DirectDownloadsService,
    @Inject(API_ENV) private readonly env: ApiEnv,
  ) {}

  @Post('workspaces/:workspaceId/attachments')
  @ApiConsumes('multipart/form-data')
  @ApiOkResponse({ schema: openApiResponseSchema(uploadAttachmentResponseSchema) })
  async upload(
    @CurrentSession() session: VerifiedSession,
    @Param('workspaceId') workspaceId: string,
    @Req() request: FastifyRequest,
  ): Promise<UploadAttachmentResponse> {
    const file = await readUploadedFile(request, this.env.MAX_UPLOAD_BYTES);
    const documentId = file.fields.documentId ?? '';
    // A FILES column of the row `documentId` is (issue #245). Like the page,
    // a form field sent before the file part.
    const propertyId = file.fields.propertyId ?? '';

    return this.attachments.upload({
      workspaceId,
      userId: session.userId,
      documentId: documentId.length > 0 ? documentId : null,
      propertyId: propertyId.length > 0 ? propertyId : null,
      filename: file.filename,
      declaredMimeType: file.declaredMimeType,
      body: file.body,
      correlationId: currentCorrelationId(),
    });
  }

  /**
   * The same upload, given an address instead of the bytes (issue #117).
   *
   * Its own route rather than a field on the multipart one: that endpoint reads
   * a stream and this one makes an outgoing request, and a body that is
   * sometimes a file and sometimes JSON is two endpoints wearing one name.
   */
  @Post('workspaces/:workspaceId/attachments/from-url')
  @ApiBody({ schema: openApiSchema(uploadAttachmentFromUrlRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(uploadAttachmentResponseSchema) })
  async uploadFromUrl(
    @CurrentSession() session: VerifiedSession,
    @Param('workspaceId') workspaceId: string,
    @Body(zodPipe(uploadAttachmentFromUrlRequestSchema)) body: UploadAttachmentFromUrlRequest,
  ): Promise<UploadAttachmentResponse> {
    return this.attachments.uploadFromUrl({
      workspaceId,
      userId: session.userId,
      request: body,
      correlationId: currentCorrelationId(),
    });
  }

  /**
   * `?variant=preview` asks for the downscaled copy of an image and falls back
   * to the original when there is none, so a renderer can ask for it
   * unconditionally and never has to know whether one was made.
   *
   * A `Range` header is answered with 206 and only those bytes (issue #272,
   * ADR-126): that is what lets a video player start a large film at once and
   * seek in it. Each such request is authorized afresh.
   *
   * `?direct=1` answers with a redirect to a short-lived signed storage
   * address instead (ADR-126): the browser's "save" links use it, so a file
   * of several GB is fetched from the storage rather than through this
   * process. A download is one request, so the address only has to be valid
   * when it starts. Neither answer may be kept by any cache.
   */
  @Get('attachments/:attachmentId/download')
  async download(
    @CurrentSession() session: VerifiedSession,
    @Param('attachmentId') attachmentId: string,
    @Query() query: { variant?: string; direct?: string },
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const which = query.variant === 'preview' ? 'preview' : 'original';
    // A signed storage address is a credential of its own for five minutes,
    // and a signed-in app mints none (issue #434, ADR-138): it reads the
    // file through this checked route instead.
    if (
      query.direct === '1' &&
      (request as AuthenticatedRequest).exocortexCredential === 'app_token'
    ) {
      throw new AppError(
        'api_token_insufficient_scope',
        'A signed-in app reads a file through this route, not a signed address',
      );
    }
    if (query.direct === '1') {
      const signed = await this.directDownloads.create({
        attachmentId,
        userId: session.userId,
        variant: which,
      });
      void reply
        .code(302)
        .headers({
          location: signed.url,
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
        })
        .send();
      return;
    }
    const file = await this.attachments.openDownload(
      attachmentId,
      session.userId,
      which,
      rangeRequestOf(request.headers),
    );
    sendStoredFile(reply, file, 'attachment');
  }

  /**
   * The same signed storage address as JSON, for a client that fetches the
   * file itself: an agent's script, a player elsewhere (`exo_attachment_download_url`).
   * A GET, so it is a read by request class; it stores nothing.
   */
  @Get('attachments/:attachmentId/download-url')
  @ApiOkResponse({ schema: openApiResponseSchema(attachmentDownloadUrlResponseSchema) })
  async downloadUrl(
    @CurrentSession() session: VerifiedSession,
    @Param('attachmentId') attachmentId: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AttachmentDownloadUrlResponse> {
    void reply.header('cache-control', 'no-store');
    return this.directDownloads.create({
      attachmentId,
      userId: session.userId,
      variant: 'original',
    });
  }

  /**
   * An image as Base64 pixels, scaled to `maxEdge` when it is larger
   * (issue #204). JSON rather than a stream, because this is the read an
   * agent's tool makes, and every tool speaks JSON to this API (ADR-014).
   */
  @Get('attachments/:attachmentId/image')
  @ApiOkResponse({ schema: openApiResponseSchema(attachmentImageResponseSchema) })
  async image(
    @CurrentSession() session: VerifiedSession,
    @Param('attachmentId') attachmentId: string,
    @Query(zodPipe(attachmentImageQuerySchema)) query: AttachmentImageQuery,
  ): Promise<AttachmentImageResponse> {
    return this.attachments.readImage(attachmentId, session.userId, query.maxEdge);
  }

  /**
   * A cropped, turned or mirrored copy of a picture, stored as a new
   * attachment on the same page (issue #311). The original is left as it is.
   */
  @Post('attachments/:attachmentId/edit')
  @ApiBody({ schema: openApiSchema(editImageRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(editImageResponseSchema) })
  async editImage(
    @CurrentSession() session: VerifiedSession,
    @Param('attachmentId') attachmentId: string,
    @Body(zodPipe(editImageRequestSchema)) body: EditImageRequest,
  ): Promise<EditImageResponse> {
    return this.imageEdits.editImage({
      attachmentId,
      userId: session.userId,
      edit: body,
      correlationId: currentCorrelationId(),
    });
  }

  /**
   * A copy of a file onto a page (issue #350): a chat picture becomes part of
   * a page this way. The original is left as it is.
   */
  @Post('attachments/:attachmentId/copy')
  @ApiBody({ schema: openApiSchema(copyAttachmentRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(uploadAttachmentResponseSchema) })
  async copy(
    @CurrentSession() session: VerifiedSession,
    @Param('attachmentId') attachmentId: string,
    @Body(zodPipe(copyAttachmentRequestSchema)) body: CopyAttachmentRequest,
  ): Promise<UploadAttachmentResponse> {
    return this.imageEdits.copyToPage({
      attachmentId,
      documentId: body.documentId,
      userId: session.userId,
      correlationId: currentCorrelationId(),
    });
  }

  @Delete('attachments/:attachmentId')
  @HttpCode(204)
  async remove(
    @CurrentSession() session: VerifiedSession,
    @Req() request: AuthenticatedRequest,
    @Param('attachmentId') attachmentId: string,
  ): Promise<void> {
    await this.attachments.delete({
      attachmentId,
      userId: session.userId,
      byRun: request.exocortexCredential === 'service_token',
      correlationId: currentCorrelationId(),
    });
  }

  /**
   * The text, or with a budget or a stretch named, that stretch or its map
   * (issue #133, ADR-101). Without query the whole text, as it always was.
   */
  @Get('attachments/:attachmentId/text')
  @ApiQuery({ name: 'maxChars', required: false })
  @ApiQuery({ name: 'maxEntries', required: false })
  @ApiQuery({ name: 'fromPage', required: false })
  @ApiQuery({ name: 'toPage', required: false })
  @ApiQuery({ name: 'fromChar', required: false })
  @ApiQuery({ name: 'toChar', required: false })
  @ApiQuery({ name: 'find', required: false })
  @ApiOkResponse({ schema: openApiResponseSchema(attachmentTextReadResponseSchema) })
  async text(
    @CurrentSession() session: VerifiedSession,
    @Param('attachmentId') attachmentId: string,
    @Query(zodPipe(attachmentTextReadQuerySchema)) query: AttachmentTextReadQuery,
  ): Promise<AttachmentTextReadResponse> {
    return this.attachments.getText(attachmentId, session.userId, currentCorrelationId(), query);
  }

  /**
   * Everything the route above returns except the text, and without starting an
   * extraction. This is the read a rendered PDF block performs.
   */
  @Get('attachments/:attachmentId/text/info')
  @ApiOkResponse({ schema: openApiResponseSchema(attachmentTextInfoResponseSchema) })
  async textInfo(
    @CurrentSession() session: VerifiedSession,
    @Param('attachmentId') attachmentId: string,
  ): Promise<AttachmentTextInfoResponse> {
    return this.attachments.getTextInfo(attachmentId, session.userId);
  }

  /**
   * Forces a fresh extraction even when the attachment is already `ready`
   * (issue #2). `GET .../text` is deliberately idempotent and never does
   * this; a person unhappy with a *successful but wrong* extraction has to
   * ask for this explicitly.
   */
  @Post('attachments/:attachmentId/text/reextract')
  @ApiOkResponse({ schema: openApiResponseSchema(attachmentTextResponseSchema) })
  async reextractText(
    @CurrentSession() session: VerifiedSession,
    @Param('attachmentId') attachmentId: string,
  ): Promise<AttachmentTextResponse> {
    return this.attachments.forceReextract(attachmentId, session.userId, currentCorrelationId());
  }

  /**
   * Writes, or with `text: null` clears, a human correction of the extracted
   * text (issue #2). The only write path `extractedText` has ever had.
   */
  @Patch('attachments/:attachmentId/text')
  @ApiBody({ schema: openApiSchema(attachmentTextCorrectionInputSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(attachmentTextResponseSchema) })
  async correctText(
    @CurrentSession() session: VerifiedSession,
    @Param('attachmentId') attachmentId: string,
    @Body(zodPipe(attachmentTextCorrectionInputSchema)) body: AttachmentTextCorrectionInput,
  ): Promise<AttachmentTextResponse> {
    return this.attachments.correctText(
      attachmentId,
      session.userId,
      body.text,
      currentCorrelationId(),
    );
  }
}
