import { Command, Option } from 'nestjs-command';
import { Injectable } from '@nestjs/common';
import { readFileSync } from 'fs';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';

@Injectable()
export class CaptionsUpload {
  constructor(private _integrationService: IntegrationService) {}

  @Command({
    command: 'captions:upload',
    describe:
      'Adds an SRT file as the captions of a published video, with the stored token of a channel',
  })
  async upload(
    @Option({
      name: 'channel',
      describe: 'Postiz channel (integration) id',
      type: 'string',
      demandOption: true,
    })
    channel: string,
    @Option({
      name: 'video',
      describe:
        'Video id on the platform (YouTube video id, Facebook video id)',
      type: 'string',
      demandOption: true,
    })
    video: string,
    @Option({
      name: 'file',
      describe: 'Path of the UTF-8 SRT file',
      type: 'string',
      demandOption: true,
    })
    file: string,
    @Option({
      name: 'language',
      describe: 'Caption language: "tr" on YouTube, "tr_TR" on Facebook',
      type: 'string',
      demandOption: true,
    })
    language: string,
    @Option({
      name: 'name',
      describe: 'Track name shown next to the language (YouTube only)',
      type: 'string',
      default: '',
    })
    name: string
  ) {
    try {
      const result = await this._integrationService.uploadCaptions(
        channel,
        video,
        { srt: readFileSync(file, 'utf8'), language, name }
      );
      console.log(
        result === 'exists'
          ? `Video ${video} already has ${language} captions, nothing uploaded`
          : `Captions uploaded to video ${video}`
      );
      return true;
    } catch (err) {
      console.error(
        `Captions were not uploaded to video ${video}: ${
          (err as any)?.message || err
        }`,
        (err as any)?.details?.[0]?.json || ''
      );
      process.exitCode = 1;
      return false;
    }
  }
}
