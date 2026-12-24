import 'reflect-metadata';
import { createServer, Server } from 'http';
import { AddressInfo, createServer as createTcpServer, Socket } from 'net';
import { createServer as createTlsServer } from 'tls';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { inspect } from 'util';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Agent, fetch as undiciFetch } from 'undici';
import {
  BadBody,
  UnknownOutcome,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { TelegramProvider } from '@gitroom/nestjs-libraries/integrations/social/telegram.provider';
import { TelegramDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/telegram.dto';
import { allProviders } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/all.providers.settings';
import { timer } from '@gitroom/helpers/utils/timer';

const redis = new Map<string, string>();
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: async (key: string) => redis.get(key) ?? null,
    set: async (key: string, value: string) => {
      redis.set(key, value);
      return 'OK';
    },
    del: async (key: string) => Number(redis.delete(key)),
  },
}));
jest.mock('@gitroom/helpers/utils/timer', () => ({
  timer: jest.fn(async () => true),
}));

const TOKEN = '123456:SECRET-token';
const CHANNEL = '-1001234567890';
const MB = 1024 * 1024;

type Sent = {
  method: string;
  params: Record<string, any>;
  files: Record<string, { name: string; type: string; bytes: number }>;
};
type Answer = {
  status?: number;
  body?: any;
  text?: string;
  drops?: boolean;
  hangs?: boolean;
};

const taken = (result: any = { message_id: 16 }): Answer => ({
  body: { ok: true, result },
});
const refused = (
  error_code: number,
  description: string,
  parameters?: object
): Answer => ({
  status: error_code,
  body: { ok: false, error_code, description, parameters },
});

describe('TelegramProvider', () => {
  const environment = { ...process.env };
  const originalFetch = global.fetch;
  const provider = new TelegramProvider();
  let server: Server;
  let directory: string;
  // what the stand-in for Telegram got, and what it says to each message
  let sent: Sent[];
  let answer: (method: string, count: number) => Answer;
  // the files of the stand-in for a storage with public addresses
  let stored: Record<
    string,
    { bytes: number; says?: number | null; breaks?: boolean; hangs?: boolean }
  >;
  let photo: Buffer | undefined;
  let others: { close: () => void }[] = [];

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const url = new URL(req.url!, 'http://stand-in');
      const [, host, ...path] = url.pathname.split('/');

      if (host === 'cdn') {
        const file = stored[path.join('/')];
        if (!file) {
          return res.writeHead(404).end();
        }
        if (file.hangs) {
          return;
        }
        if (req.method === 'HEAD') {
          res.writeHead(200, {
            ...(file.says === null
              ? { 'transfer-encoding': 'chunked' }
              : { 'content-length': file.says ?? file.bytes }),
          });
          return res.end();
        }
        res.writeHead(200, { 'content-length': file.bytes });
        if (file.breaks) {
          res.write(Buffer.alloc(10));
          return setTimeout(() => req.socket.destroy(), 20);
        }
        return res.end(Buffer.alloc(file.bytes, 7));
      }

      if (path[0] === 'file') {
        return photo
          ? res.writeHead(200).end(photo)
          : res.writeHead(404).end(`no file for ${TOKEN}`);
      }

      const chunks: Buffer[] = [];
      try {
        for await (const chunk of req) {
          chunks.push(chunk as Buffer);
        }
      } catch (err) {
        return;
      }
      const method = path[1];
      const type = req.headers['content-type']!;
      const files: Sent['files'] = {};
      let params: Record<string, any> = {};
      if (type.startsWith('multipart/')) {
        expect(Number(req.headers['content-length'])).toBe(
          Buffer.concat(chunks).length
        );
        const form = await new Response(Buffer.concat(chunks), {
          headers: { 'content-type': type },
        }).formData();
        for (const [key, value] of form.entries()) {
          if (typeof value === 'string') {
            params[key] = /^[[{]|^(true|false)$/.test(value)
              ? JSON.parse(value)
              : value;
          } else {
            files[key] = {
              name: value.name,
              type: value.type,
              bytes: value.size,
            };
          }
        }
      } else {
        params = JSON.parse(Buffer.concat(chunks).toString());
      }
      sent.push({ method, params, files });

      const said = answer(method, sent.length);
      if (said.drops) {
        return req.socket.destroy();
      }
      if (said.hangs) {
        return;
      }
      res.writeHead(said.status || 200);
      res.end(said.text ?? JSON.stringify(said.body));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'telegram-'));
    mkdirSync(join(directory, '2026'));
    process.env.TELEGRAM_TOKEN = TOKEN;
    process.env.UPLOAD_DIRECTORY = directory;
    process.env.FRONTEND_URL = 'https://postiz.test';
    process.env.STORAGE_PROVIDER = 'local';
    process.env.DISABLE_SSRF_PROTECTION = 'true';
    redis.clear();
    sent = [];
    stored = {};
    photo = undefined;
    answer = () => taken();
    (timer as jest.Mock).mockReset().mockResolvedValue(true);
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { port } = server.address() as AddressInfo;
    global.fetch = jest.fn((input: any, init: any) =>
      originalFetch(
        String(input)
          .replace('https://api.telegram.org/', `http://127.0.0.1:${port}/bot/`)
          .replace('https://cdn.test/', `http://127.0.0.1:${port}/cdn/`),
        init
      )
    ) as any;
  });

  afterEach(() => {
    others.forEach((p) => p.close());
    others = [];
    rmSync(directory, { recursive: true, force: true });
    global.fetch = originalFetch;
    process.env = { ...environment };
    jest.restoreAllMocks();
  });

  const post = (
    message: string,
    paths: string[] = [],
    settings: any = { __type: 'telegram' },
    id = CHANNEL
  ) =>
    provider.post(id, CHANNEL, [
      {
        id: 'post-1',
        message,
        settings,
        media: paths.map((path) => ({ type: 'image' as const, path })),
      },
    ]);
  const caught = async (promise: Promise<any>): Promise<any> => {
    try {
      await promise;
    } catch (err) {
      return err;
    }
    throw new Error('expected a refusal');
  };
  const listen = async (other: ReturnType<typeof createTcpServer>) => {
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
    others.push(other);
    return (other.address() as AddressInfo).port;
  };
  // Asks another server than the stand-in. The dispatcher of the project is of
  // its own undici, the fetch of a newer Node does not take it.
  const reach = (address: string, dispatcher?: Agent) => {
    global.fetch = jest.fn((input: any, init: any) =>
      (init.dispatcher || dispatcher ? (undiciFetch as any) : originalFetch)(
        String(input).replace('https://api.telegram.org', address),
        { ...init, ...(dispatcher ? { dispatcher } : {}) }
      )
    ) as any;
  };
  const reachNobody = async () => {
    const port = await listen(createTcpServer());
    await new Promise((done) => (others.pop() as any).close(done));
    reach(`http://127.0.0.1:${port}`);
  };
  // the time goes on without waiting for it
  const clock = () => {
    const now = Date.now.bind(Date);
    let ahead = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => now() + ahead);
    return (minutes: number) => (ahead += minutes * 60_000);
  };
  const onDisk = (name: string, bytes: number) => {
    writeFileSync(join(directory, '2026', name), Buffer.alloc(bytes, 7));
    return `https://postiz.test/uploads/2026/${name}`;
  };
  const onStorage = (
    name: string,
    bytes: number,
    rest: { says?: number | null; breaks?: boolean; hangs?: boolean } = {}
  ) => {
    stored[name] = { bytes, ...rest };
    return `https://cdn.test/${name}`;
  };

  describe('a post with one image or video and a text', () => {
    it('gives Telegram the address of the image and the text as its caption', async () => {
      const [result] = await post('<p>Bölüm <strong>5</strong></p>', [
        onStorage('a.jpg', 1000),
      ]);

      expect(sent).toEqual([
        {
          method: 'sendPhoto',
          params: {
            chat_id: CHANNEL,
            photo: 'https://cdn.test/a.jpg',
            caption: 'Bölüm <b>5</b>\n',
            parse_mode: 'HTML',
          },
          files: {},
        },
      ]);
      expect(result).toEqual({
        id: 'post-1',
        postId: '16',
        releaseURL: 'https://t.me/c/1234567890/16',
        status: 'completed',
      });
    });

    it('sends an mp4 as a video', async () => {
      await post('<p>Bölüm 5</p>', [onStorage('a.mp4', 1000)]);

      expect(sent[0].method).toBe('sendVideo');
      expect(sent[0].params.video).toBe('https://cdn.test/a.mp4');
    });

    it('links a public channel by its name', async () => {
      const [result] = await post('<p>Bölüm 5</p>', [], {}, 'kanalim');

      expect(result.releaseURL).toBe('https://t.me/kanalim/16');
    });

    it('sends a text without media as a message', async () => {
      await post('<p>Bölüm 5</p>');

      expect(sent).toEqual([
        {
          method: 'sendMessage',
          params: { chat_id: CHANNEL, text: 'Bölüm 5\n', parse_mode: 'HTML' },
          files: {},
        },
      ]);
    });

    // the text arrives with its characters unescaped, see stripHtmlValidation
    it.each([
      [
        'a < that opens no tag',
        '<p>Seni <3 seviyorum</p><p>5 < 6, a<b ve x<a olur</p>',
        'Seni &lt;3 seviyorum\n5 &lt; 6, a&lt;b ve x&lt;a olur\n',
      ],
      [
        'a line break inside of a paragraph',
        '<p>satır 1\nsatır 2</p>',
        'satır 1\nsatır 2\n',
      ],
      [
        'tags with attributes',
        '<p class="x" dir="auto">Bölüm <strong class="y">5</strong></p>',
        'Bölüm <b>5</b>\n',
      ],
      [
        'the text of a tag Telegram does not get',
        '<p>Bak <a href="https://a.test/?b=1">buraya</a><br>son</p>',
        'Bak buraya\nson\n',
      ],
    ])('keeps %s', async (_, message, text) => {
      await post(message);

      expect(sent[0].params.text).toBe(text);
    });

    it('uploads a file of the local storage from the disk', async () => {
      await post('<p>Bölüm 5</p>', [onDisk('a.mp4', 3000)]);

      expect(sent[0].method).toBe('sendVideo');
      const [field] = Object.keys(sent[0].files);
      expect(sent[0].params.video).toBe(`attach://${field}`);
      expect(sent[0].files[field]).toEqual({
        name: 'a.mp4',
        type: 'video/mp4',
        bytes: 3000,
      });
    });

    it('never reads a file outside of the upload directory', async () => {
      const err = await caught(post('<p>a</p>', ['/etc/hosts']));

      expect(err).toBeInstanceOf(BadBody);
      expect(sent).toHaveLength(0);
    });
  });

  describe('several media', () => {
    it('sends an album with the text on the first one', async () => {
      const [result] = await post('<p>Bölüm 5</p>', [
        onStorage('a.jpg', 1000),
        onStorage('b.mp4', 1000),
      ]);

      expect(sent).toHaveLength(1);
      expect(sent[0].method).toBe('sendMediaGroup');
      expect(sent[0].params.media).toEqual([
        {
          type: 'photo',
          media: 'https://cdn.test/a.jpg',
          caption: 'Bölüm 5\n',
          parse_mode: 'HTML',
        },
        { type: 'video', media: 'https://cdn.test/b.mp4', parse_mode: 'HTML' },
      ]);
      expect(result.postId).toBe('16');
    });

    beforeEach(() => {
      answer = (method, count) =>
        method === 'sendMediaGroup'
          ? taken([{ message_id: count * 16 }, { message_id: count * 16 + 1 }])
          : taken({ message_id: count * 16 });
    });

    const twelve = () =>
      Array.from({ length: 12 }, (_, i) => onStorage(`${i}.jpg`, 1000));

    it('sends more than ten in groups and keeps the id of the first', async () => {
      const [result] = await post('<p>Bölüm 5</p>', twelve());

      expect(sent.map((p) => p.params.media.length)).toEqual([10, 2]);
      expect(sent[1].params.media[0].caption).toBeUndefined();
      expect(result.postId).toBe('16');
      expect(result.note).toBeUndefined();
    });

    it('is published with a note when a later group is refused', async () => {
      answer = (method, count) =>
        count === 1
          ? taken([{ message_id: 16 }])
          : refused(400, 'Bad Request: PHOTO_INVALID_DIMENSIONS');

      const [result] = await post('<p>Bölüm 5</p>', twelve());

      expect(result).toMatchObject({ postId: '16', status: 'completed' });
      expect(result.note).toContain('the other files');
      expect(sent).toHaveLength(2);
    });

    it('names the text as well when it was to follow the refused group', async () => {
      answer = (method, count) =>
        count === 1
          ? taken([{ message_id: 16 }])
          : refused(400, 'Bad Request: PHOTO_INVALID_DIMENSIONS');

      const [result] = await post(`<p>${'a'.repeat(1025)}</p>`, twelve());

      expect(result.note).toBe(
        'Your post is live, but Telegram did not take the other files and the text. Please add what is missing on Telegram.'
      );
      // the note has no room for the reason
      expect(inspect((console.warn as jest.Mock).mock.calls)).toContain(
        'PHOTO_INVALID_DIMENSIONS'
      );
    });

    it('uploads the files of an album that are too large to be fetched', async () => {
      await post('<p>Bölüm 5</p>', [
        onStorage('a.jpg', 1000),
        onStorage('b.jpg', 6 * MB),
      ]);

      expect(sent[0].params.media[0].media).toBe('https://cdn.test/a.jpg');
      const field = sent[0].params.media[1].media.replace('attach://', '');
      expect(sent[0].files[field].bytes).toBe(6 * MB);
    });
  });

  describe('a text too long for a caption', () => {
    it('counts the characters a reader sees', async () => {
      await post(
        `<p><strong>${'ş'.repeat(1000)}</strong>${'😀'.repeat(24)}</p>`,
        [onStorage('a.jpg', 1000)]
      );

      expect(sent.map((p) => p.method)).toEqual(['sendPhoto']);
      expect(sent[0].params.caption).toContain('😀');
    });

    it('counts an escaped character as one, like Telegram', async () => {
      await post(`<p>${'&amp;'.repeat(600)}&#8217;</p>`, [
        onStorage('a.jpg', 1000),
      ]);

      expect(sent.map((p) => p.method)).toEqual(['sendPhoto']);
    });

    it('goes out under the media as a message of its own', async () => {
      answer = (method) =>
        taken({ message_id: method === 'sendPhoto' ? 16 : 17 });
      const [result] = await post(`<p>${'a'.repeat(1025)}</p>`, [
        onStorage('a.jpg', 1000),
      ]);

      expect(sent.map((p) => p.method)).toEqual(['sendPhoto', 'sendMessage']);
      expect(sent[0].params).not.toHaveProperty('caption');
      expect(sent[1].params).toEqual({
        chat_id: CHANNEL,
        text: `${'a'.repeat(1025)}\n`,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      });
      expect(result.postId).toBe('16');
      expect(result.note).toBeUndefined();
    });

    it('is published with a note when only the text is refused', async () => {
      answer = (method) =>
        method === 'sendPhoto'
          ? taken()
          : refused(400, "Bad Request: can't parse entities");
      const [result] = await post(`<p>${'a'.repeat(1025)}</p>`, [
        onStorage('a.jpg', 1000),
      ]);

      expect(result).toMatchObject({ postId: '16', status: 'completed' });
      expect(result.note).toBe(
        'Your post is live, but Telegram did not take the text. Please add what is missing on Telegram.'
      );
    });

    it('says so when nobody knows whether the text arrived', async () => {
      answer = (method) => (method === 'sendPhoto' ? taken() : { drops: true });
      const [result] = await post(`<p>${'a'.repeat(1025)}</p>`, [
        onStorage('a.jpg', 1000),
      ]);

      expect(result).toMatchObject({ postId: '16', status: 'completed' });
      expect(result.note).toContain('did not confirm the text');
      expect(sent).toHaveLength(2);
    });

    it('sends nothing when the text is too long for a message as well', async () => {
      const err = await caught(
        post(`<p>${'a'.repeat(4097)}</p>`, [onStorage('a.jpg', 1000)])
      );

      expect(err).toBeInstanceOf(BadBody);
      expect(err.message).toContain('4096');
      expect(sent).toHaveLength(0);
    });
  });

  describe('the size of a file', () => {
    it.each([
      ['an image over 5 MB', 'a.jpg', 5 * MB + 1, 'sendPhoto'],
      ['a video over 20 MB', 'a.mp4', 20 * MB + 1, 'sendVideo'],
      ['a file Telegram fetches no address of', 'a.mp3', 1000, 'sendDocument'],
    ])('uploads %s', async (_, name, bytes, method) => {
      await post('<p>a</p>', [onStorage(name, bytes)]);

      expect(sent).toHaveLength(1);
      expect(sent[0].method).toBe(method);
      expect(Object.values(sent[0].files)[0].bytes).toBe(bytes);
    });

    it.each([
      'Bad Request: failed to get HTTP URL content',
      'Bad Request: wrong file identifier/HTTP URL specified',
      'Bad Request: wrong type of the web page content',
    ])('uploads what Telegram did not fetch: %s', async (description) => {
      answer = (method, count) =>
        count === 1 ? refused(400, description) : taken();
      const [result] = await post('<p>a</p>', [onStorage('a.jpg', 1000)]);

      expect(sent).toHaveLength(2);
      expect(sent[0].files).toEqual({});
      expect(Object.values(sent[1].files)[0].bytes).toBe(1000);
      expect(result.postId).toBe('16');
    });

    it.each([
      'Bad Request: group send failed',
      'Bad Request: failed to send message #2 with the error message "WEBPAGE_MEDIA_EMPTY"',
      'Bad Request: failed to send message #1 with the error message "Wrong file identifier/HTTP URL specified"',
    ])('uploads an album Telegram did not fetch: %s', async (description) => {
      answer = (method, count) =>
        count === 1 ? refused(400, description) : taken([{ message_id: 16 }]);
      const [result] = await post('<p>a</p>', [
        onStorage('a.jpg', 1000),
        onStorage('b.jpg', 1000),
      ]);

      expect(sent.map((p) => Object.keys(p.files).length)).toEqual([0, 2]);
      expect(result.postId).toBe('16');
    });

    it('does not send a file again that was refused for another reason', async () => {
      answer = () => refused(400, 'Bad Request: PHOTO_INVALID_DIMENSIONS');
      const err = await caught(post('<p>a</p>', [onStorage('a.jpg', 1000)]));

      expect(err).toBeInstanceOf(BadBody);
      expect(err.message).toBe(
        'Telegram rejected the post: PHOTO_INVALID_DIMENSIONS'
      );
      expect(err.details[0].unconfirmed).toBeUndefined();
      expect(sent).toHaveLength(1);
    });

    it('refuses an image over 10 MB with its size and the limit', async () => {
      const err = await caught(
        post('<p>a</p>', [
          onStorage('a.jpg', 10, { says: Math.round(12.34 * MB) }),
        ])
      );

      expect(err).toBeInstanceOf(BadBody);
      expect(err.message).toContain('12.4 MB');
      expect(err.message).toContain('10 MB');
      expect(err.message).toContain('Send as file');
      expect(sent).toHaveLength(0);
    });

    it('refuses any other file over 50 MB', async () => {
      const err = await caught(
        post('<p>a</p>', [
          onStorage('a.jpg', 1000),
          onStorage('b.mp4', 10, { says: 50 * MB + 1 }),
        ])
      );

      expect(err.message).toContain('50.1 MB');
      expect(err.message).toContain('50 MB');
      expect(sent).toHaveLength(0);
    });

    it('leaves the file to Telegram when the storage does not say its size', async () => {
      await post('<p>a</p>', [onStorage('a.mp4', 1000, { says: null })]);

      expect(sent).toHaveLength(1);
      expect(sent[0].params.video).toBe('https://cdn.test/a.mp4');
    });

    it('was surely not published when the storage breaks off', async () => {
      const err = await caught(
        post('<p>a</p>', [onStorage('a.jpg', 6 * MB, { breaks: true })])
      );

      expect(err).toBeInstanceOf(BadBody);
      expect(err.message).toContain('could not read the media');
      expect(err.message).not.toContain('may have');
    });

    it('stops reading a file when Telegram is not reached', async () => {
      const opened: any[] = [];
      const mediaStream = (provider as any).mediaStream.bind(provider);
      jest
        .spyOn(provider as any, 'mediaStream')
        .mockImplementation(async (...args) => {
          opened.push(await mediaStream(...args));
          return opened[opened.length - 1];
        });
      await reachNobody();
      await caught(post('<p>a</p>', [onDisk('a.mp4', 3 * MB)]));
      await new Promise((done) => setTimeout(done, 20));

      expect(opened).toHaveLength(4);
      expect(opened.every((p) => p.destroyed && p.bytesRead < MB)).toBe(true);
    });

    it('is checked when the post is planned', async () => {
      const large = onStorage('a.mp4', 10, { says: 60 * MB });
      const fine = onStorage('b.mp4', 10);

      expect(
        await provider.checkValidity([[{ path: fine }], [{ path: large }]], {})
      ).toContain('60.0 MB');
      expect(await provider.checkValidity([[{ path: fine }]], {})).toBe(true);

      const image = [[{ path: onStorage('c.jpg', 10, { says: 12 * MB }) }]];
      expect(await provider.checkValidity(image, {})).toContain('12.0 MB');
      expect(await provider.checkValidity(image, { send_as_file: true })).toBe(
        true
      );
      expect(
        await provider.checkValidity(
          [[{ path: 'https://cdn.test/gone.mp4' }]],
          {
            send_as_file: true,
          }
        )
      ).toBe(true);
    });
  });

  describe('send as file', () => {
    const asFile = { __type: 'telegram', send_as_file: true };

    it.each([
      ['a.jpg', 'image/jpeg', 12 * MB],
      ['a.mp4', 'video/mp4', 1000],
    ])('sends %s as an uploaded document', async (name, type, bytes) => {
      await post('<p>Bölüm 5</p>', [onStorage(name, bytes)], asFile);

      expect(sent).toHaveLength(1);
      expect(sent[0].method).toBe('sendDocument');
      expect(sent[0].params).toMatchObject({
        caption: 'Bölüm 5\n',
        disable_content_type_detection: true,
      });
      expect(Object.values(sent[0].files)).toEqual([{ name, type, bytes }]);
    });

    it('stops reading the first file when the second cannot be opened', async () => {
      const opened: any[] = [];
      const mediaStream = (provider as any).mediaStream.bind(provider);
      jest
        .spyOn(provider as any, 'mediaStream')
        .mockImplementation(async (...args) => {
          if (opened.length) {
            throw new Error('gone');
          }
          opened.push(await mediaStream(...args));
          return opened[0];
        });
      await caught(
        post('<p>a</p>', [onDisk('a.jpg', 100), onDisk('b.jpg', 100)], asFile)
      );
      await new Promise((done) => setTimeout(done, 20));

      expect(opened[0].destroyed).toBe(true);
      expect(sent).toHaveLength(0);
    });

    it('sends an album of documents', async () => {
      answer = () => taken([{ message_id: 16 }]);
      await post(
        '<p>a</p>',
        [onDisk('a.jpg', 100), onStorage('b.mp4', 200)],
        asFile
      );

      expect(sent[0].params.media.map((p: any) => p.type)).toEqual([
        'document',
        'document',
      ]);
      expect(Object.values(sent[0].files).map((p) => p.bytes)).toEqual([
        100, 200,
      ]);
    });

    it('still has the limit of 50 MB', async () => {
      const err = await caught(
        post('<p>a</p>', [onStorage('a.jpg', 10, { says: 51 * MB })], asFile)
      );

      expect(err.message).toContain('51.0 MB');
      expect(err.message).toContain('50 MB');
      expect(err.message).not.toContain('Send as file');
      expect(sent).toHaveLength(0);
    });

    it('is an optional yes or no of the settings', async () => {
      const errors = (settings: object) =>
        validate(plainToInstance(TelegramDto, settings) as object);

      expect(await errors({ __type: 'telegram' })).toHaveLength(0);
      expect(await errors({ send_as_file: true })).toHaveLength(0);
      expect(await errors({ send_as_file: 'yes' })).toHaveLength(1);
      expect(allProviders().find((p) => p.name === 'telegram')?.value).toBe(
        TelegramDto
      );
      expect(provider.dto).toBe(TelegramDto);
    });
  });

  describe('a post never goes out twice', () => {
    it.each([
      ['the connection breaks', { drops: true }],
      ['the answer is not readable', { text: '<html>' }],
      ['a gateway answers', { status: 502, text: 'Bad Gateway' }],
      ['Telegram has an error', refused(500, 'Internal Server Error')],
    ])('stops for good when %s', async (_, said) => {
      answer = () => said;
      const err = await caught(post('<p>a</p>', [onStorage('a.jpg', 1000)]));

      expect(err).toBeInstanceOf(BadBody);
      expect(err.message).toContain('may have already published');
      expect(err.details[0].unconfirmed).toBe(true);
      expect(sent).toHaveLength(1);
    });

    // the Bot API says it of the missing part, the other one can be there
    it('stops for good when a part of an album is not out', async () => {
      answer = () =>
        refused(
          400,
          'Bad Request: failed to send message #2 with the error message "Message was not sent"'
        );
      const err = await caught(
        post('<p>a</p>', [onStorage('a.jpg', 1000), onStorage('b.jpg', 1000)])
      );

      expect(err.message).toContain('may have already published');
      expect(err.details[0].unconfirmed).toBe(true);
      expect(sent).toHaveLength(1);
    });

    it('stops for good when no answer comes in time', async () => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      jest.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(50));
      answer = () => ({ hangs: true });
      const err = await caught(post('<p>a</p>'));

      expect(err.message).toContain('may have already published');
      expect(sent).toHaveLength(1);
    });

    it('is the same for a comment', async () => {
      answer = () => ({ drops: true });
      const err = await caught(
        provider.comment(
          CHANNEL,
          '16',
          undefined,
          CHANNEL,
          [{ id: 'c', message: '<p>a</p>', settings: {} }],
          {} as any
        )
      );

      expect(err).toBeInstanceOf(BadBody);
      expect(sent).toHaveLength(1);
      expect(sent[0].params.reply_to_message_id).toBe(16);
    });

    it('waits as long as Telegram asks for and sends again', async () => {
      answer = (_, count) =>
        count === 1
          ? refused(429, 'Too Many Requests: retry after 3', { retry_after: 3 })
          : taken();
      const [result] = await post('<p>a</p>', [onDisk('a.jpg', 1000)]);

      expect(timer).toHaveBeenCalledWith(3000);
      expect(sent).toHaveLength(2);
      expect(Object.values(sent[1].files)[0].bytes).toBe(1000);
      expect(result.postId).toBe('16');
    });

    it('does not wait for more than a minute', async () => {
      answer = () =>
        refused(429, 'Too Many Requests: retry after 4000', {
          retry_after: 4000,
        });
      const err = await caught(post('<p>a</p>'));

      expect(err).toBeInstanceOf(BadBody);
      expect(err.message).toContain('retry after 4000');
      expect(timer).not.toHaveBeenCalled();
    });

    it('tries again when Telegram was not reached', async () => {
      const standIn = global.fetch;
      await reachNobody();
      global.fetch = jest
        .fn(standIn)
        .mockImplementationOnce(global.fetch as any) as any;
      const [result] = await post('<p>a</p>');

      expect(timer).toHaveBeenCalledTimes(1);
      expect(result.postId).toBe('16');
    });

    it('gives up when Telegram is not reached at all', async () => {
      await reachNobody();
      const err = await caught(post('<p>a</p>'));

      expect(err).toBeInstanceOf(BadBody);
      expect(err.message).toContain('could not be reached');
      expect(err.details[0].unconfirmed).toBeUndefined();
      expect(global.fetch).toHaveBeenCalledTimes(4);
    });

    it('tells why the bot may not post, without trying again', async () => {
      answer = () =>
        refused(403, 'Forbidden: bot is not a member of the channel chat');
      const err = await caught(post('<p>a</p>'));

      expect(err).toBeInstanceOf(BadBody);
      expect(err.message).toBe(
        'Telegram rejected the post: Forbidden: bot is not a member of the channel chat'
      );
      expect(sent).toHaveLength(1);
    });
  });

  describe('a connection that breaks', () => {
    // both sides know a key, that needs no certificate
    const shared = { ciphers: 'PSK', maxVersion: 'TLSv1.2' as const };
    const key = Buffer.alloc(32, 1);
    const agent = (refusal?: Error) =>
      new Agent({
        connect: {
          ...shared,
          pskCallback: () => ({ psk: key, identity: 'test' }),
          checkServerIdentity: () => refusal,
        } as any,
      });
    const telegram = async (end: (socket: Socket) => void) => {
      const requests: string[] = [];
      const server = createTlsServer(
        { ...shared, pskCallback: () => key },
        (socket) => {
          socket.on('error', () => undefined);
          socket.once('data', (data) => {
            requests.push(data.toString().split(' ')[0]);
            end((socket as any)._parent || socket);
          });
        }
      );
      return { requests, address: `https://127.0.0.1:${await listen(server)}` };
    };
    const ways: [string, (socket: Socket) => void][] = [
      ['closes', (socket) => socket.destroy()],
      ['resets', (socket) => socket.resetAndDestroy()],
    ];

    it.each(ways)(
      'is tried again when Telegram %s it during the handshake',
      async (_, end) => {
        const connections: number[] = [];
        const port = await listen(
          createTcpServer((socket) => {
            socket.on('error', () => undefined);
            socket.once('data', (hello) => {
              connections.push(hello[0]);
              end(socket);
            });
          })
        );
        reach(`https://127.0.0.1:${port}`);
        const err = await caught(post('<p>a</p>'));

        // 22 is a handshake, nothing else was sent
        expect(connections).toEqual([22, 22, 22, 22]);
        expect(err.message).toContain('could not be reached');
        expect(err.details[0].unconfirmed).toBeUndefined();
      }
    );

    it.each(ways)(
      'is not tried again when Telegram %s it after it got the request',
      async (_, end) => {
        const { requests, address } = await telegram(end);
        reach(address, agent());
        const err = await caught(post('<p>a</p>'));

        expect(requests).toEqual(['POST']);
        expect(err.message).toContain('may have already published');
        expect(err.details[0].unconfirmed).toBe(true);
      }
    );

    it('is tried again when the certificate is not the one of Telegram', async () => {
      const { requests, address } = await telegram((p) => p.destroy());
      reach(address, agent(new Error('Hostname does not match')));
      const err = await caught(post('<p>a</p>'));

      expect(requests).toEqual([]);
      expect(timer).toHaveBeenCalledTimes(3);
      expect(err.message).toContain('could not be reached');
    });

    it('is tried again when the address of Telegram is a private one', async () => {
      delete process.env.DISABLE_SSRF_PROTECTION;
      const { port } = server.address() as AddressInfo;
      reach(`http://127.0.0.1:${port}/bot`);
      const err = await caught(post('<p>a</p>'));

      expect(sent).toHaveLength(0);
      expect(timer).toHaveBeenCalledTimes(3);
      expect(err.message).toContain('could not be reached');
    });
  });

  // older workflows give the activity 10 minutes and start it again after them
  describe('the time a post has', () => {
    it('is over before it is sent once more', async () => {
      const goOn = clock();
      const timeout = jest.spyOn(AbortSignal, 'timeout');
      (timer as jest.Mock).mockImplementation(async (ms) => goOn(ms / 60_000));
      answer = () => {
        goOn(3);
        return refused(429, 'Too Many Requests: retry after 60', {
          retry_after: 60,
        });
      };
      const err = await caught(post('<p>a</p>'));

      expect(sent).toHaveLength(2);
      expect(err.message).toContain('retry after 60');
      const [first, second] = timeout.mock.calls.map(([ms]) => ms / 60_000);
      expect(first).toBeCloseTo(5, 1);
      expect(second).toBeCloseTo(4, 1);
    });

    it('is one for all of its messages', async () => {
      const goOn = clock();
      const timeout = jest.spyOn(AbortSignal, 'timeout');
      answer = (_, count) => {
        goOn(4.5);
        return taken(count === 1 ? [{ message_id: 16 }] : { message_id: 17 });
      };
      const [result] = await post(
        `<p>${'a'.repeat(1025)}</p>`,
        Array.from({ length: 12 }, (_, i) => onDisk(`${i}.jpg`, 10))
      );

      expect(sent.map((p) => p.method)).toEqual([
        'sendMediaGroup',
        'sendMediaGroup',
      ]);
      const [first, second] = timeout.mock.calls
        // without the ones for the sizes
        .filter(([ms]) => ms !== 30_000)
        .map(([ms]) => ms / 60_000);
      expect(first).toBeCloseTo(5, 1);
      expect(second).toBeCloseTo(3.5, 1);
      expect(result.note).toContain('the text');
    });

    it('starts with the size of the files', async () => {
      const goOn = clock();
      const mediaSize = jest
        .spyOn(provider as any, 'mediaSize')
        .mockImplementation(async () => {
          goOn(7);
          return 1000;
        });
      const timeout = jest.spyOn(AbortSignal, 'timeout');
      await post('<p>a</p>', [onStorage('a.jpg', 1000)]);

      expect(mediaSize).toHaveBeenCalledTimes(1);
      expect(timeout.mock.calls.map(([ms]) => Math.round(ms / 1000))).toEqual([
        30, 60,
      ]);
    });

    it('does not wait for a storage that says no size', async () => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      jest
        .spyOn(AbortSignal, 'timeout')
        .mockImplementation((ms) => timeout(ms === 30_000 ? 50 : ms));
      await post('<p>a</p>', [onStorage('a.jpg', 1000, { hangs: true })]);

      // Telegram may still get it
      expect(sent[0].params.photo).toBe('https://cdn.test/a.jpg');
    });

    it('ends when the storage does not hand the file out', async () => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      jest.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(50));
      jest.spyOn(provider as any, 'mediaSize').mockResolvedValue(6 * MB);
      const err = await caught(
        post('<p>a</p>', [onStorage('a.jpg', 6 * MB, { hangs: true })])
      );

      expect(err).toBeInstanceOf(BadBody);
      expect(err.message).toContain('could not read the media');
      expect(err.details[0].unconfirmed).toBeUndefined();
      expect(sent).toHaveLength(0);
    });
  });

  describe('sendNotification', () => {
    it('sends the text as it is, without a link preview', async () => {
      const timeout = jest.spyOn(AbortSignal, 'timeout');
      await provider.sendNotification(CHANNEL, 'Kanal <b> & https://a.test');

      expect(sent).toEqual([
        {
          method: 'sendMessage',
          params: {
            chat_id: CHANNEL,
            text: 'Kanal <b> & https://a.test',
            link_preview_options: { is_disabled: true },
          },
          files: {},
        },
      ]);
      expect(timeout).toHaveBeenCalledWith(15000);
    });

    it.each([
      [400, 'Bad Request: chat not found'],
      [401, 'Unauthorized'],
      [403, 'Forbidden: bot was kicked from the channel chat'],
      [429, 'Too Many Requests: retry after 3'],
    ])('throws the reason of a refusal (%s)', async (status, description) => {
      answer = () => refused(status, description, { retry_after: 3 });
      const err = await caught(provider.sendNotification(CHANNEL, 'a'));

      expect(err).not.toBeInstanceOf(UnknownOutcome);
      expect(err.message).toBe(description);
      expect(JSON.stringify(err.details)).toContain(description);
      expect(sent).toHaveLength(1);
      expect(timer).not.toHaveBeenCalled();
    });

    it('was surely not sent when Telegram is not reached', async () => {
      await reachNobody();
      const err = await caught(provider.sendNotification(CHANNEL, 'a'));

      expect(err).not.toBeInstanceOf(UnknownOutcome);
      expect(err.message).toContain('could not be reached');
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['the connection breaks', { drops: true }],
      ['a gateway answers', { status: 502, text: 'Bad Gateway' }],
      ['the answer is not readable', { text: '<html>' }],
    ])('has an unknown outcome when %s', async (_, said) => {
      answer = () => said;

      expect(
        await caught(provider.sendNotification(CHANNEL, 'a'))
      ).toBeInstanceOf(UnknownOutcome);
      expect(sent).toHaveLength(1);
    });

    it('has an unknown outcome when no answer comes in time', async () => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      jest.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(50));
      answer = () => ({ hangs: true });

      expect(
        await caught(provider.sendNotification(CHANNEL, 'a'))
      ).toBeInstanceOf(UnknownOutcome);
    });

    it('does not ask Telegram without a token', async () => {
      delete process.env.TELEGRAM_TOKEN;
      const err = await caught(provider.sendNotification(CHANNEL, 'a'));

      expect(err).not.toBeInstanceOf(UnknownOutcome);
      expect(err.message).toBe('TELEGRAM_TOKEN is not set on the server');
      // Telegram did not reject anything
      expect((await caught(post('<p>a</p>'))).message).toBe(err.message);
      expect(global.fetch).not.toHaveBeenCalled();
    });
  });

  describe('the token of the bot', () => {
    let logged: string;

    beforeEach(() => {
      logged = '';
      for (const level of ['log', 'info', 'warn', 'error'] as const) {
        jest.spyOn(console, level).mockImplementation((...args) => {
          logged += args.map((p) => inspect(p, { depth: 20 })).join(' ');
        });
      }
    });

    // like the errors of a client that keeps its request
    const telling = (cause?: object) => {
      const url = `https://api.telegram.org/bot${TOKEN}/sendMessage`;
      return Object.assign(new TypeError(`fetch failed ${url}`), {
        options: { url },
        response: { request: { uri: { href: url } } },
        cause: Object.assign(new Error(url), { url }, cause),
      });
    };
    const expectNoToken = (value: any) => {
      const text = `${inspect(value, {
        depth: 20,
        showHidden: true,
      })}${JSON.stringify(value)}${value?.stack}${logged}`;
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain('SECRET');
    };

    it.each([
      ['an unknown outcome', undefined],
      ['no connection', { syscall: 'connect' }],
    ])('is in no error of a message with %s', async (_, cause) => {
      global.fetch = jest.fn(async () => {
        throw telling(cause);
      }) as any;

      expectNoToken(await caught(provider.sendNotification(CHANNEL, 'a')));
      expectNoToken(await caught(post('<p>a</p>')));
      expectNoToken(await caught(provider.getBotLinks()));
    });

    const connect = () => {
      redis.set('telegramPair:word', CHANNEL);
      return provider.authenticate({ code: '', codeVerifier: 'word' });
    };
    const chat = {
      id: Number(CHANNEL),
      title: 'Paketler',
      photo: { big_file_id: 'big' },
      invite_link: 'https://t.me/+private',
    };
    const channel = () => {
      answer = (method) =>
        method === 'getChat'
          ? taken(chat)
          : taken({ file_path: 'photos/file_1.jpg' });
    };

    it('does not leave with the photo of a channel', async () => {
      channel();
      photo = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]);
      const auth = await connect();

      expect(auth).toMatchObject({
        id: CHANNEL,
        name: 'Paketler',
        accessToken: CHANNEL,
        picture: `data:image/jpeg;base64,${photo.toString('base64')}`,
      });
      expect(global.fetch).toHaveBeenCalledWith(
        `https://api.telegram.org/file/bot${TOKEN}/photos/file_1.jpg`,
        expect.anything()
      );
      expectNoToken(auth);
    });

    it('connects a channel whose photo cannot be read', async () => {
      channel();
      const auth = await connect();

      expect(auth).toMatchObject({ id: CHANNEL, picture: '' });
      expectNoToken(auth);
    });

    it('keeps the invite link of a private channel out of the logs', async () => {
      channel();
      await connect();

      expect(logged).not.toContain('t.me/+private');
    });

    it('is in no error of a refused connect', async () => {
      answer = () => refused(400, 'Bad Request: chat not found');
      const err = await caught(connect());

      expect(err.message).toBe('Bad Request: chat not found');
      expectNoToken(err);
    });

    it('is not logged when the rights of the bot cannot be read', async () => {
      global.fetch = jest.fn(async () => {
        throw telling();
      }) as any;

      expect(await provider.botIsAdmin(1, 2)).toBe(false);
      expect(logged).toContain('Error checking bot privileges');
      expectNoToken('');
    });
  });

  describe('connecting a channel', () => {
    it('pairs the chat that posted the word and cleans up', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      answer = (method) =>
        taken(
          {
            getUpdates: [
              {
                update_id: 5,
                channel_post: {
                  message_id: 9,
                  text: '/connect word',
                  chat: { id: Number(CHANNEL) },
                },
              },
            ],
            getMe: { id: 77, username: 'paket_bot' },
            getChatMember: {
              status: 'administrator',
              can_delete_messages: true,
            },
            sendMessage: { message_id: 10 },
          }[method] ?? true
        );
      const paired = await provider.getBotId({ word: 'word' });
      await jest.advanceTimersByTimeAsync(10000);
      jest.useRealTimers();
      await new Promise((done) => setTimeout(done, 50));

      expect(paired).toEqual({ chatId: Number(CHANNEL) });
      expect(sent.map((p) => [p.method, p.params.message_id])).toEqual([
        ['getUpdates', undefined],
        ['getMe', undefined],
        ['getChatMember', undefined],
        ['deleteMessage', 9],
        ['sendMessage', undefined],
        ['deleteMessage', 10],
      ]);
      expect(sent[0].params.allowed_updates).toEqual([
        'message',
        'channel_post',
      ]);
    });

    it('is not broken by a bot that may not write', async () => {
      const unhandled = jest.fn();
      process.on('unhandledRejection', unhandled);
      redis.set('telegramPair:word', CHANNEL);
      redis.set(`telegramPairMessage:word:${CHANNEL}`, '9');
      answer = (method) =>
        method === 'getUpdates'
          ? taken([])
          : method === 'getMe'
          ? taken({ id: 77 })
          : method === 'getChatMember'
          ? taken({ status: 'member' })
          : refused(403, 'Forbidden');

      expect(await provider.getBotId({ word: 'word' })).toEqual({
        chatId: Number(CHANNEL),
      });
      await new Promise((done) => setTimeout(done, 50));
      process.off('unhandledRejection', unhandled);

      expect(sent[sent.length - 1].method).toBe('sendMessage');
      expect(unhandled).not.toHaveBeenCalled();
    });
  });
});
