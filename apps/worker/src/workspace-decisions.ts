import { type DecisionProvider } from '@exocortex/ai';

/**
 * Who answers a decision about one workspace's content, or `null` for nobody.
 *
 * Asked per workspace and per job (issue #418): the resolver, as `system`,
 * says whose key pays for this content. With nobody to pay a file stays
 * foreign and a shadow measures nothing.
 */
export type WorkspaceDecisions = (workspaceId: string) => Promise<DecisionProvider | null>;
