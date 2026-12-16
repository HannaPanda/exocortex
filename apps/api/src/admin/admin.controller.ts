import { Body, Controller, Delete, Get, Headers, Param, Patch, Query } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';

import { type VerifiedSession } from '@exocortex/auth';
import {
  type AdminOverviewResponse,
  adminOverviewResponseSchema,
  type AdminUser,
  type AdminUserListQuery,
  adminUserListQuerySchema,
  type AdminUserListResponse,
  adminUserListResponseSchema,
  adminUserSchema,
  type AiUsageQuery,
  aiUsageQuerySchema,
  type AiUsageResponse,
  aiUsageResponseSchema,
  type DecisionShadowReport,
  type DecisionShadowReportQuery,
  decisionShadowReportQuerySchema,
  decisionShadowReportSchema,
  type DeleteUserResponse,
  deleteUserResponseSchema,
  type OpsNoticeListQuery,
  opsNoticeListQuerySchema,
  type OpsNoticeListResponse,
  opsNoticeListResponseSchema,
  type SettingsResponse,
  settingsResponseSchema,
  type StorageUsageResponse,
  storageUsageResponseSchema,
  type ToolUsageQuery,
  toolUsageQuerySchema,
  type ToolUsageResponse,
  toolUsageResponseSchema,
  type UpdateSettingsRequest,
  updateSettingsRequestSchema,
  type UpdateStorageLimitRequest,
  updateStorageLimitRequestSchema,
  type UpdateUserRoleRequest,
  updateUserRoleRequestSchema,
  type UpdateUserStatusRequest,
  updateUserStatusRequestSchema,
} from '@exocortex/contracts';

import { AdminOnly } from '../auth/admin.guard';
import { CurrentSession } from '../auth/session.guard';
import { type ReaderLocaleHeaders } from '../common/reader-locale';
import { openApiResponseSchema, openApiSchema, zodPipe } from '../common/zod';

import { AdminService } from './admin.service';
import { AiUsageService } from './ai-usage.service';
import { DecisionShadowReportService } from './decision-shadow-report.service';
import { OpsNoticesService } from './ops-notices.service';
import { StorageUsageService } from './storage-usage.service';
import { ToolUsageReportService } from './tool-usage-report.service';

/**
 * Deployment-wide administration. `@AdminOnly()` on the class so no future
 * route on this controller can accidentally be forgotten (the guard reads
 * `getAllAndOverride`, so a class-level decorator covers every method).
 */
@ApiTags('admin')
@AdminOnly()
@Controller('api/admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly aiUsage: AiUsageService,
    private readonly opsNotices: OpsNoticesService,
    private readonly storageUsage: StorageUsageService,
    private readonly toolUsage: ToolUsageReportService,
    private readonly decisionShadow: DecisionShadowReportService,
  ) {}

  /**
   * The operational notices the admins were sent, newest first (issue #385,
   * ADR-111): what the push said, readable by agents too.
   */
  @Get('ops-notices')
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({ schema: openApiResponseSchema(opsNoticeListResponseSchema) })
  async listOpsNotices(
    @CurrentSession() session: VerifiedSession,
    @Query(zodPipe(opsNoticeListQuerySchema)) query: OpsNoticeListQuery,
    @Headers() headers: ReaderLocaleHeaders,
  ): Promise<OpsNoticeListResponse> {
    return this.opsNotices.list(session.userId, query, headers);
  }

  /**
   * How often each tool was called, per surface and outcome (issue #402,
   * ADR-125). `unused=true` lists the catalogue tools nobody called instead.
   */
  @Get('tool-usage')
  @ApiQuery({ name: 'days', required: false, type: Number })
  @ApiQuery({ name: 'surface', required: false, enum: ['ai', 'mcp-http', 'mcp-stdio'] })
  @ApiQuery({ name: 'unused', required: false, enum: ['true', 'false'] })
  @ApiOkResponse({ schema: openApiResponseSchema(toolUsageResponseSchema) })
  async toolUsageReport(
    @Query(zodPipe(toolUsageQuerySchema)) query: ToolUsageQuery,
  ): Promise<ToolUsageResponse> {
    return this.toolUsage.overview(query);
  }

  /**
   * What the decision engine's shadow records add up to over the last `days`
   * (issue #108, ADR-127): calls, latency, price, confidence, the search
   * judgements per rank and the memory gate's would-be savings and losses.
   */
  @Get('decisions')
  @ApiQuery({ name: 'days', required: false, type: Number })
  @ApiOkResponse({ schema: openApiResponseSchema(decisionShadowReportSchema) })
  async decisionShadowReport(
    @Query(zodPipe(decisionShadowReportQuerySchema)) query: DecisionShadowReportQuery,
  ): Promise<DecisionShadowReport> {
    return this.decisionShadow.report(query);
  }

  @Get('overview')
  @ApiOkResponse({ schema: openApiResponseSchema(adminOverviewResponseSchema) })
  async overview(): Promise<AdminOverviewResponse> {
    return this.admin.overview();
  }

  /**
   * The usage view's one endpoint (issue #10).
   *
   * Deliberately not folded into `overview`: that one is a handful of counters
   * every admin page load asks for, this one aggregates a time range and is
   * asked for only when somebody opens the page.
   */
  @Get('ai-usage')
  @ApiQuery({ name: 'from', required: false, type: String })
  @ApiQuery({ name: 'to', required: false, type: String })
  @ApiOkResponse({ schema: openApiResponseSchema(aiUsageResponseSchema) })
  async aiUsageReport(
    @Query(zodPipe(aiUsageQuerySchema)) query: AiUsageQuery,
  ): Promise<AiUsageResponse> {
    return this.aiUsage.usage(query);
  }

  /**
   * The object storage each workspace occupies (issue #272, step 1b): files
   * and previews, largest first. Its own route for the same reason as the
   * usage report: an aggregate over every file, asked only when somebody
   * opens the page.
   */
  @Get('storage')
  @ApiOkResponse({ schema: openApiResponseSchema(storageUsageResponseSchema) })
  async storage(): Promise<StorageUsageResponse> {
    return this.storageUsage.usage();
  }

  /**
   * Sets the storage limit of the deployment or of one workspace (issue #272,
   * step 1c). Its own route beside the settings form because the limit is
   * also an agent's to set (`exo_storage_limit_set`), which
   * `/api/admin/settings` deliberately is not: a storage limit decides what
   * the deployment pays for, never what an agent may do.
   */
  @Patch('storage/limit')
  @ApiBody({ schema: openApiSchema(updateStorageLimitRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(storageUsageResponseSchema) })
  async setStorageLimit(
    @CurrentSession() session: VerifiedSession,
    @Body(zodPipe(updateStorageLimitRequestSchema)) body: UpdateStorageLimitRequest,
  ): Promise<StorageUsageResponse> {
    return this.storageUsage.setLimit(body, session.userId);
  }

  @Get('settings')
  @ApiOkResponse({ schema: openApiResponseSchema(settingsResponseSchema) })
  async getSettings(): Promise<SettingsResponse> {
    return this.admin.getSettings();
  }

  @Patch('settings')
  @ApiBody({ schema: openApiSchema(updateSettingsRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(settingsResponseSchema) })
  async updateSettings(
    @CurrentSession() session: VerifiedSession,
    @Body(zodPipe(updateSettingsRequestSchema)) body: UpdateSettingsRequest,
  ): Promise<SettingsResponse> {
    return this.admin.updateSettings(body, session.userId);
  }

  @Get('users')
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'role', required: false, enum: ['user', 'admin'] })
  @ApiQuery({ name: 'status', required: false, enum: ['active', 'disabled'] })
  @ApiQuery({ name: 'activity', required: false, enum: ['recent', 'stale', 'none'] })
  @ApiQuery({ name: 'sort', required: false, type: String })
  @ApiQuery({ name: 'order', required: false, enum: ['asc', 'desc'] })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'offset', required: false, type: Number })
  @ApiOkResponse({ schema: openApiResponseSchema(adminUserListResponseSchema) })
  async listUsers(
    @Query(zodPipe(adminUserListQuerySchema)) query: AdminUserListQuery,
  ): Promise<AdminUserListResponse> {
    return this.admin.listUsers(query);
  }

  @Patch('users/:userId')
  @ApiBody({ schema: openApiSchema(updateUserRoleRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(adminUserSchema) })
  async updateUserRole(
    @CurrentSession() session: VerifiedSession,
    @Param('userId') userId: string,
    @Body(zodPipe(updateUserRoleRequestSchema)) body: UpdateUserRoleRequest,
  ): Promise<AdminUser> {
    return this.admin.updateUserRole(userId, body.role, session.userId);
  }

  /**
   * Switching an account off is its own route rather than a field on the one
   * above: the two do different things (one changes what somebody may do, the
   * other whether they may do anything), and a single PATCH that could do both
   * makes "disable this person" and "demote this person" one fat-fingered
   * keystroke apart.
   */
  @Patch('users/:userId/status')
  @ApiBody({ schema: openApiSchema(updateUserStatusRequestSchema) })
  @ApiOkResponse({ schema: openApiResponseSchema(adminUserSchema) })
  async updateUserStatus(
    @CurrentSession() session: VerifiedSession,
    @Param('userId') userId: string,
    @Body(zodPipe(updateUserStatusRequestSchema)) body: UpdateUserStatusRequest,
  ): Promise<AdminUser> {
    return this.admin.setUserDisabled({
      userId,
      disabled: body.disabled,
      actorId: session.userId,
    });
  }

  @Delete('users/:userId')
  @ApiOkResponse({ schema: openApiResponseSchema(deleteUserResponseSchema) })
  async deleteUser(
    @CurrentSession() session: VerifiedSession,
    @Param('userId') userId: string,
  ): Promise<DeleteUserResponse> {
    await this.admin.deleteUser({ userId, actorId: session.userId });
    return { deleted: true };
  }
}
