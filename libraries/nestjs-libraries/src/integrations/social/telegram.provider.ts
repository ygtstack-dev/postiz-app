import {
  AuthTokenDetails,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import dayjs from 'dayjs';
import {
  BadBody,
  SocialAbstract,
  stripQuery,
  Unconfirmed,
  UnknownOutcome,
  ValidityMedia,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { TelegramDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/telegram.dto';
import { getSsrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import { setHeartbeatDetails } from '@gitroom/nestjs-libraries/temporal/temporal.heartbeat';
import { timer } from '@gitroom/helpers/utils/timer';
//@ts-ignore
import mime from 'mime';
import FormDataUpload from 'form-data';
import { Integration } from '@prisma/client';
import { subscribe } from 'diagnostics_channel';
import { PassThrough } from 'stream';
import striptags from 'striptags';
import { toDataURL } from 'qrcode';

// What the Bot API takes: https://core.telegram.org/bots/api#sending-files
const MB = 1024 * 1024;
const MESSAGE_LIMIT = 4096;
const CAPTION_LIMIT = 1024;
const SIZE_LIMITS = {
  photo: { fetched: 5, uploaded: 10 },
  video: { fetched: 20, uploaded: 50 },
  document: { fetched: 20, uploaded: 50 },
};

// Older workflows give the publish 10 minutes, then they start it again while
// the first one may still send. All messages of a post share this time.
const PUBLISH_TIME = 8 * 60 * 1000;
const MESSAGE_TIMEOUT = 5 * 60 * 1000;
const SIZE_TIMEOUT = 30 * 1000;
const NOTIFICATION_TIMEOUT = 15 * 1000;
const NOT_REACHED =
  'Telegram could not be reached, please try again in a few minutes';

type TelegramFile = {
  type: keyof typeof SIZE_LIMITS;
  path: string; // An address, or a file of the upload directory
  size?: number; // Unknown when the storage does not say
  upload: boolean; // Sent from here, instead of fetched by Telegram
  filename: string;
  contentType: string;
};

// Telegram surely did not take the message. `retryAfter` are the seconds after
// which it may
class NotTaken extends BadBody {
  constructor(message: string, json: object, public retryAfter?: number) {
    super('telegram-error', JSON.stringify(json), '{}', message);
  }
}

// The errors of connections that were not made, so nothing was sent over them.
// Their codes do not tell: a reset looks the same before and after the request.
const notConnected = new WeakSet<Error>();
subscribe('undici:client:connectError', ({ error }: any) =>
  notConnected.add(error)
);

export class TelegramProvider extends SocialAbstract implements SocialProvider {
  override maxConcurrentJob = 3; // Telegram has moderate bot API limits
  identifier = 'telegram';
  name = 'Telegram';
  isBetweenSteps = false;
  isWeb3 = true;
  scopes = [] as string[];
  editor = 'html' as const;
  dto = TelegramDto;
  maxLength() {
    return MESSAGE_LIMIT;
  }

  // The only way to the Bot API. The token is a part of its addresses and the
  // errors of a client can hold those, so none of them leaves this method: it
  // throws NotTaken, or UnknownOutcome when Telegram may have the message
  private async call(
    method: string,
    params: object,
    timeout = 30_000,
    files: TelegramFile[] = []
  ): Promise<any> {
    if (!process.env.TELEGRAM_TOKEN) {
      throw new BadBody(
        'telegram-error',
        '{}',
        '{}',
        'TELEGRAM_TOKEN is not set on the server'
      );
    }

    const signal = AbortSignal.timeout(timeout);
    const request: any = files.length
      ? await this.uploadRequest(params, files, signal)
      : {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
        };

    setHeartbeatDetails(`telegram ${method}`);
    let status: number | undefined;
    let answer: any;
    try {
      const response = await fetch(
        `https://api.telegram.org/bot${process.env.TELEGRAM_TOKEN}/${method}`,
        {
          method: 'POST',
          ...request,
          signal,
          // @ts-ignore - undici-only option, not in the lib.dom RequestInit type
          dispatcher: getSsrfSafeDispatcher(),
        }
      );
      status = response.status;
      answer = await response.json();
    } catch (err: any) {
      // the media could not be read, so the request was never complete
      if (request.body.errored instanceof BadBody) {
        throw request.body.errored;
      }
      // nobody reads the files of a request that was not made
      request.body.destroy?.();
      if (notConnected.has(err?.cause)) {
        throw new NotTaken(NOT_REACHED, { method }, 5);
      }
      answer = undefined;
    }

    if (answer?.ok) {
      return answer.result;
    }
    // the Bot API says "not sent" of a missing part of an album, the others may
    // be there
    if (
      !status ||
      status < 400 ||
      status >= 500 ||
      /message was not sent/i.test(answer?.description)
    ) {
      throw new UnknownOutcome(
        'telegram-error',
        JSON.stringify({ method, status, description: answer?.description })
      );
    }

    throw new NotTaken(
      answer?.description || `Telegram answered with the status ${status}`,
      { method, status, ...answer },
      answer?.parameters?.retry_after
    );
  }

  // Streams the files from the disk or the storage, none is kept in memory
  private async uploadRequest(
    params: object,
    files: TelegramFile[],
    signal: AbortSignal
  ) {
    const unreadable = () =>
      new BadBody(
        'telegram-error',
        '{}',
        '{}',
        'We could not read the media for this post, so it was not published'
      );
    const form = new FormDataUpload();
    for (const [key, value] of Object.entries(params)) {
      form.append(
        key,
        typeof value === 'string' ? value : JSON.stringify(value)
      );
    }
    const body = new PassThrough();
    for (const [index, file] of files.entries()) {
      const stream = await this.mediaStream(
        file.path,
        'telegram-error',
        signal
      ).catch((err) => {
        body.destroy();
        throw signal.aborted ? unreadable() : err;
      });
      // a request that ended early would read the file to its end
      body.on('close', () => stream.destroy());
      form.append(`file${index}`, stream, {
        filename: file.filename,
        contentType: file.contentType,
        knownLength: file.size,
      });
    }
    form.on('error', () => body.destroy(unreadable()));
    // call() reads the error, without a listener it would end the process
    body.on('error', () => undefined);

    return {
      body: form.pipe(body),
      duplex: 'half',
      headers: {
        ...form.getHeaders(),
        'Content-Length': String(form.getLengthSync()),
      },
    };
  }

  // Sends again only what Telegram surely did not take, until the deadline
  private async send(
    method: string,
    params: object,
    deadline: number,
    files: TelegramFile[] = []
  ): Promise<any> {
    for (let attempt = 1; ; attempt++) {
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new BadBody(
          'telegram-error',
          '{}',
          '{}',
          'Telegram took too long, so the post was not sent'
        );
      }
      try {
        return await this.call(
          method,
          params,
          Math.min(MESSAGE_TIMEOUT, left),
          files
        );
      } catch (err) {
        if (
          !(err instanceof NotTaken) ||
          !err.retryAfter ||
          err.retryAfter > 60 ||
          attempt > 3 ||
          Date.now() + err.retryAfter * 1000 >= deadline
        ) {
          throw err;
        }
        await timer(err.retryAfter * 1000);
      }
    }
  }

  async refreshToken(refresh_token: string): Promise<AuthTokenDetails> {
    return {
      refreshToken: '',
      expiresIn: 0,
      accessToken: '',
      id: '',
      name: '',
      picture: '',
      username: '',
    };
  }

  async generateAuthUrl() {
    const state = makeSecureId(17);
    const word = makeSecureId(10);
    return {
      url: `${word}||${state}`,
      codeVerifier: word,
      state,
    };
  }

  async authenticate(params: {
    code: string;
    codeVerifier: string;
    refresh?: string;
  }) {
    const pairKey = `telegramPair:${params.codeVerifier}`;
    const pairedChatId = await ioRedis.get(pairKey);
    if (!pairedChatId) {
      return 'No chat found';
    }
    await ioRedis.del(pairKey);

    const chat = await this.call('getChat', { chat_id: pairedChatId });
    if (!chat?.id) {
      return 'No chat found';
    }

    // Modified id to work with chat.username (public groups/channels) or chat.id (private groups/channels) when chat.username is not available
    return {
      id: String(chat.username ? chat.username : chat.id),
      name: chat.title,
      accessToken: String(chat.id),
      refreshToken: '',
      expiresIn: dayjs().add(200, 'year').unix() - dayjs().unix(),
      picture: chat.photo?.big_file_id
        ? await this.readPhoto(chat.photo.big_file_id)
        : '',
      username: chat.username,
    };
  }

  // The address of a file of Telegram holds the token of the bot, so the photo
  // is read here and handed on as its bytes. Never throws, a channel can be
  // connected without a picture
  private async readPhoto(fileId: string) {
    try {
      const { file_path } = await this.call('getFile', { file_id: fileId });
      const photo = await fetch(
        `https://api.telegram.org/file/bot${process.env.TELEGRAM_TOKEN}/${file_path}`,
        {
          signal: AbortSignal.timeout(30_000),
          // @ts-ignore - undici-only option, not in the lib.dom RequestInit type
          dispatcher: getSsrfSafeDispatcher(),
        }
      );
      return photo.ok
        ? `data:image/jpeg;base64,${Buffer.from(
            await photo.arrayBuffer()
          ).toString('base64')}`
        : '';
    } catch (err) {
      return '';
    }
  }

  async getBotLinks() {
    const { username } = await this.call('getMe', {});
    const channel = `https://t.me/${username}?startchannel&admin=post_messages+delete_messages`;
    const group = `https://t.me/${username}?startgroup&admin=delete_messages`;
    return {
      username,
      channel: { url: channel, qrCode: await toDataURL(channel) },
      group: { url: group, qrCode: await toDataURL(group) },
    };
  }

  async getBotId(query: { id?: number; word: string }) {
    // Added allowed_updates Ensure only necessary updates are fetched
    const res: any[] = await this.call('getUpdates', {
      ...(query.id ? { offset: query.id } : {}),
      allowed_updates: ['message', 'channel_post'],
    });
    //message.text is for groups, channel_post.text is for channels
    for (const p of res) {
      const post = p?.message || p?.channel_post;
      const [, word] = post?.text?.match(/^\/connect(?:@\w+)? (\w+)$/) || [];
      if (!word || !post?.chat?.id) {
        continue;
      }
      // every dialog reads the same updates, keep the pairing for the dialog that owns the word
      await ioRedis.set(
        `telegramPairMessage:${word}:${post.chat.id}`,
        String(post.message_id),
        'EX',
        3600
      );
      // the first chat that posted the word keeps it
      await ioRedis.set(
        `telegramPair:${word}`,
        String(post.chat.id),
        'EX',
        3600,
        'NX'
      );
    }
    const pairedChatId = await ioRedis.get(`telegramPair:${query.word}`);
    if (!pairedChatId && res.length) {
      console.log(
        `Telegram connect: no match for ${query.word} in ${
          res.length
        } updates: ${JSON.stringify(
          res.map((p) => {
            const post = p?.message || p?.channel_post;
            return {
              update: p?.update_id,
              type: p?.message ? 'message' : 'channel_post',
              chat: post?.chat?.id,
              username: post?.chat?.username,
              ...(post?.text?.startsWith('/connect')
                ? { text: post.text }
                : {}),
            };
          })
        )}`
      );
    }
    const chatId = pairedChatId ? Number(pairedChatId) : undefined;
    const messageKey = `telegramPairMessage:${query.word}:${chatId}`;
    // get the messageId of the message that triggered the connection
    const connectMessageId = chatId
      ? Number(await ioRedis.get(messageKey))
      : undefined;

    // prevents the code from running while chatId is still undefined to avoid the error 'ETELEGRAM: 400 Bad Request: chat_id is empty'. the code would still work eventually but console spam is not pretty
    if (chatId && connectMessageId) {
      await ioRedis.del(messageKey);
      //get the numberic ID of the bot
      const botId = (await this.call('getMe', {})).id;
      // check if the bot is an admin in the chat
      const isAdmin = await this.botIsAdmin(chatId, botId);

      if (!isAdmin) {
        // alternatively you can replace this with a console.log if you do not want to inform the user of the bot's admin status
        this.call('sendMessage', {
          chat_id: chatId,
          text: "Connection Successful. I don't have admin privileges to delete these messages, please go ahead and remove them yourself.",
        }).catch(() => undefined);
      } else {
        // Delete the message that triggered the connection
        await this.call('deleteMessage', {
          chat_id: chatId,
          message_id: connectMessageId,
        });
        // Send success message to the chat
        const successMessage = await this.call('sendMessage', {
          chat_id: chatId,
          text: 'Connection Successful. Message will be deleted in 10 seconds.',
        });
        // Delete the success message after 10 seconds
        setTimeout(() => {
          this.call('deleteMessage', {
            chat_id: chatId,
            message_id: successMessage.message_id,
          }).catch(() => undefined);
        }, 10000);
      }
    }

    // modified lastChatId to work with any type of channel (private/public groups/channels)
    return chatId
      ? { chatId }
      : res.length > 0
      ? {
          lastChatId: res[res.length - 1].update_id + 1,
        }
      : {};
  }

  private processMedia(
    mediaFiles: ValidityMedia[] | undefined,
    asFile: boolean
  ): Promise<TelegramFile[]> {
    return Promise.all(
      (mediaFiles || []).map(async (media) => {
        const stored = this.storedMediaPath(media.path);
        const isUrl = stored.indexOf('http') === 0;
        const path = isUrl
          ? stored
          : this.localMediaPath(stored, 'telegram-error');
        //get mime type to pass contentType to telegram api.
        //some photos and videos might not pass telegram api restrictions, so they are sent as documents instead of returning errors
        const contentType =
          mime.getType(stripQuery(path)) || 'application/octet-stream';
        const type = asFile
          ? 'document'
          : contentType.startsWith('image/')
          ? 'photo'
          : contentType.startsWith('video/')
          ? 'video'
          : 'document';
        const size = await this.mediaSize(
          path,
          'telegram-error',
          AbortSignal.timeout(SIZE_TIMEOUT)
        ).catch((err) => {
          // Telegram may still be able to fetch it, only an upload needs it
          if (isUrl && !asFile) {
            return undefined;
          }
          throw err;
        });

        return {
          type,
          path,
          size,
          // of the documents Telegram fetches only pdf and zip
          upload:
            !isUrl ||
            (!!size &&
              (type === 'document' || size > SIZE_LIMITS[type].fetched * MB)),
          filename: stripQuery(media.path).split('/').pop()!,
          contentType,
        };
      })
    );
  }

  private tooLarge(files: TelegramFile[]) {
    const file = files.find(
      (p) => (p.size || 0) > SIZE_LIMITS[p.type].uploaded * MB
    );
    if (!file) {
      return undefined;
    }

    // rounded up, a file just over the limit must not look like it fits
    const size = (Math.ceil((file.size! / MB) * 10) / 10).toFixed(1);
    return `${file.filename} has ${size} MB, Telegram takes ${
      file.type === 'photo'
        ? `images of up to ${SIZE_LIMITS.photo.uploaded} MB. With "Send as file" it takes ${SIZE_LIMITS.document.uploaded} MB`
        : `files of up to ${SIZE_LIMITS[file.type].uploaded} MB`
    }`;
  }

  override async checkValidity(
    posts: Array<ValidityMedia[]>,
    settings: TelegramDto
  ): Promise<string | true> {
    for (const media of posts) {
      // a file that cannot be read now is looked at again when it is published
      const problem = this.tooLarge(
        await this.processMedia(media, !!settings?.send_as_file).catch(() => [])
      );
      if (problem) {
        return problem;
      }
    }
    return true;
  }

  // One file, or an album of up to 10
  private async sendFiles(
    accessToken: string,
    files: TelegramFile[],
    text: object,
    options: object,
    deadline: number
  ): Promise<number> {
    const uploads = files.filter((p) => p.upload);
    const media = files.map((file) => ({
      type: file.type,
      media: file.upload ? `attach://file${uploads.indexOf(file)}` : file.path,
    }));

    if (files.length === 1) {
      const [{ type, media: source }] = media;
      const method = {
        photo: 'sendPhoto',
        video: 'sendVideo',
        document: 'sendDocument',
      }[type];
      const { message_id } = await this.send(
        method,
        { chat_id: accessToken, [type]: source, ...text, ...options },
        deadline,
        uploads
      );
      return message_id;
    }

    const [first] = await this.send(
      'sendMediaGroup',
      {
        chat_id: accessToken,
        media: media.map((p, index) => ({
          ...p,
          parse_mode: 'HTML',
          ...(index === 0 ? text : {}),
        })),
        ...options,
      },
      deadline,
      uploads
    );
    return first.message_id;
  }

  // A file Telegram did not fetch from its address is uploaded instead: it
  // refused the message, so the channel shows nothing of it yet. "Group send
  // failed" is an album that was not sent because one of its files was not taken
  private async sendMedia(
    accessToken: string,
    files: TelegramFile[],
    text: object,
    options: object,
    deadline: number
  ): Promise<number> {
    try {
      return await this.sendFiles(accessToken, files, text, options, deadline);
    } catch (err) {
      const fetched = files.filter((p) => !p.upload);
      if (
        !(err instanceof NotTaken) ||
        !/url|web ?page|group send failed/i.test(err.message) ||
        !fetched.length ||
        !fetched.every((p) => p.size)
      ) {
        throw err;
      }
      return this.sendFiles(
        accessToken,
        files.map((p) => ({ ...p, upload: true })),
        text,
        options,
        deadline
      );
    }
  }

  private async sendMessage(
    accessToken: string,
    message: PostDetails<TelegramDto>,
    deadline: number,
    replyToMessageId?: number
  ): Promise<{ messageId: number; note?: string }> {
    const text = striptags(
      // the characters arrive unescaped: a < that opens none of the tags of
      // the editor belongs to the text
      (message.message || '').replace(
        /<(?!\/?(?:ul|li|h[1-3]|p|strong|u|a|br)\b[^<>]*>)/g,
        '&lt;'
      ),
      ['u', 'strong', 'p', 'br']
    )
      .replace(/<(\/?)strong[^>]*>/g, '<$1b>')
      .replace(/<p[^>]*>([\s\S]*?)<\/p>/g, '$1\n')
      .replace(/<br[^>]*>/gi, '\n');
    // Telegram counts what a reader sees: no tags, an emoji and an escaped
    // character as one
    const length = [
      ...text
        .replace(/<\/?[bu]>/g, '')
        .replace(/&(?:#\d+|#x[\da-f]+|lt|gt|amp|quot);/gi, '_')
        .trim(),
    ].length;
    const reply = replyToMessageId
      ? { reply_to_message_id: replyToMessageId }
      : {};

    if (!message.media?.length) {
      const { message_id } = await this.send(
        'sendMessage',
        { chat_id: accessToken, text, parse_mode: 'HTML', ...reply },
        deadline
      );
      return { messageId: message_id };
    }

    const asFile = !!message.settings?.send_as_file;
    const files = await this.processMedia(message.media, asFile);
    const problem =
      this.tooLarge(files) ||
      (length > MESSAGE_LIMIT &&
        `The text has ${length} characters, Telegram takes up to ${MESSAGE_LIMIT}`);
    if (problem) {
      throw new BadBody('telegram-error', '{}', '{}', problem);
    }

    // - max 10 media per group - the text is the caption of the first one
    const [first, ...groups] = this.chunkMedia(files, 10);
    const ownText = length > CAPTION_LIMIT;
    const messageId = await this.sendMedia(
      accessToken,
      first,
      ownText ? {} : { caption: text, parse_mode: 'HTML' },
      {
        ...(asFile && files.length === 1
          ? { disable_content_type_detection: true }
          : {}),
        ...reply,
      },
      deadline
    );

    // The post is live from here on: an error would publish it a second time
    // or show it as failed, so what is missing becomes a note
    let missing = ownText ? 'the other files and the text' : 'the other files';
    try {
      for (const group of groups) {
        await this.sendMedia(accessToken, group, {}, {}, deadline);
      }
      if (ownText) {
        missing = 'the text';
        await this.send(
          'sendMessage',
          {
            chat_id: accessToken,
            text,
            parse_mode: 'HTML',
            // like a caption, which has none
            link_preview_options: { is_disabled: true },
          },
          deadline
        );
      }
    } catch (err: any) {
      console.warn(`Telegram did not take ${missing} of a post`, {
        reason: err?.message,
      });
      return {
        messageId,
        note:
          err instanceof UnknownOutcome
            ? `Your post is live, but Telegram did not confirm ${missing}. Please check your channel and add what is missing.`
            : this.refusedNote('Telegram', [missing]),
      };
    }

    return { messageId };
  }

  // Once Telegram was asked, every error is terminal: the workflow publishes
  // again after any other one, and the channel would show the message twice
  private async publish(
    id: string,
    accessToken: string,
    message: PostDetails<TelegramDto>,
    replyToMessageId?: number
  ): Promise<PostResponse[]> {
    try {
      const { messageId, note } = await this.sendMessage(
        accessToken,
        message,
        Date.now() + PUBLISH_TIME,
        replyToMessageId
      );

      // a private chat has no name, its id is the link without the -100 in front
      const chat =
        id === 'undefined' || id.startsWith('-')
          ? `c/${accessToken.replace('-100', '')}`
          : id;
      return [
        {
          id: message.id,
          postId: String(messageId),
          releaseURL: `https://t.me/${chat}/${messageId}`,
          status: 'completed',
          ...(note ? { note } : {}),
        },
      ];
    } catch (err: any) {
      const json = err?.details?.[0]?.json || '{}';
      if (err instanceof UnknownOutcome) {
        throw new Unconfirmed(
          'telegram-error',
          'Telegram may have already published this post, please check your channel before posting again to avoid duplicates',
          json
        );
      }
      if (err instanceof NotTaken && err.message !== NOT_REACHED) {
        const description = err.message.replace('Bad Request: ', '');
        throw new BadBody(
          'telegram-error',
          json,
          '{}',
          description === 'failed to get HTTP URL content'
            ? 'Telegram could not download your media file, please check the file and try again'
            : `Telegram rejected the post: ${description}`
        );
      }
      throw err;
    }
  }

  async post(
    id: string,
    accessToken: string,
    postDetails: PostDetails[]
  ): Promise<PostResponse[]> {
    const [firstPost] = postDetails;

    return this.publish(id, accessToken, firstPost);
  }

  async comment(
    id: string,
    postId: string,
    lastCommentId: string | undefined,
    accessToken: string,
    postDetails: PostDetails[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [commentPost] = postDetails;

    return this.publish(
      id,
      accessToken,
      commentPost,
      Number(lastCommentId || postId)
    );
  }

  async sendNotification(accessToken: string, text: string): Promise<void> {
    await this.call(
      'sendMessage',
      {
        chat_id: accessToken,
        text,
        link_preview_options: { is_disabled: true },
      },
      NOTIFICATION_TIMEOUT
    );
  }

  // chunkMedia is used to split media into groups of "size". 10 is used here because telegram api allows a maximum of 10 media per group
  private chunkMedia<T>(media: T[], size: number) {
    const result: T[][] = [];
    for (let i = 0; i < media.length; i += size) {
      result.push(media.slice(i, i + size));
    }
    return result;
  }

  async botIsAdmin(chatId: number, botId: number): Promise<boolean> {
    try {
      const chatMember = await this.call('getChatMember', {
        chat_id: chatId,
        user_id: botId,
      });

      if (
        chatMember.status === 'administrator' ||
        chatMember.status === 'creator'
      ) {
        const permissions = chatMember.can_delete_messages;
        return !!permissions; // Return true if bot can delete messages
      }

      return false;
    } catch (error) {
      console.error('Error checking bot privileges:', error);
      return false;
    }
  }
}
