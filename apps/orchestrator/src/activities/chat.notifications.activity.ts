import { Injectable } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import { ChatReportsService } from '@gitroom/nestjs-libraries/database/prisma/notifications/chat-reports.service';

@Injectable()
@Activity()
export class ChatNotificationsActivity {
  constructor(private _chatReportsService: ChatReportsService) {}

  @ActivityMethod()
  async sendChatNotifications() {
    return this._chatReportsService.run();
  }
}
