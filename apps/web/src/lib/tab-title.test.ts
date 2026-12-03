import { describe, expect, it } from 'vitest';

import { tabTitle, tabTitleLabel } from './tab-title';

describe('tabTitle', () => {
  it('puts the brand after the name', () => {
    expect(tabTitle('Reiseplanung')).toBe('Reiseplanung · eXocortex');
  });

  it('builds the root layout template', () => {
    expect(tabTitle('%s')).toBe('%s · eXocortex');
  });
});

describe('tabTitleLabel', () => {
  it('uses the trimmed name', () => {
    expect(tabTitleLabel('  Reiseplanung ', 'Unbenannte Seite')).toBe('Reiseplanung');
  });

  it('falls back to the placeholder for an empty name', () => {
    expect(tabTitleLabel('   ', 'Unbenannte Seite')).toBe('Unbenannte Seite');
  });

  it('puts an emoji icon in front', () => {
    expect(tabTitleLabel('Reiseplanung', 'Unbenannte Seite', '🧭')).toBe('🧭 Reiseplanung');
  });

  it('leaves a named icon out, because it has no text form', () => {
    expect(tabTitleLabel('Reiseplanung', 'Unbenannte Seite', 'lucide:map')).toBe('Reiseplanung');
  });
});
