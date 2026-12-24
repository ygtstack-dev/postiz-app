import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { Organization } from '@prisma/client';
import { ApiTags } from '@nestjs/swagger';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { AiTextsService } from '@gitroom/nestjs-libraries/chat/ai.texts.service';
import {
  DraftRepliesDto,
  HideCommentDto,
  ReplyToCommentDto,
} from '@gitroom/nestjs-libraries/dtos/comments/channel.comments.dto';
import { CheckPolicies } from '@gitroom/backend/services/auth/permissions/permissions.ability';
import {
  AuthorizationActions,
  Sections,
} from '@gitroom/backend/services/auth/permissions/permission.exception.class';

@ApiTags('Comments')
@Controller('/comments')
export class CommentsController {
  constructor(
    private _integrationService: IntegrationService,
    private _aiTextsService: AiTextsService
  ) {}

  @Get('/')
  getComments(@GetOrgFromRequest() org: Organization) {
    return this._integrationService.comments(org.id);
  }

  // only writes the texts, a person sends them with the route below
  @Post('/drafts')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  draftReplies(
    @GetOrgFromRequest() org: Organization,
    @Body() body: DraftRepliesDto
  ) {
    return this._aiTextsService.draftReplies(org.id, body);
  }

  @Get('/subjects')
  getSubjects(@GetOrgFromRequest() org: Organization) {
    return this._aiTextsService.lastSubjects(org.id);
  }

  @Post('/subjects')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  collectSubjects(@GetOrgFromRequest() org: Organization) {
    return this._aiTextsService.collectSubjects(org.id);
  }

  @Post('/:integration/reply')
  replyToComment(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Body() body: ReplyToCommentDto
  ) {
    return this._integrationService.replyToComment(
      org.id,
      integration,
      body.commentId,
      body.message,
      body.seen
    );
  }

  @Post('/:integration/hide')
  hideComment(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Body() body: HideCommentDto
  ) {
    return this._integrationService.hideComment(
      org.id,
      integration,
      body.commentId,
      body.hidden
    );
  }
}
