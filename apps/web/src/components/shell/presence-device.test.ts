import { describe, expect, it } from 'vitest';

import { isPresenceDevice, presenceDeviceFrom } from './presence-device';

describe('presenceDeviceFrom (issue #297)', () => {
  it('calls a finger as the primary pointer mobile, whatever the width', () => {
    expect(presenceDeviceFrom({ coarsePointer: true, noHover: true, width: 390 })).toBe('mobile');
    expect(presenceDeviceFrom({ coarsePointer: true, noHover: true, width: 1366 })).toBe('mobile');
  });

  it('keeps a narrow window with a mouse a desktop', () => {
    expect(presenceDeviceFrom({ coarsePointer: false, noHover: false, width: 400 })).toBe(
      'desktop',
    );
  });

  it('calls a narrow screen without hover mobile, a wide one desktop', () => {
    expect(presenceDeviceFrom({ coarsePointer: false, noHover: true, width: 600 })).toBe('mobile');
    expect(presenceDeviceFrom({ coarsePointer: false, noHover: true, width: 1920 })).toBe(
      'desktop',
    );
  });

  it('accepts exactly the two kinds from a peer and nothing else', () => {
    expect(isPresenceDevice('desktop')).toBe(true);
    expect(isPresenceDevice('mobile')).toBe(true);
    expect(isPresenceDevice('iPhone 15 Pro')).toBe(false);
    expect(isPresenceDevice(undefined)).toBe(false);
  });
});
