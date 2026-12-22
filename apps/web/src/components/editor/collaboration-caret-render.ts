import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { type DecorationAttrs } from '@tiptap/pm/view';

import { PRESENCE_COLORS } from '@/components/shell/document-session';
import {
  isPresenceDevice,
  PRESENCE_DEVICE_FIELD,
  type PresenceDevice,
} from '@/components/shell/presence-device';

/**
 * How another person's caret, name tab and selection are drawn.
 *
 * Tiptap's own renderer only accepts a colour written as `#rrggbb` and turns
 * anything else into `transparent`. Presence colours are tokens
 * (`var(--presence-n)`), so every remote caret was invisible, its name tab had
 * no background and showed as thin dark text on the page, and a remote
 * selection was not drawn at all. These replacements accept exactly the
 * presence tokens instead. The colour arrives over awareness from another
 * browser, so it is checked against the list rather than passed through.
 */

interface CaretUser {
  name?: unknown;
  color?: unknown;
  clientId?: unknown;
}

const FALLBACK = PRESENCE_COLORS[0];

export function caretColor(color: unknown): string {
  return typeof color === 'string' && (PRESENCE_COLORS as readonly string[]).includes(color)
    ? color
    : FALLBACK;
}

/** What the name tabs read about a connection beside its name and colour. */
export interface CaretPeers {
  getStates(): Map<number, Record<string, unknown>>;
  on(event: 'change', listener: () => void): void;
  off(event: 'change', listener: () => void): void;
}

/** "Mira Albers · Mobil", or the name alone while no device type is shared. */
function labelText(label: HTMLElement, peers: CaretPeers | null, words: DeviceWords): string {
  const name = label.dataset.name ?? '';
  const device = peers?.getStates().get(Number(label.dataset.client))?.[PRESENCE_DEVICE_FIELD];
  return isPresenceDevice(device) ? `${name} · ${words[device]}` : name;
}

type DeviceWords = Record<PresenceDevice, string>;

/**
 * Draws a caret with its name tab, which also says "Desktop" or "Mobil" like
 * the avatar does (issues #297 and #450).
 *
 * The device type is read from the connection's own awareness field, found by
 * the client id the caret's user carries: the field may be switched on and off
 * at any time, and it is only ever one of two known words.
 */
export function caretRenderer(
  peers: CaretPeers | null,
  words: DeviceWords,
): (user: CaretUser) => HTMLElement {
  return (user) => {
    const color = caretColor(user.color);
    const caret = document.createElement('span');
    caret.classList.add('collaboration-carets__caret');
    caret.style.borderColor = color;
    const label = document.createElement('div');
    label.classList.add('collaboration-carets__label');
    label.style.backgroundColor = color;
    label.dataset.name = typeof user.name === 'string' ? user.name : '';
    if (typeof user.clientId === 'number') label.dataset.client = String(user.clientId);
    label.textContent = labelText(label, peers, words);
    caret.append(label);
    return caret;
  };
}

/**
 * Keeps the drawn name tabs current. The cursor plugin keys a caret by its
 * connection and keeps the element while it moves, so a device type that
 * arrives later, or is switched off, would not reach the tab by itself.
 */
export function createCaretLabelSync(peers: CaretPeers | null, words: DeviceWords): Extension {
  return Extension.create({
    name: 'caretLabelSync',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          view: (view) => {
            const sync = (): void => {
              for (const label of view.dom.querySelectorAll<HTMLElement>(
                '.collaboration-carets__label',
              )) {
                const text = labelText(label, peers, words);
                if (label.textContent !== text) label.textContent = text;
              }
            };
            peers?.on('change', sync);
            return { destroy: () => peers?.off('change', sync) };
          },
        }),
      ];
    },
  });
}

export function renderCaretSelection(user: CaretUser): DecorationAttrs {
  return {
    class: 'ProseMirror-yjs-selection',
    style: `background-color: color-mix(in oklab, ${caretColor(user.color)} 45%, transparent)`,
  };
}
