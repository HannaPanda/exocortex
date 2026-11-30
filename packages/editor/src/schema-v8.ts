import { type DocumentMigration, type ProseMirrorDocument } from './contract';

/**
 * Schema version 8 gives the image its size, caption and frame (issue #291).
 *
 * Purely additive: the three attributes default to "as before" (`size: null`,
 * `caption: null`, `border: false`), so a version 7 document is already a
 * valid version 8 one and the migration is an identity, like schema 2 and 3.
 * It exists because `migrateDocument` wants exactly one step per version.
 */
export const SCHEMA_V8_MIGRATION: DocumentMigration = {
  fromVersion: 7,
  toVersion: 8,
  description: 'schema 8: image size, caption and frame',
  migrate: (document: ProseMirrorDocument): ProseMirrorDocument => document,
};
