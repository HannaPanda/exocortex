import { z } from 'zod';

import {
  SETTING_KEYS,
  type SettingKey,
  settingKeySchema,
  settingsSchema,
  WORKSPACE_SETTING_KEYS,
  type WorkspaceSettingKey,
  workspaceSettingKeySchema,
} from './settings';

/** What the settings routes take and answer; the settings themselves are in `settings.ts`. */

export const settingsResponseSchema = z.object({
  settings: settingsSchema,
  /**
   * Stored rows that failed validation and are therefore being ignored, the
   * running deployment using the default in their place.
   *
   * Dropping them rather than throwing is deliberate (see `resolveSettings`): one
   * hand-edited row must never stop a process from booting. But until this list
   * reached the admin area, the only trace was a log line, so the form showed a
   * default while the table held something else and said nothing about it
   * (issue #27). Empty is the ordinary case.
   */
  invalidKeys: z.array(settingKeySchema),
});
export type SettingsResponse = z.infer<typeof settingsResponseSchema>;

/**
 * A genuine partial: keys the caller did not send stay absent.
 *
 * `settingsSchema.partial()` cannot be used here. Zod keeps each field's
 * `.default()` inside the resulting optional, so parsing
 * `{ 'ai.maxToolIterations': 6 }` returns all twenty keys filled with their
 * defaults. `SettingsService.update` writes one row per key it receives, so a
 * single edit would materialize every default as an explicit `setting` row and
 * pin `ai.defaultModelSlug` to `null`, silently shadowing
 * `OPENROUTER_DEFAULT_MODEL` -- destroying exactly the defaults < env < database
 * order ADR-013 promises. Unwrapping the default before making the field
 * optional keeps absent keys absent while still validating present values.
 */
type UpdateSettingsShape = {
  [K in SettingKey]: z.ZodOptional<ReturnType<(typeof settingsSchema.shape)[K]['unwrap']>>;
};

// `Object.fromEntries` widens the keys to `string` and collapses the values into
// a union, so the per-key mapping has to be restated for the type system. The
// double assertion is the narrowing TypeScript asks for; `UpdateSettingsShape`
// is derived from `settingsSchema.shape` itself, so it cannot drift from the
// runtime shape built directly above it, and the tests in `settings.test.ts`
// pin the resulting parse behaviour.
const updateSettingsShape = Object.fromEntries(
  SETTING_KEYS.map((key) => [key, settingsSchema.shape[key].unwrap().optional()]),
) as unknown as UpdateSettingsShape;

export const updateSettingsRequestSchema = z.object(updateSettingsShape);
export type UpdateSettingsRequest = z.infer<typeof updateSettingsRequestSchema>;

/**
 * A workspace's own patch: the overridable keys, plus the list to unset.
 *
 * `reset` exists because "no override" cannot be expressed as a value. Several
 * keys are nullable, so `null` already means something (`ai.defaultModelSlug:
 * null` is "fall back to the env default"), and sending a key at all creates
 * the row. Unsetting is therefore a separate verb over a separate list, which
 * is also the shape the delete has in the database.
 *
 * Same real-partial construction as `updateSettingsRequestSchema` above, and
 * for the same reason: `settingsSchema.partial()` would fill every absent key
 * with its default and write a full set of override rows on the first save.
 */
type UpdateWorkspaceSettingsShape = {
  [K in WorkspaceSettingKey]: z.ZodOptional<ReturnType<(typeof settingsSchema.shape)[K]['unwrap']>>;
};

const updateWorkspaceSettingsShape = Object.fromEntries(
  WORKSPACE_SETTING_KEYS.map((key) => [key, settingsSchema.shape[key].unwrap().optional()]),
) as unknown as UpdateWorkspaceSettingsShape;

export const updateWorkspaceSettingsRequestSchema = z
  .object({
    ...updateWorkspaceSettingsShape,
    reset: z.array(workspaceSettingKeySchema).max(WORKSPACE_SETTING_KEYS.length).optional(),
  })
  .refine((patch) => (patch.reset ?? []).every((key) => !Object.hasOwn(patch, key)), {
    message: 'A key cannot be set and reset in the same request',
  });
export type UpdateWorkspaceSettingsRequest = z.infer<typeof updateWorkspaceSettingsRequestSchema>;

/**
 * What a workspace sees of its own configuration.
 *
 * Three lists rather than one object, because "what is in force here" and
 * "what did we decide here" are different questions and the form needs both:
 * `settings` is the effective answer after the four layers and the ceilings,
 * `overriddenKeys` is what this workspace has actually set, and
 * `deploymentSettings` is what it would fall back to on reset. Without the
 * third, a reset button cannot say what it would do.
 */
export const workspaceSettingsResponseSchema = z.object({
  settings: settingsSchema,
  deploymentSettings: settingsSchema,
  overriddenKeys: z.array(workspaceSettingKeySchema),
  /** The keys this workspace is allowed to touch at all. Derived, but sent so the form cannot drift. */
  editableKeys: z.array(workspaceSettingKeySchema),
  /**
   * Keys the workspace sees but only a deployment admin sets for it
   * (`SETTING_ADMIN_HELD`, issue #272 step 1d). Never in `editableKeys`.
   */
  adminHeldKeys: z.array(workspaceSettingKeySchema),
  invalidKeys: z.array(settingKeySchema),
});
export type WorkspaceSettingsResponse = z.infer<typeof workspaceSettingsResponseSchema>;
