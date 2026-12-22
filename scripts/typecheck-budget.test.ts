import { describe, expect, it } from 'vitest';

import {
  ensureLedger,
  headroomWarning,
  mayStart,
  needMiB,
  parseMemoryMax,
  plannedPeak,
  recordPeak,
  REMEMBERED_RUNS,
  reserveMiB,
  TASK_OVERHEAD_MIB,
  UNKNOWN_PROJECT_MIB,
} from './lib/typecheck-budget.mjs';

// The admission arithmetic of scripts/tsc-in-budget.mjs. The numbers are the
// ones measured on 2026-12-01: api 1836 MiB, web 1731, mcp-tools 1124 in a
// 4096 MiB typecheck scope.
describe('typecheck budget', () => {
  it('reads a cgroup limit and treats "max" as none', () => {
    expect(parseMemoryMax('4294967296\n')).toBe(4096);
    expect(parseMemoryMax('max\n')).toBeNull();
    expect(parseMemoryMax('')).toBeNull();
    expect(parseMemoryMax(undefined)).toBeNull();
  });

  it('plans an unmeasured project with a cautious default', () => {
    expect(needMiB(undefined)).toBe(Math.ceil(UNKNOWN_PROJECT_MIB * 1.1) + TASK_OVERHEAD_MIB);
    expect(needMiB(1000)).toBe(1100 + TASK_OVERHEAD_MIB);
  });

  it('keeps api and web apart in a 4G scope, and lets api run beside a light project', () => {
    const api = needMiB(1836);
    const web = needMiB(1731);
    expect(mayStart({ held: [api], need: web, limitMiB: 4096 })).toBe(false);
    expect(mayStart({ held: [api], need: needMiB(533), limitMiB: 4096 })).toBe(true);
  });

  it('always starts a task alone, even one larger than the whole limit', () => {
    expect(mayStart({ held: [], need: 9000, limitMiB: 4096 })).toBe(true);
  });

  it('remembers the largest of the recent runs, so a warm incremental run does not shrink the plan', () => {
    let recorded = recordPeak(undefined, 1731);
    recorded = recordPeak(recorded, 554);
    expect(plannedPeak(recorded)).toBe(1731);
    for (let run = 0; run < REMEMBERED_RUNS; run += 1) recorded = recordPeak(recorded, 554);
    expect(recorded).toHaveLength(REMEMBERED_RUNS);
    expect(plannedPeak(recorded)).toBe(554);
    expect(plannedPeak(1200)).toBe(1200);
    expect(plannedPeak(undefined)).toBeUndefined();
  });

  it('warns while there is still room, not only once a project no longer fits', () => {
    expect(headroomWarning({ key: 'apps/api', peakMiB: 1836, limitMiB: 4096 })).toBeNull();
    expect(headroomWarning({ key: 'apps/api', peakMiB: 2700, limitMiB: 4096 })).toContain(
      'apps/api',
    );
    expect(reserveMiB(4096)).toBe(410);
  });

  it('makes the ledger again when another task removed it meanwhile', () => {
    let failures = 2;
    const failing = (code: string) => () => {
      if (failures === 0) return;
      failures -= 1;
      throw Object.assign(new Error(code), { code });
    };
    ensureLedger(failing('ENOENT'));
    expect(failures).toBe(0);
    failures = 1;
    expect(() => {
      ensureLedger(failing('EACCES'));
    }).toThrow('EACCES');
    failures = 100;
    expect(() => {
      ensureLedger(failing('ENOENT'), 3);
    }).toThrow('ENOENT');
  });
});
