'use client';

import * as React from 'react';

import { usePersistentState } from '@/lib/use-persistent-state';

import {
  CONTEXT_DEFAULT,
  CONTEXT_STORAGE_KEY,
  PANEL_PREFERENCE_SCOPE,
  type PanelPreference,
  parsePanelPreference,
  SIDEBAR_DEFAULT,
  SIDEBAR_STORAGE_KEY,
} from './panel-preferences';

/**
 * The two panels' layout, kept per tab (issue #361). Below the mobile
 * breakpoint a first-time visitor starts with both closed, because there a
 * panel covers the page; a returning one keeps the last choice.
 */
export function usePanelPreferences(isMobile: boolean) {
  const sidebarFallback = React.useMemo<PanelPreference>(
    () => (isMobile ? { ...SIDEBAR_DEFAULT, open: false } : SIDEBAR_DEFAULT),
    [isMobile],
  );
  const contextFallback = React.useMemo<PanelPreference>(
    () => (isMobile ? { ...CONTEXT_DEFAULT, open: false } : CONTEXT_DEFAULT),
    [isMobile],
  );
  const [sidebar, setSidebar] = usePersistentState(
    SIDEBAR_STORAGE_KEY,
    sidebarFallback,
    parsePanelPreference,
    PANEL_PREFERENCE_SCOPE,
  );
  const [context, setContext] = usePersistentState(
    CONTEXT_STORAGE_KEY,
    contextFallback,
    parsePanelPreference,
    PANEL_PREFERENCE_SCOPE,
  );
  return { sidebar, setSidebar, context, setContext };
}
