import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';

import {
  legalLinksFor,
  type LegalLinksQuery,
  legalLinksQuerySchema,
  type LegalLinksResponse,
  legalLinksResponseSchema,
} from '@exocortex/contracts';

import { Public } from '../auth/session.guard';
import { openApiResponseSchema, zodPipe } from '../common/zod';
import { SettingsService } from '../platform/settings.service';

/**
 * The operator's legal links (issue #149). Public, because they have to be
 * reachable before anybody signs in and from a page behind a share link; it
 * answers addresses an administrator typed in to be shown, in the language the
 * reader's interface speaks, and no other setting.
 */
@ApiTags('legal')
@Controller('api/legal-links')
export class LegalController {
  constructor(private readonly settings: SettingsService) {}

  @Public()
  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(legalLinksResponseSchema) })
  async links(
    @Query(zodPipe(legalLinksQuerySchema)) query: LegalLinksQuery,
  ): Promise<LegalLinksResponse> {
    const settings = await this.settings.get();
    return {
      links: legalLinksFor(
        {
          standard: {
            imprint: settings['legal.imprintUrl'],
            privacy: settings['legal.privacyUrl'],
            terms: settings['legal.termsUrl'],
          },
          translations: settings['legal.translations'],
        },
        query.locale,
      ),
    };
  }
}
