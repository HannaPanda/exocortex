'use client';

import { useTranslations } from 'next-intl';
import * as React from 'react';

import {
  ACCENT_COLOURS,
  type AccentColour,
  MOTION_LEVELS,
  type MotionLevel,
} from '@exocortex/contracts';
import {
  Alert,
  AlertDescription,
  ErrorState,
  Label,
  LoadingState,
  SectionRule,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from '@exocortex/ui';

import { useAccentPreference } from '@/lib/api/accent-preference';
import { useHomeWorkspacePreference } from '@/lib/api/home-workspace-preference';
import {
  useMotionPreference,
  useOverviewUpcomingPreference,
  useTypingFocusPreference,
  useUserPreferences,
} from '@/lib/api/preferences-queries';
import { useWorkspaces } from '@/lib/api/workspace-queries';

/** The select's value for "no workspace chosen", which a workspace id never is. */
const LAST_USED = 'last-used';

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function subscribeReducedMotion(onChange: () => void): () => void {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** The operating system's wish for less motion, read live. False on the server. */
function useSystemReducedMotion(): boolean {
  return React.useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia(REDUCED_MOTION).matches,
    () => false,
  );
}

function isAccentColour(value: unknown): value is AccentColour {
  return typeof value === 'string' && (ACCENT_COLOURS as readonly string[]).includes(value);
}

/**
 * A dot in an accent colour, painted by the token itself: the attribute
 * swaps the signal scale inside the dot, so what the list shows is what the
 * interface will draw in (issue #371).
 */
function AccentSwatch({ accent }: { accent: AccentColour }) {
  return (
    <span
      data-accent={accent}
      className="inline-block size-3 shrink-0 rounded-full bg-primary"
      aria-hidden
    />
  );
}

function isMotionLevel(value: unknown): value is MotionLevel {
  return typeof value === 'string' && (MOTION_LEVELS as readonly string[]).includes(value);
}

/**
 * How the interface looks and moves for this account (issue #299): the
 * accent colour it draws in (issue #371), how much it moves, and whether the chrome steps back while one writes (the
 * focus mode). A select like the editor's, with the chosen level
 * explained underneath, whether the start page shows what is due soon
 * (issue #353), which workspace the logo opens (issue #369), and a line saying so when the operating system has
 * asked for reduced motion, because then this choice has no effect and a
 * person trying "mehr" would otherwise wonder why nothing changes.
 */
export function AppearanceSettings() {
  const t = useTranslations('settings.appearance');
  const query = useUserPreferences();
  const accent = useAccentPreference();
  const motion = useMotionPreference();
  const typingFocus = useTypingFocusPreference();
  const upcoming = useOverviewUpcomingPreference();
  const home = useHomeWorkspacePreference();
  const workspaces = useWorkspaces();
  const systemReduced = useSystemReducedMotion();
  const [failed, setFailed] = React.useState(false);

  const accentLabel = (colour: AccentColour) =>
    colour === 'amber'
      ? t('accentAmber')
      : colour === 'red'
        ? t('accentRed')
        : colour === 'violet'
          ? t('accentViolet')
          : t('accentBlue');
  const labelOf = (level: MotionLevel) =>
    level === 'off' ? t('motionOff') : level === 'subtle' ? t('motionSubtle') : t('motionMore');
  const hint =
    motion.level === 'off'
      ? t('motionOffHint')
      : motion.level === 'subtle'
        ? t('motionSubtleHint')
        : t('motionMoreHint');
  const homeName =
    home.workspaceId === null
      ? null
      : (workspaces.data?.find((workspace) => workspace.id === home.workspaceId)?.name ?? null);

  return (
    <div className="flex flex-col gap-6">
      {failed ? (
        <Alert variant="destructive">
          <AlertDescription>{t('saveFailed')}</AlertDescription>
        </Alert>
      ) : null}

      {query.isPending ? (
        <LoadingState label={t('loading')} variant="skeleton" rows={2} />
      ) : query.isError ? (
        <ErrorState title={t('loadError')} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <section className="flex flex-col gap-5" aria-labelledby="appearance-accent-heading">
            <SectionRule as="h2" id="appearance-accent-heading">
              {t('accentHeading')}
            </SectionRule>
            <div className="flex flex-col gap-2">
              <Label htmlFor="accent-colour">{t('accentLegend')}</Label>
              <Select
                value={accent.accent}
                onValueChange={(value) => {
                  if (!isAccentColour(value)) return;
                  setFailed(false);
                  accent.change(value, { onError: () => setFailed(true) });
                }}
              >
                <SelectTrigger
                  id="accent-colour"
                  className="w-full sm:w-72"
                  data-testid="accent-colour"
                  aria-describedby="accent-colour-hint"
                >
                  <SelectValue>
                    {() => (
                      <span className="flex items-center gap-2">
                        <AccentSwatch accent={accent.accent} />
                        {accentLabel(accent.accent)}
                      </span>
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {ACCENT_COLOURS.map((colour) => (
                    <SelectItem key={colour} value={colour}>
                      <span className="flex items-center gap-2">
                        <AccentSwatch accent={colour} />
                        {accentLabel(colour)}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p id="accent-colour-hint" className="max-w-measure text-xs text-muted-foreground">
                {t('accentHint')}
              </p>
            </div>
          </section>
          <section className="flex flex-col gap-5" aria-labelledby="appearance-motion-heading">
            <SectionRule as="h2" id="appearance-motion-heading">
              {t('motionHeading')}
            </SectionRule>
            <div className="flex flex-col gap-2">
              <Label htmlFor="motion-level">{t('motionLegend')}</Label>
              <Select
                value={motion.level}
                onValueChange={(value) => {
                  if (!isMotionLevel(value)) return;
                  setFailed(false);
                  motion.change(value, { onError: () => setFailed(true) });
                }}
              >
                <SelectTrigger
                  id="motion-level"
                  className="w-full sm:w-72"
                  data-testid="motion-level"
                  aria-describedby="motion-level-hint"
                >
                  <SelectValue>{() => labelOf(motion.level)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {MOTION_LEVELS.map((level) => (
                    <SelectItem key={level} value={level}>
                      {labelOf(level)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p id="motion-level-hint" className="max-w-measure text-xs text-muted-foreground">
                {hint}
              </p>
              {systemReduced ? (
                <p
                  className="max-w-measure text-xs text-muted-foreground"
                  data-testid="motion-system-reduced"
                >
                  {t('motionSystemReduced')}
                </p>
              ) : null}
            </div>
          </section>
          <section className="flex flex-col gap-5" aria-labelledby="appearance-focus-heading">
            <SectionRule as="h2" id="appearance-focus-heading">
              {t('focusHeading')}
            </SectionRule>
            <div className="flex items-start gap-3">
              <Switch
                id="typing-focus"
                checked={typingFocus.enabled}
                onCheckedChange={(enabled: boolean) => {
                  setFailed(false);
                  typingFocus.change(enabled, { onError: () => setFailed(true) });
                }}
                aria-describedby="typing-focus-hint"
                data-testid="typing-focus-setting"
                className="mt-0.5"
              />
              <div className="flex flex-col gap-1">
                <Label htmlFor="typing-focus">{t('focusLabel')}</Label>
                <p id="typing-focus-hint" className="max-w-measure text-xs text-muted-foreground">
                  {t('focusHint')}
                </p>
              </div>
            </div>
          </section>
          <section className="flex flex-col gap-5" aria-labelledby="appearance-start-heading">
            <SectionRule as="h2" id="appearance-start-heading">
              {t('startHeading')}
            </SectionRule>
            <div className="flex flex-col gap-2">
              <Label htmlFor="home-workspace">{t('homeLabel')}</Label>
              <Select
                value={home.workspaceId ?? LAST_USED}
                onValueChange={(value) => {
                  if (typeof value !== 'string') return;
                  setFailed(false);
                  home.change(value === LAST_USED ? null : value, {
                    onError: () => setFailed(true),
                  });
                }}
              >
                <SelectTrigger
                  id="home-workspace"
                  className="w-full sm:w-72"
                  data-testid="home-workspace-setting"
                  aria-describedby="home-workspace-hint"
                >
                  <SelectValue>{() => homeName ?? t('homeLastUsed')}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={LAST_USED}>{t('homeLastUsed')}</SelectItem>
                  {(workspaces.data ?? []).map((workspace) => (
                    <SelectItem key={workspace.id} value={workspace.id}>
                      {workspace.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p id="home-workspace-hint" className="max-w-measure text-xs text-muted-foreground">
                {homeName === null
                  ? t('homeLastUsedHint')
                  : t('homeChosenHint', { name: homeName })}
              </p>
            </div>
            <div className="flex items-start gap-3">
              <Switch
                id="overview-upcoming"
                checked={upcoming.enabled}
                onCheckedChange={(enabled: boolean) => {
                  setFailed(false);
                  upcoming.change(enabled, { onError: () => setFailed(true) });
                }}
                aria-describedby="overview-upcoming-hint"
                data-testid="overview-upcoming-setting"
                className="mt-0.5"
              />
              <div className="flex flex-col gap-1">
                <Label htmlFor="overview-upcoming">{t('upcomingLabel')}</Label>
                <p
                  id="overview-upcoming-hint"
                  className="max-w-measure text-xs text-muted-foreground"
                >
                  {t('upcomingHint')}
                </p>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
