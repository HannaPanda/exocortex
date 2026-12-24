import { describe, expect, it } from 'vitest';

import { settingsSchema } from '@exocortex/contracts';

import { type SettingsService } from '../platform/settings.service';

import { LegalController } from './legal.controller';

function controllerWith(values: Record<string, unknown>): LegalController {
  const settings = settingsSchema.parse(values);
  return new LegalController({ get: async () => settings } as unknown as SettingsService);
}

describe('LegalController', () => {
  it('answers nothing while no address is set', async () => {
    expect(await controllerWith({}).links({})).toEqual({ links: [] });
  });

  it('answers the set addresses only, in a fixed order', async () => {
    const controller = controllerWith({
      'legal.termsUrl': '/freigabe/regeln',
      'legal.imprintUrl': 'https://example.org/impressum',
    });
    expect(await controller.links({})).toEqual({
      links: [
        { kind: 'imprint', url: 'https://example.org/impressum' },
        { kind: 'terms', url: '/freigabe/regeln' },
      ],
    });
  });

  it('answers in the language asked for', async () => {
    const controller = controllerWith({
      'legal.privacyUrl': '/freigabe/datenschutz',
      'legal.translations': { en: { privacy: '/freigabe/privacy' } },
    });
    expect((await controller.links({ locale: 'en' })).links).toEqual([
      { kind: 'privacy', url: '/freigabe/privacy' },
    ]);
    expect((await controller.links({ locale: 'de' })).links).toEqual([
      { kind: 'privacy', url: '/freigabe/datenschutz' },
    ]);
  });
});
