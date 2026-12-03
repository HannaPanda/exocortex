import { describe, expect, it, vi } from 'vitest';

import { type CaptureResponse } from '@exocortex/contracts';
import { type Logger } from '@exocortex/logger';

import { type ResearchService } from '../research/research.service';

import { CLIP_ICON, ClipService } from './clip.service';
import { type InboxService } from './inbox.service';

const logger = { info: vi.fn() } as unknown as Logger;

function serviceWith(capture: InboxService['capture']) {
  const inbox = { capture } as unknown as InboxService;
  const research = {
    fetch: vi.fn(() => Promise.reject(new Error('no fetch expected'))),
  } as unknown as ResearchService;
  return { service: new ClipService(logger, inbox, research), research };
}

describe('ClipService', () => {
  it('marks a clip with the globe and fetches nothing without fetchPage (issue #347)', async () => {
    const capture = vi.fn((_input: Parameters<InboxService['capture']>[0]) =>
      Promise.resolve({ document: { id: 'doc' }, parent: null } as unknown as CaptureResponse),
    );
    const { service, research } = serviceWith(capture);

    await service.clip({
      workspaceId: 'ws',
      userId: 'user',
      correlationId: 'corr',
      request: { url: 'https://www.example.com/artikel', fetchPage: false },
    });

    expect(capture).toHaveBeenCalledOnce();
    expect(capture.mock.calls[0]?.[0].icon).toBe(CLIP_ICON);
    expect(CLIP_ICON).toBe('lucide:globe');
    expect(research.fetch).not.toHaveBeenCalled();
  });
});
