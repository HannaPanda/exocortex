import { Inject, Injectable } from '@nestjs/common';

import { WorkspaceAccessService } from '@exocortex/auth';
import {
  ATTACHMENT_DIRECT_URL_TTL_SECONDS,
  type AttachmentDownloadUrlResponse,
} from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';
import { type ObjectStorage } from '@exocortex/storage';

import { LOGGER } from '../common/logger.provider';
import { OBJECT_STORAGE } from '../platform/platform.module';

import { resolveDownloadable } from './file-reply';

/**
 * Signed addresses straight to the storage (issue #272, ADR-126).
 *
 * An address is issued only after the same check as a download
 * (`resolveDownloadable`), so a confined token, a page share and a withdrawn
 * grant answer here exactly as they do there: a withdrawn grant gets no new
 * address. One issued before stays usable until it expires, and the storage
 * checks the expiry when a request starts, so that is what bounds it; hence
 * five minutes, and hence the player stays on the checked route.
 *
 * The address carries the file's checked type (not whatever the object was
 * stored with), its name as an attachment, and a `Cache-Control` that no
 * shared cache keeps. It is never logged: it carries its signature.
 */
@Injectable()
export class DirectDownloadsService {
  constructor(
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly access: WorkspaceAccessService,
  ) {}

  async create(input: {
    attachmentId: string;
    userId: string;
    variant: 'original' | 'preview';
  }): Promise<AttachmentDownloadUrlResponse> {
    const { attachmentId, userId, variant } = input;
    const file = await resolveDownloadable(this.access, attachmentId, userId, variant);
    const expiresAt = new Date(Date.now() + ATTACHMENT_DIRECT_URL_TTL_SECONDS * 1000);
    const url = await this.storage.createDownloadUrl({
      key: file.storageKey,
      filename: file.filename,
      contentType: file.mimeType,
      cacheControl: 'private, no-store',
      expiresInSeconds: ATTACHMENT_DIRECT_URL_TTL_SECONDS,
    });
    // Which file was handed to whom, never the address.
    this.logger.info('Direct download address issued', { attachmentId, userId, variant });
    return {
      attachmentId,
      filename: file.filename,
      mimeType: file.mimeType,
      byteSize: file.byteSize,
      url,
      expiresAt: expiresAt.toISOString(),
    };
  }
}
