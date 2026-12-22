import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { type LegalLinksResponse, legalLinksResponseSchema } from '@exocortex/contracts';

import { Public } from '../auth/session.guard';
import { openApiResponseSchema } from '../common/zod';
import { SettingsService } from '../platform/settings.service';

/**
 * The operator's legal links (issue #149). Public, because they have to be
 * reachable before anybody signs in and from a page behind a share link; it
 * answers three addresses an administrator typed in to be shown, and no other
 * setting.
 */
@ApiTags('legal')
@Controller('api/legal-links')
export class LegalController {
  constructor(private readonly settings: SettingsService) {}

  @Public()
  @Get()
  @ApiOkResponse({ schema: openApiResponseSchema(legalLinksResponseSchema) })
  async links(): Promise<LegalLinksResponse> {
    const settings = await this.settings.get();
    return {
      links: [
        { kind: 'imprint' as const, url: settings['legal.imprintUrl'] },
        { kind: 'privacy' as const, url: settings['legal.privacyUrl'] },
        { kind: 'terms' as const, url: settings['legal.termsUrl'] },
      ].filter((link) => link.url !== ''),
    };
  }
}
