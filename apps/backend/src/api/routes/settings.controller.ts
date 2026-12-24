import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { GetUserFromRequest } from '@gitroom/nestjs-libraries/user/user.from.request';
import { Organization, User } from '@prisma/client';
import { CheckPolicies } from '@gitroom/backend/services/auth/permissions/permissions.ability';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { AddTeamMemberDto } from '@gitroom/nestjs-libraries/dtos/settings/add.team.member.dto';
import { AdminAddTeamMemberDto } from '@gitroom/nestjs-libraries/dtos/settings/admin.add.team.member.dto';
import { UpdateTeamMemberRoleDto } from '@gitroom/nestjs-libraries/dtos/settings/update.team.member.role.dto';
import { ShortlinkPreferenceDto } from '@gitroom/nestjs-libraries/dtos/settings/shortlink-preference.dto';
import { AiSettingsDto } from '@gitroom/nestjs-libraries/dtos/settings/ai.settings.dto';
import { AiSettingsService } from '@gitroom/nestjs-libraries/database/prisma/ai-settings/ai-settings.service';
import { ChatNotificationsDto } from '@gitroom/nestjs-libraries/dtos/settings/chat.notifications.dto';
import { ChatNotificationsService } from '@gitroom/nestjs-libraries/database/prisma/notifications/chat-notifications.service';
import { AutoLinkPreviewDto } from '@gitroom/nestjs-libraries/dtos/settings/auto-link-preview.dto';
import { ApiTags } from '@nestjs/swagger';
import { AuthorizationActions, Sections } from '@gitroom/backend/services/auth/permissions/permission.exception.class';

@ApiTags('Settings')
@Controller('/settings')
export class SettingsController {
  constructor(
    private _organizationService: OrganizationService,
    private _aiSettingsService: AiSettingsService,
    private _chatNotificationsService: ChatNotificationsService
  ) {}

  @Get('/team')
  @CheckPolicies(
    [AuthorizationActions.Create, Sections.TEAM_MEMBERS],
    [AuthorizationActions.Create, Sections.ADMIN]
  )
  async getTeam(@GetOrgFromRequest() org: Organization) {
    return this._organizationService.getTeam(org.id);
  }

  @Post('/team')
  @CheckPolicies(
    [AuthorizationActions.Create, Sections.TEAM_MEMBERS],
    [AuthorizationActions.Create, Sections.ADMIN]
  )
  async inviteTeamMember(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Body() body: AddTeamMemberDto
  ) {
    return this._organizationService.inviteTeamMember(org, user, body);
  }

  @Post('/team/add')
  async addTeamMember(
    @GetUserFromRequest() user: User,
    @GetOrgFromRequest() org: Organization,
    @Body() body: AdminAddTeamMemberDto
  ) {
    if (!user.isSuperAdmin) {
      throw new HttpException('Unauthorized', 400);
    }

    return this._organizationService.addTeamMemberByEmail(org, body);
  }

  @Put('/team/:id')
  @CheckPolicies(
    [AuthorizationActions.Create, Sections.TEAM_MEMBERS],
    [AuthorizationActions.Create, Sections.ADMIN]
  )
  updateTeamMemberRole(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: UpdateTeamMemberRoleDto
  ) {
    return this._organizationService.updateTeamMemberRole(
      org,
      id,
      body.role as 'USER' | 'ADMIN'
    );
  }

  @Delete('/team/:id')
  @CheckPolicies(
    [AuthorizationActions.Create, Sections.TEAM_MEMBERS],
    [AuthorizationActions.Create, Sections.ADMIN]
  )
  deleteTeamMember(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._organizationService.deleteTeamMember(org, id);
  }

  @Get('/shortlink')
  async getShortlinkPreference(@GetOrgFromRequest() org: Organization) {
    return this._organizationService.getShortlinkPreference(org.id);
  }

  @Post('/shortlink')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async updateShortlinkPreference(
    @GetOrgFromRequest() org: Organization,
    @Body() body: ShortlinkPreferenceDto
  ) {
    return this._organizationService.updateShortlinkPreference(
      org.id,
      body.shortlink
    );
  }

  @Get('/ai')
  async getAiSettings(@GetOrgFromRequest() org: Organization) {
    return this._aiSettingsService.get(org.id);
  }

  @Put('/ai')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async saveAiSettings(
    @GetOrgFromRequest() org: Organization,
    @Body() body: AiSettingsDto
  ) {
    return this._aiSettingsService.save(org.id, body);
  }

  @Delete('/ai')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async removeAiKey(@GetOrgFromRequest() org: Organization) {
    return this._aiSettingsService.removeKey(org.id);
  }

  @Get('/notifications')
  async getChatNotifications(@GetOrgFromRequest() org: Organization) {
    return this._chatNotificationsService.get(org.id);
  }

  @Put('/notifications')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async saveChatNotifications(
    @GetOrgFromRequest() org: Organization,
    @Body() body: ChatNotificationsDto
  ) {
    return this._chatNotificationsService.save(org.id, body);
  }

  @Post('/notifications/test')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async testChatNotifications(@GetOrgFromRequest() org: Organization) {
    return this._chatNotificationsService.test(org.id);
  }

  @Get('/auto-link-preview')
  async getAutoLinkPreview(@GetOrgFromRequest() org: Organization) {
    return this._organizationService.getAutoLinkPreview(org.id);
  }

  @Post('/auto-link-preview')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  async updateAutoLinkPreview(
    @GetOrgFromRequest() org: Organization,
    @Body() body: AutoLinkPreviewDto
  ) {
    return this._organizationService.updateAutoLinkPreview(
      org.id,
      body.autoLinkPreview
    );
  }
}
