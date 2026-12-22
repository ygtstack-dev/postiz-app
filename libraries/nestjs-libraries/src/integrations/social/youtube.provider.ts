import {
  AnalyticsData,
  AuthTokenDetails,
  ChannelVideo,
  PendingCheckResponse,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { Integration } from '@prisma/client';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library/build/src/auth/oauth2client';
import { YoutubeSettingsDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/youtube.settings.dto';
import {
  BadBody,
  MAX_CHANNEL_VIDEOS,
  NotEnoughScopes,
  PublishedWithError,
  RefreshToken,
  SocialAbstract,
  ValidityMedia,
  rangeReadFailure,
  stripQuery,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import * as process from 'node:process';
import dayjs from 'dayjs';
import duration from 'dayjs/plugin/duration';
import { createReadStream, statSync } from 'fs';
import { getSsrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import { setHeartbeatDetails } from '@gitroom/nestjs-libraries/temporal/temporal.heartbeat';
import { Rules } from '@gitroom/nestjs-libraries/chat/rules.description.decorator';
import { DashboardFunction } from '@gitroom/nestjs-libraries/integrations/dashboard.function.decorator';
import { Tool } from '@gitroom/nestjs-libraries/integrations/tool.decorator';

dayjs.extend(duration);

const clientAndYoutube = () => {
  const client = new google.auth.OAuth2({
    clientId: process.env.YOUTUBE_CLIENT_ID,
    clientSecret: process.env.YOUTUBE_CLIENT_SECRET,
    redirectUri: `${process.env.FRONTEND_URL}/integrations/social/youtube`,
  });

  const youtube = (newClient: OAuth2Client) =>
    google.youtube({
      version: 'v3',
      auth: newClient,
    });

  const youtubeAnalytics = (newClient: OAuth2Client) =>
    google.youtubeAnalytics({
      version: 'v2',
      auth: newClient,
    });

  const oauth2 = (newClient: OAuth2Client) =>
    google.oauth2({
      version: 'v2',
      auth: newClient,
    });

  return { client, youtube, oauth2, youtubeAnalytics };
};

@Rules(
  [
    'YouTube must have on video attachment, it cannot be empty.',
    'If the video was made or altered with AI, ask the user if they want to mark it as AI, and set made_with_ai to true only when they say yes. YouTube asks for it only when the content looks realistic, not for animation or clearly unrealistic content.',
  ].join(' ')
)
export class YoutubeProvider extends SocialAbstract implements SocialProvider {
  override maxConcurrentJob = 200; // YouTube has strict upload quotas
  identifier = 'youtube';
  name = 'YouTube';
  isBetweenSteps = true;
  // The Analytics API has no lookback limit, so the previous period loads too
  analyticsPreviousPeriod = true;
  dto = YoutubeSettingsDto;
  scopes = [
    'https://www.googleapis.com/auth/userinfo.profile',
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/youtube',
    'https://www.googleapis.com/auth/youtube.force-ssl',
    'https://www.googleapis.com/auth/youtube.readonly',
    'https://www.googleapis.com/auth/youtube.upload',
    'https://www.googleapis.com/auth/youtubepartner',
    'https://www.googleapis.com/auth/yt-analytics.readonly',
  ];

  editor = 'normal' as const;
  captionsLanguage = 'tr';
  maxLength() {
    return 5000;
  }

  override async checkValidity(
    items: Array<ValidityMedia[]>
  ): Promise<string | true> {
    const [firstItems] = items ?? [];
    if (items?.[0]?.length !== 1) {
      return 'You need one media';
    }
    if ((firstItems?.[0]?.path?.indexOf?.('mp4') ?? -1) === -1) {
      return 'Item must be a video';
    }
    return true;
  }

  override handleErrors(body: string):
    | {
        type: 'refresh-token' | 'bad-body';
        value: string;
      }
    | undefined {
    if (body.includes('invalidTags')) {
      return {
        type: 'bad-body',
        value: 'The maximum allowed is 500 characters in total.',
      };
    }

    if (body.includes('invalidTitle')) {
      return {
        type: 'bad-body',
        value:
          'We have uploaded your video but we could not set the title. Title is too long.',
      };
    }

    if (body.includes('invalidDescription')) {
      return {
        type: 'bad-body',
        value:
          'Your video description is invalid, it may contain disallowed characters such as < or >.',
      };
    }

    if (body.includes('invalidCategoryId')) {
      return {
        type: 'bad-body',
        value: 'The selected video category is invalid.',
      };
    }

    if (body.includes('invalidPublishAt')) {
      return {
        type: 'bad-body',
        value: 'The scheduled publishing time is invalid.',
      };
    }

    if (body.includes('invalidRecordingDetails')) {
      return {
        type: 'bad-body',
        value: 'The recording details for the video are invalid.',
      };
    }

    if (body.includes('invalidVideoGameRating')) {
      return {
        type: 'bad-body',
        value: 'The video game rating is invalid.',
      };
    }

    if (body.includes('invalidFilename')) {
      return {
        type: 'bad-body',
        value: 'The video file name is invalid.',
      };
    }

    if (body.includes('defaultLanguageNotSet')) {
      return {
        type: 'bad-body',
        value:
          'We could not set the localized video details because no default language is set.',
      };
    }

    if (body.includes('invalidVideoMetadata')) {
      return {
        type: 'bad-body',
        value:
          'Some of the video details are invalid, please review the title, description and tags.',
      };
    }

    if (body.includes('mediaBodyRequired')) {
      return {
        type: 'bad-body',
        value:
          'The video file is missing or could not be read, please re-upload the video.',
      };
    }

    if (body.includes('imageFormatUnsupported')) {
      return {
        type: 'bad-body',
        value:
          'We have uploaded your video but the thumbnail format is not supported, please use JPEG or PNG.',
      };
    }

    if (body.includes('imageTooTall')) {
      return {
        type: 'bad-body',
        value:
          'We have uploaded your video but the thumbnail image is too tall.',
      };
    }

    if (body.includes('imageTooWide')) {
      return {
        type: 'bad-body',
        value:
          'We have uploaded your video but the thumbnail image is too wide.',
      };
    }

    if (body.includes('defaultVideoInsertPerDayPerProject')) {
      return {
        type: 'bad-body',
        value:
          "YouTube's daily upload quota is exhausted for today, please reschedule this post for a later time.",
      };
    }

    if (body.includes('rateLimitExceeded')) {
      return {
        type: 'bad-body',
        value:
          'You are sending requests too quickly, please wait a little while and try again.',
      };
    }

    if (body.includes('failedPrecondition')) {
      return {
        type: 'bad-body',
        value:
          'We have uploaded your video but we could not set the thumbnail. Thumbnail size is too large.',
      };
    }

    if (body.includes('uploadLimitExceeded')) {
      return {
        type: 'bad-body',
        value:
          'You have reached your daily upload limit, please try again tomorrow.',
      };
    }

    if (body.includes('youtubeSignupRequired')) {
      return {
        type: 'bad-body',
        value:
          'You have to link your youtube account to your google account first.',
      };
    }

    if (body.includes('youtube.thumbnail')) {
      return {
        type: 'bad-body',
        value:
          'Your video was uploaded to YouTube successfully, but we could not set the thumbnail: custom thumbnails require a phone-verified YouTube channel. Verify your channel at youtube.com/verify, and set this video\'s thumbnail manually in YouTube Studio.',
      };
    }

    if (body.includes('Unauthorized')) {
      return {
        type: 'refresh-token',
        value:
          'Token expired or invalid, please reconnect your YouTube account.',
      };
    }

    if (body.includes('UNAUTHENTICATED') || body.includes('invalid_grant')) {
      return {
        type: 'refresh-token',
        value: 'Please re-authenticate your YouTube account',
      };
    }

    return undefined;
  }

  refreshErrorMessage(err: any): string | undefined {
    const data = err?.response?.data || {};
    const text = `${data.error_subtype || ''} ${data.error_description || ''} ${
      err?.message || ''
    }`;

    if (text.includes('invalid_rapt')) {
      return `because your organization's Google Workspace session policy invalidated its access. Ask your Google Workspace admin to mark Postiz as a trusted app and turn on "Exempt trusted apps" (https://support.google.com/a/answer/9368756) to prevent this from happening again`;
    }

    return undefined;
  }

  async refreshToken(refresh_token: string): Promise<AuthTokenDetails> {
    const { client, oauth2 } = clientAndYoutube();
    client.setCredentials({ refresh_token });
    const { credentials } = await client.refreshAccessToken();
    const user = oauth2(client);
    const expiryDate = new Date(credentials.expiry_date!);
    const unixTimestamp =
      Math.floor(expiryDate.getTime() / 1000) -
      Math.floor(new Date().getTime() / 1000);

    const { data } = await user.userinfo.get();

    return {
      accessToken: credentials.access_token!,
      expiresIn: unixTimestamp!,
      refreshToken: credentials.refresh_token ?? refresh_token,
      id: data.id!,
      name: data.name!,
      picture: data?.picture || '',
      username: '',
    };
  }

  // The stored access token lives an hour, the refresh token is what expires
  async checkChannel(accessToken: string, integration: Integration) {
    const { client } = clientAndYoutube();
    client.setCredentials({ refresh_token: integration.refreshToken });
    try {
      await client.refreshAccessToken();
    } catch (err) {
      if ((err as any)?.response?.data?.error === 'invalid_grant') {
        throw new RefreshToken(this.identifier, '{}', '{}', 'invalid_grant');
      }
      throw err;
    }
  }

  async generateAuthUrl() {
    const state = makeSecureId(7);
    const { client } = clientAndYoutube();
    return {
      url: client.generateAuthUrl({
        access_type: 'offline',
        prompt: 'consent',
        state,
        redirect_uri: `${process.env.FRONTEND_URL}/integrations/social/youtube`,
        scope: this.scopes.slice(0),
      }),
      codeVerifier: makeSecureId(11),
      state,
    };
  }

  async authenticate(params: {
    code: string;
    codeVerifier: string;
    refresh?: string;
  }) {
    const { client, oauth2 } = clientAndYoutube();
    const { tokens } = await client.getToken(params.code);
    client.setCredentials(tokens);
    const { scopes } = await client.getTokenInfo(tokens.access_token!);
    this.checkScopes(this.scopes, scopes);

    const user = oauth2(client);
    const { data } = await user.userinfo.get();

    const expiryDate = new Date(tokens.expiry_date!);
    const unixTimestamp =
      Math.floor(expiryDate.getTime() / 1000) -
      Math.floor(new Date().getTime() / 1000);

    return {
      accessToken: tokens.access_token!,
      expiresIn: unixTimestamp,
      refreshToken: tokens.refresh_token!,
      id: data.id!,
      name: data.name!,
      picture: data?.picture || '',
      username: '',
    };
  }

  @DashboardFunction()
  async pages(accessToken: string) {
    const { client, youtube } = clientAndYoutube();
    client.setCredentials({ access_token: accessToken });
    const youtubeClient = youtube(client);

    try {
      // Get all channels the user has access to
      const response = await youtubeClient.channels.list({
        part: ['snippet', 'contentDetails', 'statistics'],
        mine: true,
      });

      const channels = response.data.items || [];
      if (!channels.length) {
        throw new NotEnoughScopes(
          'This Google account has no YouTube channel, please create one or connect the Google account that owns your channel'
        );
      }

      return channels.map((channel) => ({
        id: channel.id!,
        name: channel.snippet?.title || 'Unnamed Channel',
        picture: {
          data: {
            url: channel.snippet?.thumbnails?.default?.url || '',
          },
        },
        username: channel.snippet?.customUrl || '',
        subscriberCount: channel.statistics?.subscriberCount || '0',
      }));
    } catch (error) {
      console.error('Failed to fetch YouTube channels:', error);
      const body = JSON.stringify((error as any)?.response?.data || {});
      if (body.includes('youtubeSignupRequired')) {
        throw new NotEnoughScopes(
          'This Google account has no YouTube channel, please create one or connect the Google account that owns your channel'
        );
      }
      if (body.includes('authenticatedUserAccountSuspended')) {
        throw new NotEnoughScopes(
          'YouTube reports the account of this channel as suspended, please check its status in YouTube Studio and try again once it is resolved'
        );
      }
      throw error;
    }
  }

  async fetchPageInformation(accessToken: string, data: { id: string }) {
    const { client, youtube } = clientAndYoutube();
    client.setCredentials({ access_token: accessToken });
    const youtubeClient = youtube(client);

    try {
      const response = await youtubeClient.channels.list({
        part: ['snippet', 'contentDetails', 'statistics'],
        id: [data.id],
      });

      const channel = response.data.items?.[0];

      if (!channel) {
        throw new Error('Channel not found');
      }

      return {
        id: channel.id!,
        name: channel.snippet?.title || 'Unnamed Channel',
        access_token: accessToken,
        picture: channel.snippet?.thumbnails?.default?.url || '',
        username: channel.snippet?.customUrl || '',
      };
    } catch (error) {
      console.error('Failed to fetch YouTube channel information:', error);
      throw error;
    }
  }

  async reConnect(
    id: string,
    requiredId: string,
    accessToken: string
  ): Promise<Omit<AuthTokenDetails, 'refreshToken' | 'expiresIn'>> {
    const { client, youtube } = clientAndYoutube();
    client.setCredentials({ access_token: accessToken });

    // don't go through pages() here, it reports an empty list as an account
    // without a channel
    const { data } = await youtube(client).channels.list({
      part: ['id'],
      mine: true,
    });

    if (!(data.items || []).some((p) => p.id === requiredId)) {
      throw new Error('Channel not found');
    }

    const information = await this.fetchPageInformation(accessToken, {
      id: requiredId,
    });

    return {
      id: information.id,
      name: information.name,
      accessToken: information.access_token,
      picture: information.picture,
      username: information.username,
    };
  }

  // ---------------------------------------------------------------------------
  // RESUMABLE UPLOAD (no more videos.insert): YouTube only creates the video
  // resource when the final byte of the session is received, so a failed or
  // retried upload can never leave a video behind - and the session URI can
  // always be asked whether the video was created (the "unknown outcome" cure).
  // ---------------------------------------------------------------------------
  // YouTube requires chunk sizes to be a multiple of 256KB (except the last).
  private static readonly YOUTUBE_CHUNK_SIZE = 8 * 1024 * 1024;
  // Keep each upload batch well below the 10-minute activity timeout, the
  // workflow calls finalizePost again for the remaining bytes.
  private static readonly YOUTUBE_UPLOAD_BATCH_MS = 4 * 60 * 1000;
  // YouTube only applies a custom thumbnail to a Short once the video finished
  // processing. Past this wait the thumbnail is set anyway, like before, so a
  // slow (long) video never holds its post back for more.
  private static readonly YOUTUBE_PROCESSING_WAIT_MS = 10 * 60 * 1000;

  // Resolves the total byte size of the media without loading it into memory:
  // a HEAD request for remote URLs, statSync for local files.
  private async youtubeMediaSize(path: string): Promise<number> {
    if (path.indexOf('http') === 0) {
      // the media path is user-influenced, keep the SSRF-safe dispatcher that
      // this.fetch applies to every other outbound request. identity encoding
      // so content-length matches the bytes a later GET actually streams
      // (fetch transparently decompresses encoded bodies).
      setHeartbeatDetails(`youtube: media size ${stripQuery(path)}`);
      const head = await fetch(path, {
        method: 'HEAD',
        headers: { 'accept-encoding': 'identity' },
        dispatcher: getSsrfSafeDispatcher(),
      } as any);
      const length = head.headers.get('content-length');
      if (!length) {
        throw new BadBody(
          this.identifier,
          '{}',
          '{}',
          'Could not determine the video size for the YouTube upload'
        );
      }
      return Number(length);
    }

    return statSync(this.localMediaPath(path, this.identifier)).size;
  }

  // Returns a streaming body for the [start, end] byte range of the media so we
  // never hold the whole file in memory: a ranged GET for remote URLs, a ranged
  // read stream for local files.
  private async youtubeChunkStream(path: string, start: number, end: number) {
    if (path.indexOf('http') === 0) {
      // identity encoding so the store keeps content-length and can answer
      // with the requested range: a transformed (compressed) response loses
      // its length, and a length-less object is answered with the full body.
      setHeartbeatDetails(
        `youtube: read media ${start}-${end} ${stripQuery(path)}`
      );
      const response = await fetch(path, {
        headers: {
          Range: `bytes=${start}-${end}`,
          'accept-encoding': 'identity',
        },
        dispatcher: getSsrfSafeDispatcher(),
      } as any);

      // A store that ignores Range (200 with the full file) or answers with an
      // error page would corrupt the upload at this offset.
      if (response.status !== 206) {
        await response.body?.cancel().catch(() => {});
        throw new BadBody(
          this.identifier,
          rangeReadFailure(response),
          '{}',
          'The media storage did not return the requested byte range, please try again'
        );
      }

      return response.body;
    }

    return createReadStream(this.localMediaPath(path, this.identifier), {
      start,
      end,
    });
  }

  // Asks the upload session for the truth: the created video when the upload
  // completed, or the exact byte offset to resume from. We use the global fetch
  // because the probe answers with 308 (Resume Incomplete), which this.fetch
  // would treat as an error.
  private async probeUploadSession(
    accessToken: string,
    uploadUri: string,
    videoSize: number
  ): Promise<{ videoId: string } | { uploadedBytes: number }> {
    setHeartbeatDetails('youtube: probe resumable session');
    const probe = await fetch(uploadUri, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Range': `bytes */${videoSize}`,
      },
    });

    if (probe.status === 200 || probe.status === 201) {
      const { id } = await probe.json();
      return { videoId: String(id) };
    }

    if (probe.status === 308) {
      const range = probe.headers.get('range');
      return {
        uploadedBytes: range ? Number(range.split('-')[1]) + 1 : 0,
      };
    }

    const text = await probe.text().catch(() => '{}');

    // Transient Google-side errors: the session stays resumable, so throw a
    // plain error - the caller treats it as "probe again later" instead of
    // permanently failing a resumable upload.
    if (probe.status === 429 || probe.status >= 500) {
      throw new Error(
        `YouTube upload status check failed with ${probe.status}`
      );
    }

    const handleError = this.handleErrors(text);

    // this.fetch has the same 401 fallback: Google 401 bodies don't always
    // match the handleErrors strings
    if (probe.status === 401 || handleError?.type === 'refresh-token') {
      throw new RefreshToken(this.identifier, text, '{}');
    }

    throw new BadBody(
      this.identifier,
      text,
      '{}',
      probe.status === 404 || probe.status === 410
        ? 'The upload session expired before the video was uploaded, please post again'
        : handleError?.value || 'Failed to check the video upload status'
    );
  }

  // The uploaded video exists, only its thumbnail is left: YouTube ignores a
  // custom thumbnail set on a Short before processing finished, so stay
  // pending until processingDetails says it is done (or the wait runs out).
  private async youtubeProcessingStatus(
    accessToken: string,
    pendingData: {
      videoId?: string;
      processingSince?: number;
    },
    integration: Integration
  ): Promise<PendingCheckResponse> {
    const next = {
      ...pendingData,
      processingSince: pendingData.processingSince || Date.now(),
    };

    if (
      Date.now() - next.processingSince >=
      YoutubeProvider.YOUTUBE_PROCESSING_WAIT_MS
    ) {
      return { status: 'ready', pendingData: next };
    }

    try {
      const { items } = await (
        await this.withNewToken(accessToken, integration, (token) =>
          this.fetch(
            `https://www.googleapis.com/youtube/v3/videos?part=processingDetails&id=${next.videoId}`,
            {
              headers: { Authorization: `Bearer ${token}` },
            }
          )
        )
      ).json();

      // not listed yet right after the upload, check again later
      if (!items?.length) {
        return { status: 'pending', pendingData: next };
      }

      // succeeded, failed or terminated: waiting more changes nothing
      if (items[0].processingDetails?.processingStatus !== 'processing') {
        return { status: 'ready', pendingData: next };
      }
    } catch (err) {
      // the video is already live, never fail the post over this read: check
      // again later, the wait above bounds it
    }

    return { status: 'pending', pendingData: next };
  }

  @Tool({ description: 'List of playlists', dataSchema: [] })
  async playlists(accessToken: string) {
    const playlists: { id: string; name: string }[] = [];
    let pageToken = '';

    do {
      const { items, nextPageToken } = await (
        await this.fetch(
          `https://www.googleapis.com/youtube/v3/playlists?part=snippet&mine=true&maxResults=50${
            pageToken ? `&pageToken=${pageToken}` : ''
          }`,
          {
            headers: { Authorization: `Bearer ${accessToken}` },
          }
        )
      ).json();

      playlists.push(
        ...(items || []).map((item: any) => ({
          id: item.id,
          name: item.snippet?.title || item.id,
        }))
      );
      pageToken = nextPageToken || '';
    } while (pageToken && playlists.length < 500);

    return playlists;
  }

  // its failure says nothing about the token of the channel
  private async thumbnailStream(url: string) {
    try {
      const { data } = await this.getSsrfSafeAxios()({
        url,
        method: 'GET',
        responseType: 'stream',
      });
      return data;
    } catch (err) {
      throw new BadBody(
        this.identifier,
        '{}',
        '{}',
        'Your video was uploaded to YouTube successfully, but we could not read the thumbnail. Set it manually in YouTube Studio.'
      );
    }
  }

  // For what is added to a video that is live: the token can run out during a
  // long upload, and an error that asks for a new one would lose the video
  private async withNewToken<T>(
    accessToken: string,
    integration: Integration,
    call: (accessToken: string) => Promise<T>
  ): Promise<T> {
    try {
      return await call(accessToken);
    } catch (err) {
      if (!(err instanceof RefreshToken)) {
        throw err;
      }
      const refresh = await this.refreshToken(integration.refreshToken!).catch(
        () => undefined
      );
      if (!refresh) {
        throw err;
      }
      return call(refresh.accessToken);
    }
  }

  // The video is live at this point, so a playlist that is gone or refused
  // never fails the post. Looking the video up first keeps a retried
  // finalizePost from adding it twice. Returns what YouTube refused.
  private async youtubeAddToPlaylist(
    accessToken: string,
    videoId: string,
    pendingData: { playlistId?: string; playlistPosition?: number },
    integration: Integration
  ): Promise<string | undefined> {
    if (!pendingData.playlistId) {
      return;
    }

    try {
      await this.withNewToken(accessToken, integration, async (token) => {
        const { items } = await (
          await this.fetch(
            `https://www.googleapis.com/youtube/v3/playlistItems?part=id&playlistId=${encodeURIComponent(
              pendingData.playlistId
            )}&videoId=${videoId}`,
            {
              headers: { Authorization: `Bearer ${token}` },
            }
          )
        ).json();

        if (items?.length) {
          return;
        }

        const insert = (position?: number) =>
          this.fetch(
            'https://www.googleapis.com/youtube/v3/playlistItems?part=snippet',
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json; charset=UTF-8',
              },
              body: JSON.stringify({
                snippet: {
                  playlistId: pendingData.playlistId,
                  ...(typeof position === 'number' ? { position } : {}),
                  resourceId: { kind: 'youtube#video', videoId },
                },
              }),
            }
          );

        try {
          await insert(pendingData.playlistPosition);
        } catch (err) {
          // the playlist is sorted by date or views and takes no position
          if (
            !String((err as any)?.details?.[0]?.json).includes(
              'manualSortRequired'
            )
          ) {
            throw err;
          }
          await insert();
        }
      });
    } catch (err) {
      console.warn('YouTube did not add the video to the playlist', {
        videoId,
        playlistId: pendingData.playlistId,
        youtube: (err as any)?.details?.[0]?.json,
        message: (err as any)?.message,
      });
      return 'the playlist';
    }
  }

  async uploadCaptions(
    accessToken: string,
    videoId: string,
    captions: { srt: string; language: string; name?: string },
    integration: Integration
  ): Promise<'uploaded' | 'exists'> {
    const { items } = await (
      await this.fetch(
        `https://www.googleapis.com/youtube/v3/captions?part=snippet&videoId=${encodeURIComponent(
          videoId
        )}`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
        }
      )
    ).json();

    // an automatic (ASR) track does not count, a manual one is never doubled
    if (
      (items || []).some(
        (item: any) =>
          String(item.snippet?.language).toLowerCase() ===
            captions.language.toLowerCase() &&
          String(item.snippet?.trackKind).toLowerCase() !== 'asr'
      )
    ) {
      return 'exists';
    }

    const boundary = `postiz-${makeSecureId(24)}`;
    await this.fetch(
      'https://www.googleapis.com/upload/youtube/v3/captions?uploadType=multipart&part=snippet',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: [
          `--${boundary}`,
          'Content-Type: application/json; charset=UTF-8',
          '',
          JSON.stringify({
            snippet: {
              videoId,
              language: captions.language,
              name: captions.name || '',
              isDraft: false,
            },
          }),
          `--${boundary}`,
          'Content-Type: application/octet-stream',
          '',
          captions.srt,
          `--${boundary}--`,
        ].join('\r\n'),
      }
    );

    return 'uploaded';
  }

  // The video is live at this point, so captions that are refused never fail
  // the post. A retried finalizePost finds its own track and adds no second one.
  // Returns what YouTube refused.
  private async youtubeAddCaptions(
    accessToken: string,
    videoId: string,
    pendingData: {
      captions?: string;
      captionsLanguage?: string;
      captionsName?: string;
    },
    integration: Integration
  ): Promise<string | undefined> {
    if (!pendingData.captions || !pendingData.captionsLanguage) {
      return;
    }

    try {
      await this.withNewToken(accessToken, integration, (token) =>
        this.uploadCaptions(
          token,
          videoId,
          {
            srt: pendingData.captions!,
            language: pendingData.captionsLanguage!,
            name: pendingData.captionsName,
          },
          integration
        )
      );
    } catch (err) {
      console.warn('YouTube did not add the captions to the video', {
        videoId,
        language: pendingData.captionsLanguage,
        youtube: (err as any)?.details?.[0]?.json,
        message: (err as any)?.message,
      });
      return 'the captions';
    }
  }

  async postPending(
    id: string,
    accessToken: string,
    postDetails: PostDetails[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [firstPost, ...comments] = postDetails;

    const { settings }: { settings: YoutubeSettingsDto } = firstPost;
    const path = firstPost?.media?.[0]?.path!;
    const videoSize = await this.youtubeMediaSize(this.storedMediaPath(path));

    // Start a resumable upload session: nothing exists on the channel until
    // the final byte is received, so nothing here is irreversible yet - the
    // bytes themselves are streamed by finalizePost, outside this activity.
    const notifySubscribers =
      settings?.notifySubscribers === undefined ||
      settings?.notifySubscribers === null
        ? true
        : this.assetBoolean(settings.notifySubscribers);

    const session = await this.fetch(
      `https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=id,snippet,status,paidProductPlacementDetails&notifySubscribers=${notifySubscribers}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': 'video/mp4',
          'X-Upload-Content-Length': String(videoSize),
        },
        body: JSON.stringify({
          snippet: {
            title: settings.title,
            description: firstPost?.message,
            ...(settings?.tags?.length
              ? { tags: settings.tags.map((p) => p.label) }
              : {}),
            ...(settings?.categoryId
              ? { categoryId: settings.categoryId }
              : {}),
            ...(settings?.defaultLanguage
              ? { defaultLanguage: settings.defaultLanguage }
              : {}),
            ...(settings?.defaultAudioLanguage
              ? { defaultAudioLanguage: settings.defaultAudioLanguage }
              : {}),
          },
          status: {
            privacyStatus: settings.type,
            selfDeclaredMadeForKids: settings.selfDeclaredMadeForKids === 'yes',
            ...(this.assetBoolean(settings.made_with_ai)
              ? { containsSyntheticMedia: true }
              : {}),
            ...(settings?.embeddable === undefined ||
            settings?.embeddable === null
              ? {}
              : { embeddable: this.assetBoolean(settings.embeddable) }),
          },
          paidProductPlacementDetails: {
            hasPaidProductPlacement: this.assetBoolean(
              settings?.hasPaidProductPlacement
            ),
          },
        }),
      }
    );

    const uploadUri = session.headers.get('location');
    if (!uploadUri) {
      throw new BadBody(
        this.identifier,
        '{}',
        '{}',
        'Could not start the video upload, please try again'
      );
    }

    return [
      {
        id: firstPost.id,
        releaseURL: '',
        postId: '',
        status: 'pending',
        pendingData: {
          uploadUri,
          videoSize,
          path,
          uploadedBytes: 0,
          // the YouTube setting wins, so posts that set both keep publishing
          // with the one they always had
          thumbnail:
            settings?.thumbnail?.path || firstPost?.media?.[0]?.thumbnail || '',
          postDbId: firstPost.id,
          ...(settings?.playlistId
            ? {
                playlistId: settings.playlistId,
                ...(typeof settings.playlistPosition === 'number'
                  ? { playlistPosition: settings.playlistPosition }
                  : {}),
              }
            : {}),
          ...(settings?.captions
            ? {
                captions: settings.captions,
                captionsLanguage: settings.captions_language,
                ...(settings.captions_name
                  ? { captionsName: settings.captions_name }
                  : {}),
              }
            : {}),
        },
      },
    ];
  }

  override async checkPostStatus(
    accessToken: string,
    pendingData: {
      uploadUri: string;
      videoSize: number;
      path: string;
      uploadedBytes: number;
      thumbnail: string;
      videoId?: string;
      postDbId?: string;
      processingSince?: number;
      playlistId?: string;
      playlistPosition?: number;
      captions?: string;
      captionsLanguage?: string;
      captionsName?: string;
    },
    integration: Integration
  ): Promise<PendingCheckResponse> {
    // the upload is done, only the thumbnail is waiting for processing
    if (pendingData.videoId) {
      return this.youtubeProcessingStatus(
        accessToken,
        pendingData,
        integration
      );
    }

    let probe: { videoId: string } | { uploadedBytes: number };
    try {
      probe = await this.probeUploadSession(
        accessToken,
        pendingData.uploadUri,
        pendingData.videoSize
      );
    } catch (err) {
      if (err instanceof RefreshToken || err instanceof BadBody) {
        throw err;
      }

      // transient network error, the workflow will check again
      return { status: 'pending', pendingData };
    }

    // the upload completed: the video exists, only the thumbnail may be left
    if ('videoId' in probe) {
      if (pendingData.thumbnail) {
        return this.youtubeProcessingStatus(
          accessToken,
          {
            ...pendingData,
            videoId: probe.videoId,
          },
          integration
        );
      }

      // the playlist and the captions are left to finalizePost
      if (pendingData.playlistId || pendingData.captions) {
        return {
          status: 'ready',
          pendingData: { ...pendingData, videoId: probe.videoId },
        };
      }

      return {
        status: 'completed',
        postId: probe.videoId,
        releaseURL: `https://www.youtube.com/watch?v=${probe.videoId}`,
      };
    }

    // bytes are still missing, finalizePost resumes from the exact offset
    return {
      status: 'ready',
      pendingData: { ...pendingData, uploadedBytes: probe.uploadedBytes },
    };
  }

  override async finalizePost(
    accessToken: string,
    pendingData: {
      uploadUri: string;
      videoSize: number;
      path: string;
      uploadedBytes: number;
      thumbnail: string;
      videoId?: string;
      postDbId?: string;
      processingSince?: number;
      playlistId?: string;
      playlistPosition?: number;
      captions?: string;
      captionsLanguage?: string;
      captionsName?: string;
    },
    integration: Integration
  ): Promise<PendingCheckResponse> {
    let videoId = pendingData.videoId;

    if (!videoId) {
      // ask the session for the truth before sending anything - a previous
      // run may have died mid-chunk, or even completed without us knowing
      const probe = await this.probeUploadSession(
        accessToken,
        pendingData.uploadUri,
        pendingData.videoSize
      );

      if ('uploadedBytes' in probe) {
        const started = Date.now();
        let uploaded = probe.uploadedBytes;

        while (uploaded < pendingData.videoSize) {
          // batch budget exhausted: hand back to the workflow, the next
          // finalizePost resumes from the offset the session reports
          if (Date.now() - started > YoutubeProvider.YOUTUBE_UPLOAD_BATCH_MS) {
            return {
              status: 'pending',
              pendingData: { ...pendingData, uploadedBytes: uploaded },
            };
          }

          const end =
            Math.min(
              uploaded + YoutubeProvider.YOUTUBE_CHUNK_SIZE,
              pendingData.videoSize
            ) - 1;
          const body = await this.youtubeChunkStream(
            this.storedMediaPath(pendingData.path),
            uploaded,
            end
          );

          setHeartbeatDetails('youtube: upload chunk to google');
          const upload = await fetch(pendingData.uploadUri, {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'video/mp4',
              'Content-Length': String(end - uploaded + 1),
              'Content-Range': `bytes ${uploaded}-${end}/${pendingData.videoSize}`,
            },
            body,
            // Required by undici when streaming a request body.
            duplex: 'half',
          } as any);

          // more bytes expected, resume from the offset the session reports
          if (upload.status === 308) {
            const range = upload.headers.get('range');
            if (!range) {
              // no committed range reported: don't guess the offset, let the
              // next probe find the truth
              return {
                status: 'pending',
                pendingData: { ...pendingData, uploadedBytes: uploaded },
              };
            }
            uploaded = Number(range.split('-')[1]) + 1;
            continue;
          }

          // final chunk received: the video now exists on the channel
          if (upload.status === 200 || upload.status === 201) {
            const { id } = await upload.json();
            videoId = String(id);
            break;
          }

          const text = await upload.text().catch(() => '{}');

          // Transient Google-side errors: the session stays resumable, a plain
          // error makes the workflow probe and resume instead of failing the
          // whole upload.
          if (upload.status === 429 || upload.status >= 500) {
            throw new Error(
              `YouTube chunk upload failed with ${upload.status}`
            );
          }

          const handleError = this.handleErrors(text);

          if (upload.status === 401 || handleError?.type === 'refresh-token') {
            throw new RefreshToken(this.identifier, text, '{}');
          }

          throw new BadBody(
            this.identifier,
            text,
            '{}',
            handleError?.value || 'Failed to upload the video to YouTube'
          );
        }

        if (!videoId) {
          // all bytes sent without a confirmation, the next check asks the session
          return {
            status: 'pending',
            pendingData: { ...pendingData, uploadedBytes: uploaded },
          };
        }
      } else {
        videoId = probe.videoId;
      }

      // the video was just created and is still processing: the status check
      // waits for it before the thumbnail is set
      if (pendingData.thumbnail) {
        return {
          status: 'pending',
          pendingData: { ...pendingData, videoId },
        };
      }
    }

    const releaseURL = `https://www.youtube.com/watch?v=${videoId}`;

    const note = this.refusedNote('YouTube', [
      await this.youtubeAddToPlaylist(
        accessToken,
        videoId,
        pendingData,
        integration
      ),
      await this.youtubeAddCaptions(
        accessToken,
        videoId,
        pendingData,
        integration
      ),
    ]);

    if (pendingData.thumbnail) {
      try {
        await this.withNewToken(accessToken, integration, (token) => {
          const { client, youtube } = clientAndYoutube();
          client.setCredentials({ access_token: token });
          const youtubeClient = youtube(client);

          return this.runInConcurrent(async () => {
            try {
              return await youtubeClient.thumbnails.set({
                videoId,
                media: {
                  body: await this.thumbnailStream(pendingData.thumbnail),
                },
              });
            } catch (err: any) {
              const data = err?.response?.data;
              console.error(
                'YouTube thumbnail set failed:',
                videoId,
                err?.response?.status,
                typeof data?.pipe === 'function'
                  ? err?.message
                  : JSON.stringify(data || err?.message || {})
              );
              throw err;
            }
          });
        });
      } catch (err) {
        // the video is already live: a rejected thumbnail must not lose its id
        // and URL
        const expired = err instanceof RefreshToken;
        if ((err instanceof BadBody || expired) && pendingData.postDbId) {
          throw new PublishedWithError(
            this.identifier,
            pendingData.postDbId,
            videoId,
            releaseURL,
            [
              expired
                ? 'Your video was uploaded to YouTube successfully, but we could not set the thumbnail: please reconnect the channel.'
                : err.message,
              note,
            ]
              .filter(Boolean)
              .join(' ')
          );
        }
        throw err;
      }
    }

    return {
      status: 'completed',
      postId: videoId,
      releaseURL,
      note,
    };
  }

  // Old blocking behavior, kept for workflow versions before v1.0.6 that still
  // run and don't know how to resolve a `pending` response - they upload and
  // set the thumbnail inside the activity like before.
  async post(
    id: string,
    accessToken: string,
    postDetails: PostDetails[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [response] = await this.postPending(
      id,
      accessToken,
      postDetails,
      integration
    );

    if (response.status !== 'pending') {
      return [response];
    }

    let pendingData = response.pendingData;
    const started = Date.now();

    // eslint-disable-next-line no-constant-condition
    while (true) {
      // Cap below the 10-minute activity timeout of the old workflows using
      // this method, leaving room for one more full upload batch: failing here
      // is safe (no video exists until the upload completes and the abandoned
      // session just expires), timing the activity out is not. Once the video
      // exists only the quick thumbnail call is left, never fail it here.
      if (
        !pendingData.videoId &&
        Date.now() - started >
          8 * 60 * 1000 - YoutubeProvider.YOUTUBE_UPLOAD_BATCH_MS
      ) {
        throw new BadBody(
          this.identifier,
          '{}',
          '{}',
          'The video upload took too long, please try a smaller video'
        );
      }

      const finalize = await this.finalizePost(
        accessToken,
        pendingData,
        integration
      );

      if (finalize.status === 'completed') {
        return [
          {
            id: response.id,
            releaseURL: finalize.releaseURL,
            postId: finalize.postId,
            status: 'success',
            note: finalize.note,
          },
        ];
      }

      pendingData = finalize.pendingData;
    }
  }

  analyticsDays() {
    return [7, 30, 90];
  }

  async analytics(
    id: string,
    accessToken: string,
    date: number,
    offset = 0
  ): Promise<AnalyticsData[]> {
    try {
      // offset moves the window back, its length stays `date` days. Both
      // dates are inclusive, so an earlier window ends the day before.
      const end = dayjs().subtract(offset ? offset + 1 : 0, 'day');
      const endDate = end.format('YYYY-MM-DD');
      const startDate = end.subtract(date, 'day').format('YYYY-MM-DD');

      const { client, youtubeAnalytics } = clientAndYoutube();
      client.setCredentials({ access_token: accessToken });

      const youtubeClient = youtubeAnalytics(client);
      const { data } = await youtubeClient.reports.query({
        ids: 'channel==MINE',
        startDate,
        endDate,
        metrics:
          'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,likes,subscribersLost',
        dimensions: 'day',
        sort: 'day',
      });

      const columns = data?.columnHeaders?.map((p) => p.name)!;
      const mappedData = data?.rows?.map((p) => {
        return columns.reduce((acc, curr, index) => {
          acc[curr!] = p[index];
          return acc;
        }, {} as any);
      });

      const acc = [] as any[];
      acc.push({
        label: 'Estimated Minutes Watched',
        aggregation: 'sum',
        data: mappedData?.map((p: any) => ({
          total: p.estimatedMinutesWatched,
          date: p.day,
        })),
      });

      acc.push({
        label: 'Average View Duration',
        // seconds, average alone stands for a percentage
        aggregation: 'average',
        data: mappedData?.map((p: any) => ({
          total: p.averageViewDuration,
          date: p.day,
        })),
      });

      acc.push({
        label: 'Average View Percentage',
        average: true,
        data: mappedData?.map((p: any) => ({
          total: p.averageViewPercentage,
          date: p.day,
        })),
      });

      acc.push({
        label: 'Subscribers Gained',
        aggregation: 'sum',
        data: mappedData?.map((p: any) => ({
          total: p.subscribersGained,
          date: p.day,
        })),
      });

      acc.push({
        label: 'Subscribers Lost',
        aggregation: 'sum',
        data: mappedData?.map((p: any) => ({
          total: p.subscribersLost,
          date: p.day,
        })),
      });

      acc.push({
        label: 'Likes',
        aggregation: 'sum',
        data: mappedData?.map((p: any) => ({
          total: p.likes,
          date: p.day,
        })),
      });

      return acc;
    } catch (err) {
      return [];
    }
  }

  // The uploads of the channel, newest first, 50 a page as YouTube allows. A
  // page whose oldest video is before the period ends the list.
  async channelVideos(
    id: string,
    accessToken: string,
    days: number
  ): Promise<ChannelVideo[]> {
    const since = dayjs().subtract(days, 'day');
    const read = async (path: string) =>
      (
        await this.fetch(`https://www.googleapis.com/youtube/v3/${path}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        })
      ).json();

    const channel = await read('channels?part=contentDetails&mine=true');
    const uploads =
      channel.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    if (!uploads) {
      return [];
    }

    const videos: ChannelVideo[] = [];
    let pageToken = '';
    do {
      const { items, nextPageToken } = await read(
        `playlistItems?part=contentDetails&maxResults=50&playlistId=${uploads}${
          pageToken ? `&pageToken=${pageToken}` : ''
        }`
      ).catch((err) => {
        // the list of uploads only exists once there is an upload
        if (JSON.stringify(err?.details || '').includes('playlistNotFound')) {
          return {};
        }
        throw err;
      });
      const list: any[] = items || [];
      if (!list.length) {
        break;
      }

      const details = await read(
        `videos?part=snippet,contentDetails,statistics,status&id=${list
          .map((item) => item.contentDetails.videoId)
          .join(',')}`
      );
      videos.push(
        ...(details.items || [])
          .filter(
            (video: any) =>
              video.status?.privacyStatus !== 'private' &&
              !dayjs(video.snippet?.publishedAt).isBefore(since)
          )
          .map((video: any) => this.channelVideo(video))
      );

      const oldest =
        list[list.length - 1].contentDetails.videoPublishedAt || undefined;
      pageToken =
        oldest && dayjs(oldest).isBefore(since) ? '' : nextPageToken || '';
    } while (pageToken && videos.length < MAX_CHANNEL_VIDEOS);

    return videos.slice(0, MAX_CHANNEL_VIDEOS);
  }

  private channelVideo(video: any): ChannelVideo {
    // the counts come as texts, a count the owner hides is not there
    const count = (value: unknown) =>
      value === undefined ? null : Number(value);

    return {
      id: String(video.id),
      title: [...(video.snippet?.title || '')].slice(0, 150).join(''),
      create_time: video.snippet?.publishedAt || null,
      duration:
        dayjs.duration(video.contentDetails?.duration || 'PT0S').asSeconds() ||
        null,
      share_url: `https://www.youtube.com/watch?v=${video.id}`,
      cover_image_url: video.snippet?.thumbnails?.medium?.url || null,
      view_count: count(video.statistics?.viewCount),
      like_count: count(video.statistics?.likeCount),
      comment_count: count(video.statistics?.commentCount),
      share_count: null,
    };
  }

  async postAnalytics(
    integrationId: string,
    accessToken: string,
    postId: string,
    date: number
  ): Promise<AnalyticsData[]> {
    const today = dayjs().format('YYYY-MM-DD');

    try {
      const { client, youtube, youtubeAnalytics } = clientAndYoutube();
      client.setCredentials({ access_token: accessToken });
      const youtubeClient = youtube(client);

      // Fetch video statistics
      const response = await youtubeClient.videos.list({
        part: ['statistics', 'snippet'],
        id: [postId],
      });

      const video = response.data.items?.[0];

      if (!video || !video.statistics) {
        return [];
      }

      const stats = video.statistics;
      const result: AnalyticsData[] = [];

      if (stats.viewCount !== undefined) {
        result.push({
          key: 'views',
          label: 'Views',
          percentageChange: 0,
          data: [{ total: String(stats.viewCount), date: today }],
        });
      }

      if (stats.likeCount !== undefined) {
        result.push({
          key: 'likes',
          label: 'Likes',
          percentageChange: 0,
          data: [{ total: String(stats.likeCount), date: today }],
        });
      }

      if (stats.commentCount !== undefined) {
        result.push({
          key: 'comments',
          label: 'Comments',
          percentageChange: 0,
          data: [{ total: String(stats.commentCount), date: today }],
        });
      }

      if (stats.favoriteCount !== undefined) {
        result.push({
          key: 'favorites',
          label: 'Favorites',
          percentageChange: 0,
          data: [{ total: String(stats.favoriteCount), date: today }],
        });
      }

      // The rest comes from the Analytics API over the whole life of the
      // video; a day earlier too, its dates are not UTC ones
      const startDate = dayjs(video.snippet?.publishedAt || undefined)
        .subtract(1, 'day')
        .format('YYYY-MM-DD');
      const analytics = youtubeAnalytics(client);
      const report = async (dimensions: string, metrics: string) => {
        try {
          const { data } = await analytics.reports.query({
            ids: 'channel==MINE',
            startDate,
            endDate: today,
            metrics,
            filters: `video==${postId}`,
            ...(dimensions ? { dimensions } : {}),
          });
          const columns = (data?.columnHeaders || []).map((p) => p.name!);
          return (data?.rows || []).map((row) =>
            columns.reduce(
              (acc, name, index) => ({ ...acc, [name]: row[index] }),
              {} as Record<string, any>
            )
          );
        } catch (err: any) {
          // a report YouTube refuses leaves the video statistics above
          console.warn(
            'YouTube Analytics report failed:',
            err?.response?.status || '',
            err?.message || ''
          );
          return [];
        }
      };

      const [[totals], retention, subscription] = await Promise.all([
        report(
          '',
          'engagedViews,shares,averageViewDuration,averageViewPercentage,estimatedMinutesWatched,subscribersGained'
        ),
        report('elapsedVideoTimeRatio', 'audienceWatchRatio'),
        report('subscribedStatus', 'views'),
      ]);

      for (const [name, key, label] of [
        ['engagedViews', 'engaged_views', 'Engaged Views'],
        ['shares', 'shares', 'Shares'],
        [
          'averageViewDuration',
          'average_watch_time_seconds',
          'Average Seconds Watched',
        ],
        [
          'averageViewPercentage',
          'average_view_percentage',
          'Average Percentage Viewed',
        ],
        ['estimatedMinutesWatched', 'watch_time_minutes', 'Minutes Watched'],
        ['subscribersGained', 'subscribers_gained', 'Subscribers Gained'],
      ]) {
        if (totals?.[name] === undefined) {
          continue;
        }
        result.push({
          key,
          label,
          percentageChange: 0,
          ...(key === 'average_view_percentage' ? { average: true } : {}),
          data: [{ total: String(totals[name]), date: today }],
        });
      }

      // audienceWatchRatio can pass 1 where a part is watched again
      if (retention.length) {
        result.push({
          key: 'audience_retention',
          label: 'Audience Retention',
          percentageChange: 0,
          ratio: true,
          data: [],
          curve: retention.map((row) => ({
            position: Number(row.elapsedVideoTimeRatio),
            value: Number(row.audienceWatchRatio),
          })),
        });
      }

      const views = result.find((metric) => metric.key === 'views');
      if (views && subscription.length) {
        const viewsOf = (status: string) =>
          String(
            subscription.find((row) => row.subscribedStatus === status)
              ?.views || 0
          );
        views.breakdowns = [
          {
            label: 'Subscription',
            values: [
              { label: 'Subscribers', total: viewsOf('SUBSCRIBED') },
              { label: 'Not subscribed', total: viewsOf('UNSUBSCRIBED') },
            ],
          },
        ];
      }

      return result;
    } catch (err: any) {
      // Expired or revoked token, checkPostAnalytics refreshes it and retries once
      if (err?.response?.status === 401) {
        throw new RefreshToken(
          this.identifier,
          JSON.stringify(err.response.data || {}),
          '{}'
        );
      }
      console.error(
        'Error fetching YouTube post analytics:',
        err?.message || err
      );
      return [];
    }
  }
}
