import { z } from 'zod';

/**
 * Machine-readable API error identifiers. English by design: these are
 * developer-facing contract values, never user-visible copy.
 *
 * The web application maps codes to German messages
 * (`apps/web/src/lib/api/error-messages.ts`).
 */
export const API_ERROR_CODES = [
  'validation_failed',
  'unauthenticated',
  'session_expired',
  'forbidden',
  'not_found',
  'conflict',
  'rate_limited',
  'payload_too_large',
  'unsupported_media_type',
  'workspace_access_denied',
  'document_access_denied',
  'document_archived',
  'document_move_cycle',
  'document_cross_workspace',
  'database_property_config_invalid',
  'database_property_in_use',
  'database_property_date_range_in_use',
  /**
   * An upload named a column that is not a FILES column of the row it goes
   * to, or a page that is no database row (issue #245).
   */
  'database_files_target_invalid',
  /**
   * A FILES value named a file that does not hang on the row: a cell holds
   * the row's own files, uploaded into it (issue #245).
   */
  'database_files_foreign',
  /**
   * A PERSON value named somebody who is not a member of the workspace: a
   * cell may keep a person who left, but only a member can be added (issue
   * #314).
   */
  'database_person_not_member',
  /**
   * A UNIQUE_ID value (issue #339): not a whole number or an id with the
   * column's prefix, already given to another row, or written after the row
   * was created, which only the database itself does.
   */
  'database_unique_id_invalid',
  'database_unique_id_taken',
  'database_unique_id_read_only',
  'database_rows_not_found',
  /**
   * A write or a query named a column (by id or name) that this database
   * does not have, or a name that fits several of its columns (issue #383).
   * `details` is `DatabasePropertyErrorDetails`: what was asked for and the
   * columns to choose from.
   */
  'database_property_unknown',
  'database_property_ambiguous',
  /**
   * A SELECT or MULTI_SELECT value that is neither an option id of its column
   * nor exactly one option's label, or a label several options share (issue
   * #383). `details` is `DatabaseOptionErrorDetails`, with the options.
   */
  'database_option_unknown',
  'database_option_ambiguous',
  /**
   * An AI instruction that cannot be stored on this column (issue #237):
   * `details.reason` is one of `AI_FILL_CONFIG_PROBLEMS`.
   */
  'database_property_ai_invalid',
  /** The column has no AI instruction to fill it with (issue #237). */
  'ai_fill_not_configured',
  /** AI is switched off here, so no column can be filled (issue #237). */
  'ai_fill_unavailable',
  /** More rows than one batch may hold (`ai.fillMaxRowsPerRun`, issue #237). */
  'ai_fill_too_many_rows',
  /** The batch is over and cannot be cancelled or written into (issue #237). */
  'ai_fill_finished',
  /** A route the worker's own token of that batch calls, and nobody else (issue #237). */
  'ai_fill_worker_only',
  'collaboration_ticket_invalid',
  'collaboration_ticket_expired',
  'collaboration_read_only',
  'attachment_access_denied',
  'ai_provider_unavailable',
  /**
   * No provider of the selected model can serve this request: the prompt is
   * larger than any of their windows, or none supports what the run needs
   * (ADR-032). Distinct from `ai_provider_unavailable`, which means the
   * provider is down -- this one is about the request, and says so.
   */
  'ai_no_eligible_provider',
  'internal_error',
  'admin_required',
  'api_token_invalid',
  'api_token_expired',
  'api_token_insufficient_scope',
  'ai_model_unknown',
  'ai_model_disabled',
  'ai_tools_unavailable',
  'ai_image_unavailable',
  /**
   * A cover on a page reached only through a share is paid for by one of the
   * reader's own workspaces, and the reader has none (issue #264).
   */
  'ai_image_no_own_workspace',
  /**
   * A picture asked for without a page, from outside an AI run in a chat
   * (issue #350): there is no conversation it could go into.
   */
  'ai_image_target_required',
  'ai_tool_limit_exceeded',
  'ai_conversation_locked',
  /** The conversation's history is being summarised on request (issue #287). */
  'ai_conversation_compacting',
  /** The pagination cursor of a conversation listing is not one this API issued. */
  'ai_conversation_cursor_invalid',
  /**
   * A message named an attachment that is not an unsent file of this
   * conversation: gone, sent already, or somebody else's (issue #223).
   */
  'ai_chat_attachment_invalid',
  /** More pictures on one message than one run describes (`ai.visionMaxImagesPerRun`, issue #223). */
  'ai_chat_attachments_limit',
  'document_content_conflict',
  /**
   * A narrow write named a block that is not on the page (issue #111). Its own
   * code rather than `not_found`, because the page was found and the block was
   * not, and a caller that reads the difference knows to read the page again
   * instead of checking the page id.
   */
  'document_block_not_found',
  /** Two block identifiers that are not siblings, or in the wrong order. */
  'document_block_range_invalid',
  'document_heading_not_found',
  /** The heading occurs more than once, so the section is not addressed. */
  'document_heading_not_unique',
  'document_patch_not_found',
  'document_patch_not_unique',
  'document_content_lossy',
  /**
   * An agent tried to make an already oversized page bigger (issue #118). Its
   * own code because the answer is a structural one: the message names the
   * page's biggest sections and the call that moves one away, and a generic
   * refusal would have the writer retry in halves until it fits.
   */
  'document_page_oversized',
  'attachment_text_unavailable',
  /**
   * A text read named a stretch that is not there (issue #133): pages of a
   * text whose pages are unknown, a page past the last, an empty range. The
   * reason says which; the map of the whole text is the way back.
   */
  'attachment_text_range_invalid',
  /**
   * The image read was asked for a file that is not a raster image it can
   * hand over (issue #204): a PDF, an SVG, a video. The way to the bytes is a
   * download ticket, which the message names.
   */
  'attachment_not_image',
  /**
   * The picture cannot be cropped or turned (issue #311): not a PNG, JPEG,
   * WebP or AVIF, animated, undecodable, or a chat picture on no page.
   */
  'attachment_not_editable',
  /**
   * The image could not be brought under the per-image byte limit, or not
   * decoded at all (issue #204). A smaller `maxEdge` is the first thing to try.
   */
  'attachment_image_unreadable',
  'setting_unknown',
  'setting_not_overridable',
  'setting_above_deployment_ceiling',
  /**
   * A workspace's own value of a key only a deployment admin sets for it
   * (`SETTING_ADMIN_HELD`, issue #272 step 1d), such as its storage limit.
   */
  'setting_admin_only',
  'credential_storage_unavailable',
  /**
   * A key handed to a connection route by a run of the built-in AI (issue
   * #406, ADR-129): a model never handles a key, so a person types it at the
   * browser or an agent hands it in with the person's own token.
   */
  'ai_connection_secret_from_run',
  /**
   * A connection order names a connection that is not the caller's own, or
   * one for a provider twice in a way the order cannot mean (issue #406).
   */
  'ai_connection_route_invalid',
  /**
   * A run of the built-in AI tried to change which providers may see a
   * person's work (issue #406, stage 4): only the person decides that.
   */
  'ai_privacy_from_run',
  'memory_unavailable',
  /** Only the deployment's key could pay, and it may not here (issue #418). */
  'ai_own_key_required',
  /**
   * Nobody in this memory area answers to the name a message was addressed to
   * (issue #51). Its own code because the caller is usually a model: the
   * details carry the names it may use, and a generic validation failure would
   * have it guess again.
   */
  'agent_message_recipient_unknown',
  'entity_layer_unavailable',
  'entity_exists',
  'entity_candidate_promoted',
  'workspace_slug_taken',
  'invitation_invalid',
  'invitation_expired',
  'invitation_already_used',
  'invitation_email_taken',
  /** The invited address belongs to somebody who is in that workspace already (issue #442). */
  'invitation_already_member',
  /**
   * An invitation is accepted or declined by the invited person, signed in at
   * the browser (issue #442): no token and no run joins a workspace for them.
   */
  'invitation_browser_only',
  'user_disabled',
  'project_file_not_found',
  'project_file_exists',
  'project_not_a_text_file',
  'project_patch_not_found',
  'project_patch_not_unique',
  'project_too_many_files',
  'project_write_failed',
  'project_archive_unreadable',
  'project_archive_too_large',
  'project_empty',
  'collaboration_unavailable',
  'web_research_unavailable',
  'web_address_refused',
  'web_fetch_failed',
  /** This page is already a template; marking it a second time would be a no-op. */
  'template_exists',
  /** Only ordinary pages can be templates: not a database, not a project. */
  'template_not_a_page',
  /**
   * The stored question no longer compiles: it filters on a property of a
   * database that has since changed, or it names a database that is gone. The
   * query has to be edited, and no retry will help (issue #74).
   */
  'saved_query_invalid',
  /**
   * The parent a work item was given is in another workspace, is the item
   * itself, or sits below it (issue #138). One code for the three, because
   * the fix is the same: name a different parent.
   */
  'work_item_parent_invalid',
  /** The account named as assignee is not a member of the item's workspace. */
  'work_item_assignee_invalid',
  /** A page named as context or result is not in the item's workspace, or not readable. */
  'work_item_ref_invalid',
  /** The item is done, failed or cancelled; reopen it before starting another run. */
  'work_item_closed',
  /** The linked runs have already spent the item's budget. */
  'work_item_budget_exhausted',
  /**
   * The work item's agent profile says a person closes it (issue #143): a run
   * under that profile sets it to `review` instead of `done`.
   */
  'work_item_review_required',
  /**
   * A child that writes directly cannot start while a directly writing
   * sibling has a run in flight (issue #144); proposing children run together.
   */
  'work_item_sibling_writing',
  /** An id named as a child to wait for or read is not a child of this item. */
  'work_item_child_invalid',
  /** The item has as many children as one piece of work may hand on. */
  'work_item_children_limit',
  /** Only a child the built-in AI holds can be started on handing it on. */
  'work_item_start_needs_assistant',
  /** `done` while a child is still open; close or cancel the children first. */
  'work_item_children_open',
  /**
   * A structured result that does not match the fields the work declared
   * (issue #162): an unknown field, a wrong type, a value not allowed, or a
   * required field missing when the work is handed in. `details.problems`
   * names each one.
   */
  'work_item_result_invalid',
  /**
   * A run of the built-in AI reports on its work and sets none of its terms
   * (issue #425): budget, parent, assignee, priority, title, goal, the
   * criteria themselves, write mode and profile are a person's or a writing
   * credential's. `details.fields` names what was refused.
   */
  'work_item_terms_human_only',
  /**
   * A run of the built-in AI reaches only its own work item and the parts
   * handed on below it (issue #425); a chat turn has no work item of its own.
   */
  'work_item_outside_run',
  /**
   * The work would run under a looser agent profile than the run handing it
   * on (issue #425): fewer limits, more tools, or a laxer approval.
   */
  'work_item_profile_looser_than_run',
  /** Another agent profile in this workspace already has that name. */
  'agent_profile_name_taken',
  /**
   * A profile names something that is not there: a rule page outside the
   * workspace, or a model that is not enabled.
   */
  'agent_profile_invalid',
  /** Another eval case in this workspace already has that name (issue #146). */
  'eval_case_name_taken',
  /**
   * An eval case names something that is not there, or its checks do not fit
   * its mode: a start page outside the workspace, a profile of another one, a
   * check on a fixture page the case does not bring.
   */
  'eval_case_invalid',
  /**
   * An answer pattern of an eval check is not in the linear-time syntax
   * (lookaround, backreferences) or compiles to a program over the size bound.
   */
  'eval_pattern_unsupported',
  /** Cases times variants times repetitions is more attempts than one eval run may start. */
  'eval_run_too_large',
  /** A proposal made by an eval attempt is evidence and is never applied (issue #146). */
  'eval_changeset_not_appliable',
  /** The attempt has not finished yet; a review needs its result. */
  'eval_attempt_not_finished',
  /** An eval attempt could not be started: no run came of it. Says nothing about the model. */
  'eval_launch_failed',
  /**
   * An eval attempt's run reaches for something people use (issue #425,
   * ADR-074): a work item, a delegation, a run of its own, or a question to
   * a person or about a work item.
   */
  'eval_replay_refused',
  /** Another workflow in this workspace already has that name (issue #160). */
  'workflow_name_taken',
  /** The draft cannot be published as it is; `details.problems` says why, element by element. */
  'workflow_invalid',
  /** The draft moved on since the revision the caller named: re-read, then decide again. */
  'workflow_revision_conflict',
  /** Only a published workflow can be enabled. */
  'workflow_not_published',
  /** Publishing and switching on are a person's, at the browser: never an agent's or a run's (issue #165). */
  'workflow_human_only',
  /** Granting a work item pages to write by itself is a person's, at the browser (issue #208). */
  'work_item_autonomy_human_only',
  /** A granted page is not an editable page of the work item's workspace (issue #208). */
  'work_item_autonomy_page_invalid',
  /** A scoped run has created as many pages in its granted subtrees as one run may (issue #397). */
  'autonomy_new_page_limit',
  /** The deployment does not allow external MCP servers (`ai.externalMcpEnabled`, issue #196). */
  'external_mcp_disabled',
  /** Connecting a server or approving its tools is a person's, at the browser (issue #196). */
  'external_mcp_human_only',
  /** No calendar account of the caller's with that id (issue #379). */
  'calendar_account_not_found',
  /** The deployment's own calendar is configured on the server, not in a person's settings. */
  'calendar_account_managed_by_deployment',
  /** The same login is already connected for that workspace. */
  'calendar_account_exists',
  /** The connection check failed; `details.problem` says why (`calendarConnectionProblemSchema`). */
  'calendar_connection_failed',
  /** Another server in this workspace already has that key. */
  'external_mcp_key_taken',
  /** The workspace already has as many servers as `EXTERNAL_MCP_LIMITS` allows. */
  'external_mcp_limit_reached',
  /** The tool has a problem or was not listed at the last check, so it cannot be approved. */
  'external_mcp_tool_unusable',
  /** A run of the built-in AI drafted an agent under a looser profile than its own; `details.problems` names the nodes. */
  'workflow_exceeds_author',
  /** A run of this workflow has not finished; it cannot be deleted under it. */
  'workflow_has_active_runs',
  /** Workflows are switched off for this workspace (`workflows.enabled`, issue #161). */
  'workflows_disabled',
  /** The run has already finished; there is nothing left to cancel. */
  'workflow_run_finished',
  /** No trigger was named and the version has none or several manual ones. */
  'workflow_trigger_ambiguous',
  /** A work item's first checkpoint came without a summary; later ones carry it forward (issue #142). */
  'work_checkpoint_summary_required',
  /** The named checkpoint does not belong to this work item. */
  'work_checkpoint_not_found',
  /** The attention item was already resolved or became obsolete; it moves only once. */
  'attention_item_settled',
  /** The chosen option is not one the item offers, or the item needs one and none was chosen. */
  'attention_option_invalid',
  /** The item asks for an answer in words, and none was given. */
  'attention_note_required',
  /** The named recipient is not a member of the workspace, or the work item is not in it. */
  'attention_target_invalid',
  /** A page an approval is to be bound to changed since the asker read it (issue #140). */
  'attention_subject_changed',
  /** A workflow's approval is answered by a person, never by an agent or the built-in AI (issue #163). */
  'attention_human_only',
  /** An approval of a changeset is settled by deciding the changeset, never by an answer alone (issue #398). */
  'attention_changeset_undecided',
  /**
   * An approval of a refused call is decided where its values are shown: the
   * browser, or a Telegram notice that carries them (issue #427, ADR-141).
   */
  'app_decision_call_in_browser',
  /** The changeset was already handed in; only a draft takes or loses changes (issue #141). */
  'changeset_not_draft',
  /** Every change of the changeset is decided; nothing is left to apply or reject. */
  'changeset_closed',
  /** A changeset without a single change cannot be handed in. */
  'changeset_empty',
  /** A page, parent, work item or earlier changeset named here is not in this workspace. */
  'changeset_target_invalid',
  /** Pinning context sources is switched off for this workspace (`ai.maxPinnedSources` is 0). */
  'pinned_sources_disabled',
  /** The conversation already pins as many sources as `ai.maxPinnedSources` allows. */
  'pinned_sources_limit_reached',
  /** The saved query does not exist or is not in the conversation's workspace. */
  'saved_query_access_denied',
  /** Only a database page has views, so only one can be pinned as a view. */
  'document_not_a_collection',
  /**
   * The share link does not exist, was withdrawn, or has expired (issue #83).
   * One code for all three on purpose: telling an anonymous caller which of
   * them it was would turn the route into an oracle for guessed tokens.
   */
  'share_link_invalid',
  /** This page is already shared with that account; change the existing share. */
  'share_exists',
  /** Nobody here has that email address, so there is no account to share with. */
  'share_grantee_unknown',
  /** A page cannot be shared with the person who would reach it anyway. */
  'share_grantee_is_member',
  /**
   * The credential is confined to certain pages and this one is not among them
   * (issue #83). Distinct from `document_access_denied`, which is about the
   * account: this one says the *token* is narrower than its owner.
   */
  'token_scope_exceeded',
  /**
   * The upload ticket does not exist, was already used, or has expired
   * (ADR-064). One code for all three, like `share_link_invalid`: the redeem
   * route is public, and telling a caller which it was would make it an
   * oracle for guessed tickets. The cure is the same either way: mint a new one.
   */
  'upload_ticket_invalid',
  /**
   * The download ticket does not exist, was already used, or has expired
   * (issue #204). One code for all three, exactly as `upload_ticket_invalid`.
   */
  'download_ticket_invalid',
  /**
   * The part address of a large upload names no open upload (issue #272):
   * finished, cancelled, expired, or never valid. One code for all, like the
   * tickets: the route is public.
   */
  'large_upload_invalid',
  /** A large upload asked to finish while parts are still missing. */
  'large_upload_incomplete',
  /** A large upload that has already ended was asked to change. */
  'large_upload_ended',
  /**
   * The file would take its workspace past the storage limit an admin set
   * (issue #272, step 1c). `details` carries `limitBytes`, `usedBytes` and
   * `requestedBytes`, so every surface can say by how much.
   */
  'storage_limit_reached',
  /**
   * A personal data export was asked for more often than a day allows
   * (issue #150, ADR-128). `details` carries `limit` and `retryAfter`.
   */
  'account_export_limit',
  /** The export has not finished yet, or it failed: there is no archive to download. */
  'account_export_not_ready',
  /** The export's archive has expired and was deleted. */
  'account_export_expired',
  /**
   * A credential confined to pages (ADR-044) asked for the whole account's
   * data, which is more than it may reach.
   */
  'account_export_confined',
  /**
   * Marking stored foreign text as safe (issue #430) is the person's, at the
   * browser: a run, an agent session and every bearer token are refused.
   */
  'foreign_mark_human_only',
  /** The content changed since the person saw it; the list has the new fingerprint. */
  'foreign_mark_stale',
  /** The thing named is not foreign for the caller, or not one they may read. */
  'foreign_mark_not_foreign',
  /** No mark of the caller's with that id. */
  'foreign_mark_not_found',
  /** A credential confined to pages or one workspace asked for the whole account's list. */
  'foreign_content_confined',
  /**
   * An account deletion (issue #150, ADR-131) was asked for with a bearer
   * token or by a run. Only the person at the browser deletes their own
   * account, and no run of the built-in AI deletes any.
   */
  'account_deletion_browser_only',
  /** The password confirming an own account deletion was wrong. */
  'account_deletion_password_invalid',
  /**
   * An account without a password confirms its deletion with a fresh
   * sign-in, and this session is older than that allows.
   */
  'account_deletion_reauth_required',
  /** The deployment's last active admin cannot be deleted. */
  'account_deletion_last_admin',
  /**
   * The account is the only OWNER of a workspace other people are members
   * of. `details.workspaces` names them; ownership has to move first.
   */
  'account_deletion_sole_owner',
  /** A deletion is already waiting for this account; cancel it rather than re-enable the account. */
  'account_deletion_pending',
  /** The deletion already started removing data, or is finished: it cannot be taken back. */
  'account_deletion_not_cancellable',
  /** This deployment has no Telegram bot configured (issue #211, ADR-134). */
  'channel_unavailable',
  /**
   * A run of the built-in AI asked to change a messenger link. Only the person
   * does that, at the browser or with their own token.
   */
  'channel_from_run',
  /** A credential confined to pages or one workspace asked about a messenger link. */
  'channel_confined',
  /** The account has no linked chat on this channel. */
  'channel_not_linked',
  /** Too many pairing codes were asked for within the hour. */
  'channel_code_limit',
  /** The chosen workspace cannot take a channel's conversations (a memory workspace). */
  'channel_workspace_invalid',
  /**
   * The approval buttons in a messenger chat were switched with a token. Only
   * the person does that, signed in at the browser (issue #211, ADR-137).
   */
  'channel_approval_buttons_browser_only',
  /** Whether a client asks its person is the person's switch, at the browser (issue #445). */
  'ask_person_browser_only',
  /**
   * A native app's sign-in was approved with something other than a browser
   * session (issue #434, ADR-138). Only the person, signed in at the browser,
   * lets an app in.
   */
  'app_authorization_browser_only',
  /**
   * A run of the built-in AI asked to transcribe a voice message (issue #211,
   * ADR-136). Voice is a person's input; a run has text.
   */
  'transcription_from_run',
  /**
   * Consent to voice messages was given or withdrawn with a token. Only the
   * person does that, signed in at the browser (ADR-136).
   */
  'transcription_consent_browser_only',
  /** The consent named other terms than the ones in force: read them again and consent to those. */
  'transcription_terms_changed',
  /** Reading out was asked by a run of the built-in AI, which has nobody listening (issue #436). */
  'speech_from_run',
  /** Consent to reading out was given or withdrawn with a token (ADR-143). */
  'speech_consent_browser_only',
  /** The consent named other terms than the ones in force. */
  'speech_terms_changed',
  /** Nothing is read out now; `details.blockedBy` says why (`SPEECH_BLOCKS`). */
  'speech_blocked',
  /** The answer holds nothing to read out (code only, or empty). */
  'speech_empty',
  /** The voice does not exist in the paying account. */
  'speech_voice_not_found',
  /** ElevenLabs refused the paying key, or its characters are used up. */
  'speech_key_refused',
  /** ElevenLabs answered with an error, or not in time. */
  'speech_provider_failed',
  /**
   * The worker's service token (a run of the built-in AI) asked for a
   * person's request: a write of the admin class, a share, an invitation,
   * deleting a work item or deciding a proposal (issue #425).
   */
  'run_person_only',
  /**
   * A proposal was applied or rejected by anything but a person signed in at
   * the browser: a run, an agent, or a bearer token (issue #425, ADR-070).
   */
  'changeset_human_only',
  /**
   * A granted run wrote a page that acts on later runs: an AI rule page, a
   * template or a profile's rule page (issue #425, ADR-121 addendum).
   */
  'autonomy_guides_runs',
  /**
   * A run of the built-in AI changed a page that acts on later runs by
   * itself: its text, title, place, standing or row values. It proposes the
   * change instead (issue #431, ADR-121 addendum).
   */
  'run_guides_runs',
  /**
   * Approvals in the app were switched with a token. Only the person does
   * that, signed in at the browser (issue #438, ADR-140).
   */
  'app_approvals_browser_only',
  /** Switching approvals in the app on: the password is not correct. */
  'app_approvals_password_invalid',
  /** Switching approvals in the app on, for an account without a password: sign in again first. */
  'app_approvals_reauth_required',
  /** A route of the app's own device was called with anything but that app's token. */
  'app_device_only',
  /** Approvals in the app are switched off for this device. */
  'app_approvals_off',
  /** The device was signed out while the decision was on its way. */
  'app_device_revoked',
  /** No window to hand in a key is open: switch approvals on again in the browser. */
  'app_key_enrollment_closed',
  /**
   * The key's attestation does not hold. `details.reason` names the fault:
   * `format`, `chain`, `root`, `expired`, `revoked`, `challenge`,
   * `security_level`, `key`, `user_auth`, `package` or `signing_certificate`.
   */
  'app_attestation_invalid',
  /** Google's revocation list for attestation keys could not be read, or is too old. */
  'app_attestation_revocation_list_unavailable',
  /** The release app's signing certificate is not configured on this deployment. */
  'app_attestation_fingerprint_missing',
  /** The device has no key for signed decisions. */
  'app_decision_no_key',
  /** The challenge is unknown, used already, or belongs to another device. */
  'app_decision_challenge_invalid',
  /** The challenge ran out before it was signed. */
  'app_decision_challenge_expired',
  /** The signature is not the device key's signature over this challenge. */
  'app_decision_signature_invalid',
  /** A page the decision is about changed after the challenge was issued: nothing was decided. */
  'app_decision_revision_changed',
  /** A setting only an admin signed in at the browser changes was sent with a token. */
  'setting_browser_only',
] as const;

export const apiErrorCodeSchema = z.enum(API_ERROR_CODES);
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;

export const apiErrorResponseSchema = z.object({
  code: apiErrorCodeSchema,
  /** Developer-facing English message. Never rendered directly to users. */
  message: z.string(),
  details: z.unknown().optional(),
  correlationId: z.string(),
});

export interface ApiErrorResponse {
  code: ApiErrorCode;
  message: string;
  details?: unknown;
  correlationId: string;
}

/** HTTP status mapping for every error code. Single source of truth. */
export const API_ERROR_STATUS: Record<ApiErrorCode, number> = {
  validation_failed: 400,
  unauthenticated: 401,
  session_expired: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  payload_too_large: 413,
  unsupported_media_type: 415,
  workspace_access_denied: 403,
  document_access_denied: 403,
  document_archived: 409,
  document_move_cycle: 422,
  document_cross_workspace: 422,
  database_property_config_invalid: 422,
  database_property_in_use: 409,
  database_property_date_range_in_use: 409,
  database_files_target_invalid: 422,
  database_files_foreign: 422,
  database_person_not_member: 422,
  database_unique_id_invalid: 422,
  database_unique_id_taken: 409,
  database_unique_id_read_only: 422,
  database_rows_not_found: 404,
  database_property_unknown: 422,
  database_property_ambiguous: 422,
  database_option_unknown: 422,
  database_option_ambiguous: 422,
  database_property_ai_invalid: 422,
  ai_fill_not_configured: 409,
  ai_fill_unavailable: 503,
  ai_fill_too_many_rows: 422,
  ai_fill_finished: 409,
  ai_fill_worker_only: 403,
  collaboration_ticket_invalid: 401,
  collaboration_ticket_expired: 401,
  collaboration_read_only: 403,
  attachment_access_denied: 403,
  ai_provider_unavailable: 503,
  // The request, not the upstream: a smaller prompt or another model works.
  ai_no_eligible_provider: 422,
  internal_error: 500,
  admin_required: 403,
  api_token_invalid: 401,
  api_token_expired: 401,
  // The credential is valid, it simply may not do this. 403, not 401: retrying
  // with the same token will never help.
  api_token_insufficient_scope: 403,
  ai_model_unknown: 404,
  ai_model_disabled: 409,
  ai_tools_unavailable: 503,
  ai_image_unavailable: 503,
  ai_image_no_own_workspace: 409,
  ai_image_target_required: 400,
  ai_tool_limit_exceeded: 429,
  ai_conversation_locked: 409,
  ai_conversation_compacting: 409,
  ai_conversation_cursor_invalid: 400,
  ai_chat_attachment_invalid: 409,
  ai_chat_attachments_limit: 422,
  document_content_conflict: 409,
  document_block_not_found: 404,
  document_block_range_invalid: 422,
  document_heading_not_found: 404,
  // 409 rather than 422: the request is well formed, the page is simply in a
  // state where it does not name one section. Naming the candidates in the
  // details is what makes the next call the right one.
  document_heading_not_unique: 409,
  document_patch_not_found: 404,
  document_patch_not_unique: 409,
  document_content_lossy: 422,
  // 409 rather than 422: the request is perfectly well formed, and the same
  // request against the same page a few sections lighter would succeed. It is
  // the page's state that refuses it, which is what 409 says.
  document_page_oversized: 409,
  attachment_text_unavailable: 409,
  attachment_text_range_invalid: 422,
  // 422: the request is well formed, the file is simply not something the
  // image read can turn into pixels, and asking again will not change that.
  attachment_not_image: 422,
  attachment_not_editable: 422,
  attachment_image_unreadable: 422,
  setting_unknown: 400,
  // A deployment-wide key arrived in a workspace patch (ADR-023). 400 rather
  // than 403: the caller may well administer this workspace, the key is simply
  // not one a workspace gets to answer.
  setting_not_overridable: 400,
  // An override above the deployment ceiling. Refused rather than clamped, so
  // the form can say what happened; resolving clamps as well, and that is the
  // half that still holds when the ceiling is lowered afterwards.
  setting_above_deployment_ceiling: 400,
  // An admin-held key in a workspace patch (issue #272, step 1d). 403 because
  // the key is one this workspace has, only not one its owner may decide.
  setting_admin_only: 403,
  // This deployment has no `CREDENTIAL_ENCRYPTION_KEY`, so a workspace's own
  // provider key cannot be stored (ADR-023). 503 rather than 400: the request
  // was fine, the deployment is missing a line in its environment.
  credential_storage_unavailable: 503,
  // Refused for how the request arrived, not for what it asks: the same
  // person at the browser or over MCP may (issue #406).
  ai_connection_secret_from_run: 403,
  ai_connection_route_invalid: 400,
  ai_privacy_from_run: 403,
  // The deployment has no memory area configured, or switched it off. 503,
  // not 404: the route exists and will work once somebody names a workspace.
  memory_unavailable: 503,
  ai_own_key_required: 409,
  // The addressee is not a member of this memory area. 404 rather than 403:
  // there is nobody to refuse access on behalf of, the name simply answers to
  // no account here.
  agent_message_recipient_unknown: 404,
  // No entity database is configured, or the layer is switched off. 503 for
  // the same reason as above: the route works the moment somebody names one.
  entity_layer_unavailable: 503,
  // An entity with this name is already there. 409 rather than a silent reuse:
  // adding a spelling to the existing one is almost always what was meant, and
  // quietly returning the other row would hide the collision.
  entity_exists: 409,
  // The candidate has already become an entity. Confirming it twice would
  // create a second row for the same name.
  entity_candidate_promoted: 409,
  workspace_slug_taken: 409,
  // Unknown token, or one that was revoked. 404, not 401: there is nothing to
  // authenticate as, and every wrong token has to look identical -- a 401 here
  // and a 404 there would tell somebody probing which tokens exist.
  invitation_invalid: 404,
  invitation_expired: 410,
  invitation_already_used: 409,
  // Somebody already has an account for this address, so an invitation would
  // create a second one. They sign in instead.
  invitation_email_taken: 409,
  invitation_already_member: 409,
  invitation_browser_only: 403,
  // The credential is genuine and the account exists; it has been switched off.
  // 403, not 401: signing in again will not help.
  user_disabled: 403,
  // The account authored pages, comments or uploads, so it cannot be deleted
  // without taking that history with it. Disabling is the way out.
  // The project refusals (issue #43, ADR-027). Each one is its own code rather
  // than one `project_write_refused`, because an agent recovers from them
  // differently: a missing file is created, an occupied path is renamed, an
  // ambiguous patch is re-anchored with more context. One code would force it
  // to parse a German sentence to find out which.
  project_file_not_found: 404,
  project_file_exists: 409,
  project_not_a_text_file: 409,
  project_patch_not_found: 409,
  // The anchor matched more than once. 409, and the message says how often.
  project_patch_not_unique: 409,
  project_too_many_files: 409,
  // The collaboration server took the write and could not apply it. 502: this
  // deployment's own downstream failed, and the caller did nothing wrong.
  project_write_failed: 502,
  // The archive refusals (issue #54). An archive is foreign input, so both of
  // these describe the file the caller sent rather than anything here: one is
  // not a ZIP at all, the other unpacks to more than this deployment allows.
  project_archive_unreadable: 422,
  project_archive_too_large: 413,
  // Nothing to put in an archive. 409 rather than 404: the project is there.
  project_empty: 409,
  // The collaboration server could not be reached at all, so a project write
  // did not happen. 503 rather than 500: it is a service that is down, and
  // trying again in a moment is the right response.
  collaboration_unavailable: 503,
  // Web research is switched off, or this deployment configured no browser and
  // no search instance (issue #26). 503 rather than 404: the route exists and
  // works the moment somebody sets `STEEL_BASE_URL` and flips the setting.
  web_research_unavailable: 503,
  // The address a caller asked for is not one this deployment will fetch: a
  // scheme other than http(s), or a name that resolves somewhere private. 422
  // rather than 403, because nothing about the caller's rights would change it
  // -- it is the address that is wrong, and another one works.
  web_address_refused: 422,
  // The page did not load: DNS failure, a refused connection, a timeout in the
  // browser. 502, because the failure is on the far side and the caller's next
  // move is a different address, not a different token.
  web_fetch_failed: 502,
  template_exists: 409,
  template_not_a_page: 422,
  // 422 rather than 500: the request is well formed and the caller is allowed,
  // but the question it names cannot be asked of the schema as it stands now.
  saved_query_invalid: 422,
  // Well formed and allowed, but the named parent or page cannot be used for
  // this item. 422: a different id fixes it, a retry does not.
  work_item_parent_invalid: 422,
  work_item_assignee_invalid: 422,
  work_item_ref_invalid: 422,
  // 409: the item is in a state that forbids this, and a decision (reopen,
  // raise the budget) is what changes that.
  work_item_closed: 409,
  work_item_budget_exhausted: 409,
  work_item_review_required: 409,
  work_item_sibling_writing: 409,
  work_item_child_invalid: 422,
  work_item_children_limit: 409,
  work_item_start_needs_assistant: 422,
  work_item_children_open: 409,
  work_item_result_invalid: 422,
  // 403: no retry and no other id makes them allowed; a person decides.
  work_item_terms_human_only: 403,
  work_item_outside_run: 403,
  work_item_profile_looser_than_run: 403,
  agent_profile_name_taken: 409,
  agent_profile_invalid: 400,
  eval_case_name_taken: 409,
  eval_case_invalid: 422,
  eval_pattern_unsupported: 422,
  eval_run_too_large: 422,
  eval_changeset_not_appliable: 409,
  eval_attempt_not_finished: 409,
  eval_launch_failed: 500,
  eval_replay_refused: 403,
  workflow_name_taken: 409,
  workflow_invalid: 422,
  workflow_revision_conflict: 409,
  workflow_not_published: 409,
  workflow_human_only: 403,
  work_item_autonomy_human_only: 403,
  work_item_autonomy_page_invalid: 422,
  autonomy_new_page_limit: 403,
  external_mcp_disabled: 409,
  external_mcp_human_only: 403,
  calendar_account_not_found: 404,
  calendar_account_managed_by_deployment: 409,
  calendar_account_exists: 409,
  calendar_connection_failed: 422,
  external_mcp_key_taken: 409,
  external_mcp_limit_reached: 409,
  external_mcp_tool_unusable: 422,
  workflow_exceeds_author: 422,
  workflow_has_active_runs: 409,
  workflows_disabled: 409,
  workflow_run_finished: 409,
  workflow_trigger_ambiguous: 422,
  work_checkpoint_summary_required: 422,
  work_checkpoint_not_found: 404,
  // Somebody else settled it first, or the work moved on: re-read, do not retry.
  attention_item_settled: 409,
  attention_option_invalid: 422,
  attention_note_required: 422,
  attention_target_invalid: 422,
  attention_subject_changed: 409,
  attention_human_only: 403,
  attention_changeset_undecided: 409,
  app_decision_call_in_browser: 409,
  // The changeset is past the state this asks for: handed in, or decided.
  changeset_not_draft: 409,
  changeset_closed: 409,
  changeset_empty: 422,
  changeset_target_invalid: 422,
  // 409 rather than 403: the deployment allows it, this workspace does not, and
  // the caller's next move is a setting rather than a different token.
  pinned_sources_disabled: 409,
  pinned_sources_limit_reached: 409,
  saved_query_access_denied: 403,
  document_not_a_collection: 422,
  // Unknown link, withdrawn link, expired link: one code and one status for
  // all three (issue #83). 404 for the same reason `invitation_invalid` is
  // one -- an anonymous caller must not be able to tell a wrong guess from a
  // right guess that has been revoked.
  share_link_invalid: 404,
  share_exists: 409,
  share_grantee_unknown: 404,
  // 409 rather than 403: nothing is wrong with the caller, the page simply
  // needs no share to reach the person they named.
  share_grantee_is_member: 409,
  // The credential is genuine and its owner may well be allowed; this token
  // was issued for other pages. 403, because no retry with it will help.
  token_scope_exceeded: 403,
  // 404 for the reason `share_link_invalid` is one: an anonymous caller must
  // not learn whether a ticket ever existed.
  upload_ticket_invalid: 404,
  download_ticket_invalid: 404,
  large_upload_invalid: 404,
  large_upload_incomplete: 409,
  large_upload_ended: 409,
  // 409 like an oversized page: the request is well formed, the workspace's
  // state refuses it, and the same file fits once something is deleted.
  storage_limit_reached: 409,
  account_export_limit: 429,
  account_export_not_ready: 409,
  account_export_expired: 410,
  account_export_confined: 403,
  foreign_mark_human_only: 403,
  foreign_mark_stale: 409,
  foreign_mark_not_foreign: 404,
  foreign_mark_not_found: 404,
  foreign_content_confined: 403,
  account_deletion_browser_only: 403,
  account_deletion_password_invalid: 403,
  account_deletion_reauth_required: 403,
  account_deletion_last_admin: 409,
  account_deletion_sole_owner: 409,
  account_deletion_pending: 409,
  account_deletion_not_cancellable: 409,
  channel_unavailable: 409,
  channel_from_run: 403,
  channel_confined: 403,
  channel_not_linked: 404,
  channel_code_limit: 429,
  channel_workspace_invalid: 422,
  channel_approval_buttons_browser_only: 403,
  ask_person_browser_only: 403,
  app_authorization_browser_only: 403,
  transcription_from_run: 403,
  transcription_consent_browser_only: 403,
  transcription_terms_changed: 409,
  speech_from_run: 403,
  speech_consent_browser_only: 403,
  speech_terms_changed: 409,
  speech_blocked: 409,
  speech_empty: 422,
  speech_voice_not_found: 404,
  speech_key_refused: 402,
  speech_provider_failed: 502,
  run_person_only: 403,
  changeset_human_only: 403,
  autonomy_guides_runs: 403,
  run_guides_runs: 403,
  app_approvals_browser_only: 403,
  app_approvals_password_invalid: 403,
  app_approvals_reauth_required: 403,
  app_device_only: 403,
  app_approvals_off: 403,
  app_device_revoked: 403,
  app_key_enrollment_closed: 409,
  app_attestation_invalid: 422,
  app_attestation_revocation_list_unavailable: 503,
  app_attestation_fingerprint_missing: 409,
  app_decision_no_key: 409,
  app_decision_challenge_invalid: 409,
  app_decision_challenge_expired: 410,
  app_decision_signature_invalid: 403,
  app_decision_revision_changed: 409,
  setting_browser_only: 403,
};
