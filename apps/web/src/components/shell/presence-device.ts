/**
 * The kind of device a connection to a page comes from, as the others see it
 * beside the avatar (issue #297): "Desktop" or "Mobil", and nothing finer.
 *
 * Worked out in the browser from what the input looks like, never from the
 * user agent: a primary pointer that is a finger is a phone or a tablet, and
 * a screen without hover that is narrower than a tablet is one too. A narrow
 * window on a computer stays a desktop, because the mouse is still there.
 * Only this one word travels over the page's awareness, and only while the
 * account's `presenceDeviceType` preference is on.
 */
export const PRESENCE_DEVICES = ['desktop', 'mobile'] as const;
export type PresenceDevice = (typeof PRESENCE_DEVICES)[number];

/** The awareness fields this module owns, beside the caret's `user`. */
export const PRESENCE_DEVICE_FIELD = 'device';
export const PRESENCE_ACCOUNT_FIELD = 'account';

/** Below this width a screen without hover counts as a phone or a tablet. */
const MOBILE_MAX_WIDTH = 1024;

export function isPresenceDevice(value: unknown): value is PresenceDevice {
  return typeof value === 'string' && (PRESENCE_DEVICES as readonly string[]).includes(value);
}

export interface DeviceSignals {
  /** `(pointer: coarse)`: the primary pointer is a finger. */
  coarsePointer: boolean;
  /** `(hover: none)`: nothing can rest over an element. */
  noHover: boolean;
  /** The viewport width in CSS pixels. */
  width: number;
}

export function presenceDeviceFrom(signals: DeviceSignals): PresenceDevice {
  if (signals.coarsePointer) return 'mobile';
  if (signals.noHover && signals.width < MOBILE_MAX_WIDTH) return 'mobile';
  return 'desktop';
}

/** This browser's device kind; `desktop` where there is no window to ask. */
export function detectPresenceDevice(): PresenceDevice {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'desktop';
  return presenceDeviceFrom({
    coarsePointer: window.matchMedia('(pointer: coarse)').matches,
    noHover: window.matchMedia('(hover: none)').matches,
    width: window.innerWidth,
  });
}
