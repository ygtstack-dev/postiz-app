import { Module } from '@nestjs/common';
import { CommandModule as ExternalCommandModule } from 'nestjs-command';
import { DatabaseModule } from '@gitroom/nestjs-libraries/database/prisma/database.module';
import { RefreshTokens } from './tasks/refresh.tokens';
import { ConfigurationTask } from './tasks/configuration';
import { CaptionsUpload } from './tasks/captions.upload';
import { getTemporalModule } from '@gitroom/nestjs-libraries/temporal/temporal.module';

@Module({
  imports: [ExternalCommandModule, DatabaseModule, getTemporalModule(false)],
  controllers: [],
  providers: [RefreshTokens, ConfigurationTask, CaptionsUpload],
  get exports() {
    return [...this.imports, ...this.providers];
  },
})
export class CommandModule {}
