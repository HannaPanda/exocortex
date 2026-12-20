/**
 * Whether an excerpt shown beside a page is a stretch of its attached files
 * (issue #356, ADR-107). The function lives in `@exocortex/database` since
 * issue #425, because the worker asks it as well: a pinned saved search
 * renders the same snippets into a run's prompt that a search answers here.
 */
export {
  excerptAttachmentTrust,
  excerptFragments,
  excerptStandsInText,
  type PageExcerpt,
} from '@exocortex/database';
