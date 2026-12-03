import * as React from 'react';

import { Skeleton } from '@exocortex/ui';

import { DsExperimentBrief, DsVariant, DsVariants } from './frame';

/**
 * Holiday effects (issue #299): light snow in December, Stefan's wish.
 *
 * Here and nowhere else, because it is the one movement in the issue that
 * reports no state: the Motion-Is-State Rule forbids it in the product, and
 * only a written exception in DESIGN.md could let it in. Until somebody
 * decides that, this is what it would look like. The flakes are placed by
 * their index, never at random, so the screenshot baseline holds still, and
 * they fall only behind `motion-safe`, which answers the system's reduced
 * motion and the account's "Animationen: aus" alike.
 */

/** Where each flake starts, as a share of the stage's width, and how it falls. */
const FLAKES = Array.from({ length: 18 }, (_, index) => ({
  left: (index * 37) % 100,
  size: 2 + (index % 3),
  delay: -((index * 7) % 11),
  duration: 9 + (index % 5) * 2,
}));

const SNOWFALL_KEYFRAMES = `
@keyframes ds-snowfall {
  from { transform: translate3d(0, -1rem, 0); }
  to { transform: translate3d(1.5rem, 14rem, 0); }
}`;

function PageStage({ snow }: { snow: boolean }) {
  return (
    <div className="relative h-56 overflow-hidden rounded-md border border-border bg-background">
      <div className="flex flex-col gap-2 p-4">
        <Skeleton className="h-6 w-1/2 animate-none" />
        <Skeleton className="h-4 w-full animate-none" />
        <Skeleton className="h-4 w-11/12 animate-none" />
        <Skeleton className="h-4 w-4/5 animate-none" />
      </div>
      {snow ? (
        <div aria-hidden className="pointer-events-none absolute inset-0">
          {FLAKES.map((flake, index) => (
            <span
              // The flakes never reorder: the index is their identity.
              key={index}
              className="absolute top-0 rounded-full bg-foreground/40 motion-safe:[animation:ds-snowfall_linear_infinite]"
              style={{
                left: `${String(flake.left)}%`,
                width: `${String(flake.size)}px`,
                height: `${String(flake.size)}px`,
                animationDuration: `${String(flake.duration)}s`,
                animationDelay: `${String(flake.delay)}s`,
                transform: `translate3d(0, ${String((index * 13) % 200)}px, 0)`,
              }}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function HolidayEffectsExperiment() {
  return (
    <div id="experiment-feiertage" className="flex scroll-mt-6 flex-col gap-6">
      <style>{SNOWFALL_KEYFRAMES}</style>
      <DsExperimentBrief
        problem="Stefan wünscht sich zu Feiertagen kleine Effekte, etwa leichten Schneefall im Dezember (Issue #299). Schnee zeigt keinen Zustand an, die Motion-Is-State-Regel lässt ihn deshalb im Produkt nicht zu. Er käme nur mit einer ausdrücklichen Ausnahme in DESIGN.md hinein, und auch dann standardmäßig aus."
        width="Die ganze Seite; hier eine Seite im Kleinen"
        sources={[
          'apps/web/src/components/design-system/experiments/holiday-effects.tsx',
          'DESIGN.md',
        ]}
      />
      <DsVariants>
        <DsVariant
          name="A · Keine Effekte"
          tradeoffs={[
            'So ist es heute: die Seite bewegt sich nur, wenn sich etwas tut.',
            'Nichts lenkt vom Schreiben ab, nichts kostet Akku.',
          ]}
        >
          <PageStage snow={false} />
        </DsVariant>
        <DsVariant
          name="B · Leiser Schnee im Dezember"
          tradeoffs={[
            'Freundlich und saisonal, für Menschen, die das mögen.',
            'Bricht Motion-Is-State: braucht eine schriftliche Ausnahme in DESIGN.md und eine eigene Einstellung, standardmäßig aus.',
            'Steht bei reduzierter Bewegung und bei „Animationen: aus“ still.',
          ]}
        >
          <PageStage snow />
        </DsVariant>
      </DsVariants>
    </div>
  );
}
