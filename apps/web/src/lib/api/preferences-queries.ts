'use client';

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useLocale } from 'next-intl';

import {
  type ActiveBlockMarkerSpan,
  type ChatScrollMode,
  type CodeLineNumbers,
  DEFAULT_ACTIVE_BLOCK_MARKER,
  DEFAULT_ACTIVE_BLOCK_MARKER_SPAN,
  DEFAULT_CHAT_DONE_NOTIFICATION,
  DEFAULT_CHAT_SCROLL_MODE,
  DEFAULT_CODE_LINE_NUMBERS,
  DEFAULT_MOTION_LEVEL,
  DEFAULT_OUTLINE_DODGE,
  DEFAULT_OUTLINE_HOVER_EXPAND,
  DEFAULT_OUTLINE_PINNED_MODE,
  DEFAULT_OUTLINE_TRANSPARENCY,
  DEFAULT_OVERVIEW_UPCOMING,
  DEFAULT_PRESENCE_DEVICE_TYPE,
  DEFAULT_SPELLCHECK,
  DEFAULT_TIME_FORMAT,
  DEFAULT_TYPING_FOCUS,
  type MotionLevel,
  type OutlinePinnedMode,
  type OutlineTransparency,
  type SpellcheckLanguage,
  type TimeFormat,
  type UpdateUserPreferencesRequest,
  type UserPreferences,
} from '@exocortex/contracts';

import { apiRequest } from './client';
import { queryKeys } from './query-keys';

/**
 * The account's personal settings: language (#98), the clock (#255), chat
 * scrolling (#282), the outline (#283), the line beside the caret's block
 * (#238), the models the chat's menu offers (#271), the spell check (#294),
 * the device type beside one's avatar (#297), the notification for a finished
 * chat answer (#320), the line numbers of code blocks (#321), how much the
 * interface moves (#299). The accent colour (#371) is in
 * `accent-preference.ts`.
 */
export const preferenceKeys = {
  preferences: ['me', 'preferences'] as const,
};

export function useUserPreferences(): UseQueryResult<UserPreferences> {
  return useQuery({
    queryKey: preferenceKeys.preferences,
    queryFn: () => apiRequest<UserPreferences>('/api/me/preferences'),
    staleTime: 30_000,
  });
}

/**
 * Saves the choice and refreshes the session, which carries the locale too:
 * `LocaleSync` reads it there, on every tab of this account.
 */
export function useSetUserPreferences() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: UpdateUserPreferencesRequest) =>
      apiRequest<UserPreferences>('/api/me/preferences', { method: 'PATCH', body: request }),
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
      void client.invalidateQueries({ queryKey: queryKeys.session });
    },
  });
}

export interface TimeFormatPreference {
  format: TimeFormat;
  change: (format: TimeFormat, options?: { onError?: () => void }) => void;
  pending: boolean;
}

/**
 * The clock a time of day is written on (issue #255), read by the app shell
 * for everything below it and changed from the settings page and the palette.
 *
 * Optimistic like the chat's scrolling: every time on the screen moves to the
 * new clock at once and back if saving fails. Until the preferences have
 * loaded it is `auto`, which is what the server rendered, so nothing changes
 * between the first frame and hydration.
 */
export function useTimeFormatPreference(): TimeFormatPreference {
  const client = useQueryClient();
  const query = useUserPreferences();
  const mutation = useMutation({
    mutationFn: (timeFormat: TimeFormat) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: { timeFormat } satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (timeFormat) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, {
          ...before,
          timeFormat,
        });
      }
      return { before };
    },
    onError: (_error, _timeFormat, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
    },
  });
  return {
    format: query.data?.timeFormat ?? DEFAULT_TIME_FORMAT,
    change: (format, options) => mutation.mutate(format, { onError: options?.onError }),
    pending: mutation.isPending,
  };
}

export interface ChatScrollPreference {
  mode: ChatScrollMode;
  change: (mode: ChatScrollMode, options?: { onError?: () => void }) => void;
  pending: boolean;
}

/**
 * How the AI chat scrolls while an answer arrives (issue #282), from the
 * panel's menu, the palette and the settings page alike.
 *
 * The choice shows at once and is taken back if saving fails, so a press in
 * the panel changes the transcript before the round trip is over. Nothing
 * else in the session depends on it, so the session is left alone.
 */
export function useChatScrollPreference(): ChatScrollPreference {
  const client = useQueryClient();
  const query = useUserPreferences();
  const mutation = useMutation({
    mutationFn: (chatScroll: ChatScrollMode) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: { chatScroll } satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (chatScroll) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, {
          ...before,
          chatScroll,
        });
      }
      return { before };
    },
    onError: (_error, _chatScroll, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
    },
  });
  return {
    mode: query.data?.chatScroll ?? DEFAULT_CHAT_SCROLL_MODE,
    change: (mode, options) => mutation.mutate(mode, { onError: options?.onError }),
    pending: mutation.isPending,
  };
}

/** What `useOutlinePreferences` can change; every field one of `UserPreferences`. */
export type OutlinePreferenceChange = Partial<
  Pick<
    UserPreferences,
    'outlinePinned' | 'outlineTransparency' | 'outlineDodge' | 'outlineHoverExpand'
  >
>;

export interface OutlinePreferences {
  pinned: OutlinePinnedMode;
  transparency: OutlineTransparency;
  /** Whether an overlaid list steps aside for the line being written on. */
  dodge: boolean;
  /** Whether the scale opens its list when the pointer rests on it. */
  hoverExpand: boolean;
  change: (change: OutlinePreferenceChange, options?: { onError?: () => void }) => void;
  pending: boolean;
}

/**
 * How a pinned page outline behaves (issue #283), read by the outline itself
 * and changed from the settings page and the palette.
 *
 * Optimistic like the chat's scrolling: the outline moves the moment the
 * choice is made and moves back if saving fails. Until the preferences have
 * loaded, the defaults are today's behaviour, so a slow request never shows
 * the text jumping under a list that then moves aside.
 */
export function useOutlinePreferences(): OutlinePreferences {
  const client = useQueryClient();
  const query = useUserPreferences();
  const mutation = useMutation({
    mutationFn: (change: OutlinePreferenceChange) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: change satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (change) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, {
          ...before,
          ...change,
        });
      }
      return { before };
    },
    onError: (_error, _change, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
    },
  });
  return {
    pinned: query.data?.outlinePinned ?? DEFAULT_OUTLINE_PINNED_MODE,
    transparency: query.data?.outlineTransparency ?? DEFAULT_OUTLINE_TRANSPARENCY,
    dodge: query.data?.outlineDodge ?? DEFAULT_OUTLINE_DODGE,
    hoverExpand: query.data?.outlineHoverExpand ?? DEFAULT_OUTLINE_HOVER_EXPAND,
    change: (change, options) => mutation.mutate(change, { onError: options?.onError }),
    pending: mutation.isPending,
  };
}

export interface ActiveBlockMarkerPreference {
  enabled: boolean;
  /** What the line runs beside (issue #370). */
  span: ActiveBlockMarkerSpan;
  change: (enabled: boolean, options?: { onError?: () => void }) => void;
  changeSpan: (span: ActiveBlockMarkerSpan, options?: { onError?: () => void }) => void;
  pending: boolean;
}

type ActiveBlockMarkerChange = Pick<
  UpdateUserPreferencesRequest,
  'activeBlockMarker' | 'activeBlockMarkerSpan'
>;

/**
 * Whether the editor marks the block the caret is in (issue #238), and
 * whether the whole block or only the caret's line (issue #370), read by the
 * editor and changed from the settings dialog and the palette.
 *
 * Optimistic like the chat's scrolling: the line goes or comes the moment the
 * switch is pressed and comes back if saving fails. Until the preferences have
 * loaded it is the default, on and as tall as the block.
 */
export function useActiveBlockMarkerPreference(): ActiveBlockMarkerPreference {
  const client = useQueryClient();
  const query = useUserPreferences();
  const mutation = useMutation({
    mutationFn: (change: ActiveBlockMarkerChange) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: change satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (change) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, {
          ...before,
          ...(change.activeBlockMarker === undefined
            ? {}
            : { activeBlockMarker: change.activeBlockMarker }),
          ...(change.activeBlockMarkerSpan === undefined
            ? {}
            : { activeBlockMarkerSpan: change.activeBlockMarkerSpan }),
        });
      }
      return { before };
    },
    onError: (_error, _change, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
    },
  });
  return {
    enabled: query.data?.activeBlockMarker ?? DEFAULT_ACTIVE_BLOCK_MARKER,
    span: query.data?.activeBlockMarkerSpan ?? DEFAULT_ACTIVE_BLOCK_MARKER_SPAN,
    change: (enabled, options) =>
      mutation.mutate({ activeBlockMarker: enabled }, { onError: options?.onError }),
    changeSpan: (span, options) =>
      mutation.mutate({ activeBlockMarkerSpan: span }, { onError: options?.onError }),
    pending: mutation.isPending,
  };
}

export interface PresenceDevicePreference {
  enabled: boolean;
  /** `false` until the account's answer is known; nothing is shared before. */
  loaded: boolean;
  change: (enabled: boolean, options?: { onError?: () => void }) => void;
  pending: boolean;
}

/**
 * Whether the others on a page see "Desktop" or "Mobil" beside this
 * person's avatar (issue #297), read by the collaboration connection and
 * changed from the settings dialog and the palette.
 *
 * Optimistic like the others: the type leaves the page's awareness the
 * moment the switch is pressed, and comes back if saving fails.
 */
export function usePresenceDevicePreference(): PresenceDevicePreference {
  const client = useQueryClient();
  const query = useUserPreferences();
  const mutation = useMutation({
    mutationFn: (presenceDeviceType: boolean) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: { presenceDeviceType } satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (presenceDeviceType) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, {
          ...before,
          presenceDeviceType,
        });
      }
      return { before };
    },
    onError: (_error, _enabled, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
    },
  });
  return {
    enabled: query.data?.presenceDeviceType ?? DEFAULT_PRESENCE_DEVICE_TYPE,
    loaded: query.data !== undefined,
    change: (enabled, options) => mutation.mutate(enabled, { onError: options?.onError }),
    pending: mutation.isPending,
  };
}

export interface ChatDoneNotificationPreference {
  enabled: boolean;
  change: (enabled: boolean, options?: { onError?: () => void }) => void;
  pending: boolean;
}

/**
 * Whether an open tab announces a finished AI chat answer while it is out of
 * sight (issue #320). Optimistic like the others. The browser's permission
 * is the other half and is not stored here: it belongs to the browser.
 */
export function useChatDoneNotificationPreference(): ChatDoneNotificationPreference {
  const client = useQueryClient();
  const query = useUserPreferences();
  const mutation = useMutation({
    mutationFn: (chatDoneNotification: boolean) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: { chatDoneNotification } satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (chatDoneNotification) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, {
          ...before,
          chatDoneNotification,
        });
      }
      return { before };
    },
    onError: (_error, _enabled, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
    },
  });
  return {
    enabled: query.data?.chatDoneNotification ?? DEFAULT_CHAT_DONE_NOTIFICATION,
    change: (enabled, options) => mutation.mutate(enabled, { onError: options?.onError }),
    pending: mutation.isPending,
  };
}

export interface CodeLineNumbersPreference {
  mode: CodeLineNumbers;
  change: (mode: CodeLineNumbers, options?: { onError?: () => void }) => void;
  pending: boolean;
}

/**
 * Whether a page's code blocks show line numbers: never, while the pointer
 * rests on the block, or always (issue #321). Read by the editor and changed
 * from the settings dialog and the palette. Optimistic like the others; until
 * the preferences have loaded it is the default, on hover.
 */
export function useCodeLineNumbersPreference(): CodeLineNumbersPreference {
  const client = useQueryClient();
  const query = useUserPreferences();
  const mutation = useMutation({
    mutationFn: (codeLineNumbers: CodeLineNumbers) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: { codeLineNumbers } satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (codeLineNumbers) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, {
          ...before,
          codeLineNumbers,
        });
      }
      return { before };
    },
    onError: (_error, _mode, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
    },
  });
  return {
    mode: query.data?.codeLineNumbers ?? DEFAULT_CODE_LINE_NUMBERS,
    change: (mode, options) => mutation.mutate(mode, { onError: options?.onError }),
    pending: mutation.isPending,
  };
}

export interface MotionPreference {
  level: MotionLevel;
  /** `false` until the account's answer is known. */
  loaded: boolean;
  change: (level: MotionLevel, options?: { onError?: () => void }) => void;
  pending: boolean;
}

/**
 * How much the interface moves (issue #299), applied to the whole page by
 * `MotionSync` and changed from the settings dialog and the palette.
 * Optimistic like the others: the page stills or loosens the moment the
 * choice is made and goes back if saving fails.
 */
export function useMotionPreference(): MotionPreference {
  const client = useQueryClient();
  const query = useUserPreferences();
  const mutation = useMutation({
    mutationFn: (motion: MotionLevel) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: { motion } satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (motion) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, { ...before, motion });
      }
      return { before };
    },
    onError: (_error, _motion, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
    },
  });
  return {
    level: query.data?.motion ?? DEFAULT_MOTION_LEVEL,
    loaded: query.data !== undefined,
    change: (level, options) => mutation.mutate(level, { onError: options?.onError }),
    pending: mutation.isPending,
  };
}

export interface TypingFocusPreference {
  enabled: boolean;
  change: (enabled: boolean, options?: { onError?: () => void }) => void;
  pending: boolean;
}

/**
 * The focus mode (issue #299): whether the chrome fades away while one writes
 * into a page. Read by the app shell, changed from the settings dialog and
 * the palette; optimistic like the other switches, off until loaded.
 */
export function useTypingFocusPreference(): TypingFocusPreference {
  const client = useQueryClient();
  const query = useUserPreferences();
  const mutation = useMutation({
    mutationFn: (typingFocus: boolean) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: { typingFocus } satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (typingFocus) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, {
          ...before,
          typingFocus,
        });
      }
      return { before };
    },
    onError: (_error, _enabled, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
    },
  });
  return {
    enabled: query.data?.typingFocus ?? DEFAULT_TYPING_FOCUS,
    change: (enabled, options) => mutation.mutate(enabled, { onError: options?.onError }),
    pending: mutation.isPending,
  };
}

const NO_CHAT_MODELS: readonly string[] = [];

export interface ChatModelsPreference {
  /** The stored slugs; may name a model the registry no longer offers. */
  slugs: readonly string[];
  change: (slugs: readonly string[], options?: { onError?: () => void }) => void;
  pending: boolean;
}

/**
 * Which models the chat's model menu offers (issue #271), read by the menu
 * and changed from the settings dialog and the palette.
 *
 * Optimistic like the others: a box ticked in the settings is in the menu at
 * once and leaves it again if saving fails. Until the preferences have loaded
 * the list is empty, which is no choice, so the menu shows every model.
 */
export function useChatModelsPreference(): ChatModelsPreference {
  const client = useQueryClient();
  const query = useUserPreferences();
  const mutation = useMutation({
    mutationFn: (chatModels: string[]) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: { chatModels } satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (chatModels) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, {
          ...before,
          chatModels,
        });
      }
      return { before };
    },
    onError: (_error, _chatModels, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
    },
  });
  return {
    slugs: query.data?.chatModels ?? NO_CHAT_MODELS,
    change: (slugs, options) => mutation.mutate([...slugs], { onError: options?.onError }),
    pending: mutation.isPending,
  };
}

export type SpellcheckChange = Pick<
  UpdateUserPreferencesRequest,
  'spellcheck' | 'spellcheckLanguage'
>;

export interface SpellcheckPreference {
  enabled: boolean;
  /** The chosen language, `null` for the interface language. */
  language: SpellcheckLanguage | null;
  /** What `lang` says: the chosen language, or the interface's. */
  lang: string;
  change: (change: SpellcheckChange, options?: { onError?: () => void }) => void;
  pending: boolean;
}

/**
 * The browser's spell check (issue #294): whether it marks words, and the
 * language the text is declared to be in. Read by the editor, the page title
 * and the chat's input; changed from the settings dialog and the palette.
 * Optimistic like the other switches here, and the default (on, in the
 * interface language) until the preferences have loaded.
 */
export function useSpellcheckPreference(): SpellcheckPreference {
  const client = useQueryClient();
  const query = useUserPreferences();
  const interfaceLocale = useLocale();
  const mutation = useMutation({
    mutationFn: (change: SpellcheckChange) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: change satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (change) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, {
          ...before,
          ...change,
        });
      }
      return { before };
    },
    onError: (_error, _change, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
    },
  });
  const language = query.data?.spellcheckLanguage ?? null;
  return {
    enabled: query.data?.spellcheck ?? DEFAULT_SPELLCHECK,
    language,
    lang: language ?? interfaceLocale,
    change: (change, options) => mutation.mutate(change, { onError: options?.onError }),
    pending: mutation.isPending,
  };
}

/**
 * The two attributes a text field needs to follow the spell check setting,
 * to spread onto a `<textarea>` (issue #294).
 */
export function useSpellcheckAttributes(): { spellCheck: boolean; lang: string } {
  const query = useUserPreferences();
  const interfaceLocale = useLocale();
  return {
    spellCheck: query.data?.spellcheck ?? DEFAULT_SPELLCHECK,
    lang: query.data?.spellcheckLanguage ?? interfaceLocale,
  };
}

export interface OverviewUpcomingPreference {
  enabled: boolean;
  change: (enabled: boolean, options?: { onError?: () => void }) => void;
  pending: boolean;
}

/**
 * Whether the start page shows "Demnächst fällig" (issue #353). Optimistic
 * like the other switches; the overview is fetched again afterwards, because
 * the API skips the dates entirely while this is off.
 */
export function useOverviewUpcomingPreference(): OverviewUpcomingPreference {
  const client = useQueryClient();
  const query = useUserPreferences();
  const mutation = useMutation({
    mutationFn: (overviewUpcoming: boolean) =>
      apiRequest<UserPreferences>('/api/me/preferences', {
        method: 'PATCH',
        body: { overviewUpcoming } satisfies UpdateUserPreferencesRequest,
      }),
    onMutate: async (overviewUpcoming) => {
      await client.cancelQueries({ queryKey: preferenceKeys.preferences });
      const before = client.getQueryData<UserPreferences>(preferenceKeys.preferences);
      if (before !== undefined) {
        client.setQueryData<UserPreferences>(preferenceKeys.preferences, {
          ...before,
          overviewUpcoming,
        });
      }
      return { before };
    },
    onError: (_error, _enabled, context) => {
      if (context?.before !== undefined) {
        client.setQueryData(preferenceKeys.preferences, context.before);
      }
    },
    onSuccess: (result) => {
      client.setQueryData(preferenceKeys.preferences, result);
      void client.invalidateQueries({
        predicate: (entry) => entry.queryKey[0] === 'workspace' && entry.queryKey[2] === 'overview',
      });
    },
  });
  return {
    enabled: query.data?.overviewUpcoming ?? DEFAULT_OVERVIEW_UPCOMING,
    change: (enabled, options) => mutation.mutate(enabled, { onError: options?.onError }),
    pending: mutation.isPending,
  };
}
