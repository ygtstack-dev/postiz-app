import { createHash, randomBytes } from 'crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import * as fsPromises from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { ChunkedUpload } from '@gitroom/nestjs-libraries/upload/chunked.upload';
import { LocalStorage } from '@gitroom/nestjs-libraries/upload/local.storage';

jest.mock(
  'file-type',
  () => ({
    fileTypeFromBuffer: async (bytes: Buffer) =>
      bytes.subarray(4, 8).toString() === 'ftyp'
        ? { mime: 'video/mp4', ext: 'mp4' }
        : bytes.subarray(0, 4).toString() === 'GIF8'
        ? { mime: 'image/gif', ext: 'gif' }
        : bytes.subarray(0, 4).toString() === '%PDF'
        ? { mime: 'application/pdf', ext: 'pdf' }
        : undefined,
  }),
  { virtual: true }
);

const mockStatfs = jest.fn();
jest.mock('fs/promises', () => {
  const actual = jest.requireActual('fs/promises');
  return {
    ...actual,
    statfs: (path: string) => mockStatfs(path) ?? actual.statfs(path),
  };
});

const mockTimer = jest.fn();
jest.mock('@gitroom/helpers/utils/timer', () => ({
  timer: (ms: number) => mockTimer(ms),
}));

const MB = 1024 * 1024;
const HOUR = 60 * 60 * 1000;
const sha256 = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
const video = (size: number) => {
  const bytes = randomBytes(size);
  bytes.write('ftyp', 4);
  return bytes;
};

describe('ChunkedUpload', () => {
  const env = {
    FRONTEND_URL: process.env.FRONTEND_URL,
    MAX_UPLOAD_SIZE_MB: process.env.MAX_UPLOAD_SIZE_MB,
  };
  let uploads: string;
  let upload: ChunkedUpload;
  let file: Buffer;
  const save = jest.fn();

  const staged = () =>
    existsSync(join(uploads, '.chunks'))
      ? readdirSync(join(uploads, '.chunks'))
      : [];
  const library = (directory = ''): string[] =>
    readdirSync(join(uploads, directory), { withFileTypes: true }).flatMap(
      (entry) =>
        entry.isDirectory()
          ? library(join(directory, entry.name))
          : entry.name.endsWith('.mp4')
          ? [join(directory, entry.name)]
          : []
    );
  const parts = (bytes: Buffer, partSize: number) =>
    Array.from({ length: Math.ceil(bytes.length / partSize) }, (_, i) =>
      bytes.subarray(i * partSize, (i + 1) * partSize)
    );
  const send = (id: string, part: number, bytes: Buffer, org = 'org-a') =>
    upload.writePart(org, id, part, sha256(bytes), Readable.from([bytes]));
  const status = async (promise: Promise<unknown>) =>
    promise.then(
      () => 'accepted',
      (err) => err.getStatus?.() ?? err
    );

  beforeEach(() => {
    process.env.FRONTEND_URL = 'https://app.example';
    delete process.env.MAX_UPLOAD_SIZE_MB;
    uploads = mkdtempSync(join(tmpdir(), 'chunked-upload-'));
    upload = new ChunkedUpload(new LocalStorage(uploads), uploads);
    file = video(20 * MB);
    mockStatfs.mockReset();
    mockTimer.mockReset().mockReturnValue(new Promise(() => {}));
    save.mockReset().mockImplementation(async (uploaded: any) => ({
      id: 'media-1',
      ...uploaded,
    }));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env.FRONTEND_URL = env.FRONTEND_URL;
    if (env.MAX_UPLOAD_SIZE_MB === undefined) {
      delete process.env.MAX_UPLOAD_SIZE_MB;
    } else {
      process.env.MAX_UPLOAD_SIZE_MB = env.MAX_UPLOAD_SIZE_MB;
    }
    rmSync(uploads, { recursive: true, force: true });
  });

  it('puts parts sent in any order together into the same file', async () => {
    const {
      id,
      partSize,
      parts: count,
    } = await upload.create('org-a', {
      size: file.length,
      name: '../../Bölüm 1.mp4',
    });
    const pieces = parts(file, partSize);
    expect(count).toBe(pieces.length);

    for (const part of [3, 1, 2]) {
      await send(id, part, pieces[part - 1]);
    }
    const media: any = await upload.complete('org-a', id, sha256(file), save);

    expect(media).toMatchObject({
      id: 'media-1',
      sha256: sha256(file),
      size: file.length,
    });
    const [stored] = library();
    expect(media.path).toBe(`https://app.example/uploads/${stored}`);
    expect(stored).toMatch(/^\d{4}\/\d{2}\/\d{2}\/[0-9a-f]+\.mp4$/);
    expect(sha256(readFileSync(join(uploads, stored)))).toBe(sha256(file));
    expect(save.mock.calls[0][1]).toBe('.._.._Bölüm 1.mp4');
    const storage = new LocalStorage(uploads);
    expect(storage.isStoredUrl(media.path)).toBe(true);
    expect(await storage.fileSize(media.path)).toBe(file.length);
    expect(staged()).toEqual([]);
  });

  it('keeps the file whole when a part arrives twice, also at the same time', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    const pieces = parts(file, partSize);

    await send(id, 1, pieces[0]);
    await send(id, 1, pieces[0]);
    await Promise.all([send(id, 2, pieces[1]), send(id, 2, pieces[1])]);
    await send(id, 3, pieces[2]);
    await upload.complete('org-a', id, undefined, save);

    expect(sha256(readFileSync(join(uploads, library()[0])))).toBe(
      sha256(file)
    );
  });

  it('refuses to finish with a part missing, names it and goes on once it is sent', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    const pieces = parts(file, partSize);
    await send(id, 1, pieces[0]);
    await send(id, 3, pieces[2]);

    await expect(
      upload.complete('org-a', id, undefined, save)
    ).rejects.toMatchObject({
      status: 400,
      response: { message: expect.stringContaining('2'), missing: [2] },
    });
    expect(save).not.toHaveBeenCalled();
    expect(library()).toEqual([]);
    expect(await upload.status('org-a', id)).toMatchObject({
      received: [1, 3],
      missing: [2],
    });

    await send(id, 2, pieces[1]);
    await upload.complete('org-a', id, undefined, save);
    expect(library()).toHaveLength(1);
  });

  it('answers 404 to the upload of another organization', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    const pieces = parts(file, partSize);
    await send(id, 1, pieces[0]);

    expect(await status(send(id, 2, pieces[1], 'org-b'))).toBe(404);
    expect(await status(upload.status('org-b', id))).toBe(404);
    expect(await status(upload.complete('org-b', id, undefined, save))).toBe(
      404
    );
    expect(await status(upload.abort('org-b', id))).toBe(404);
    expect(await upload.status('org-a', id)).toMatchObject({ received: [1] });
  });

  it('answers 404 to an id that is not one of its own', async () => {
    writeFileSync(join(uploads, 'secret'), 'not a part');
    await ioRedis.set(
      'chunked-upload:../secret',
      JSON.stringify({ org: 'org-a', size: 10, partSize: 8 * MB, parts: 1 })
    );

    expect(await status(send('../secret', 1, randomBytes(10)))).toBe(404);
    expect(await status(upload.abort('org-a', '../secret'))).toBe(404);
    expect(readFileSync(join(uploads, 'secret')).toString()).toBe('not a part');
  });

  it('refuses a part with other bytes than its SHA-256, size or number', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    const [first] = parts(file, partSize);

    expect(
      await status(
        upload.writePart(
          'org-a',
          id,
          1,
          sha256(randomBytes(8)),
          Readable.from([first])
        )
      )
    ).toBe(400);
    expect(await status(send(id, 1, first.subarray(0, 100)))).toBe(400);
    expect(
      await status(send(id, 1, Buffer.concat([first, randomBytes(1)])))
    ).toBe(400);
    expect(await status(send(id, 0, first))).toBe(400);
    expect(await status(send(id, 4, first))).toBe(400);
    expect(await upload.status('org-a', id)).toMatchObject({ received: [] });
  });

  it('reads a part that is a little too long to its end, so the answer arrives', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    const last = parts(file, partSize)[2];
    const chunks = (count: number) =>
      Readable.from(
        (function* () {
          yield last;
          for (let i = 0; i < count; i++) {
            yield randomBytes(MB);
          }
        })()
      );
    const little = chunks(3);
    const endless = chunks(100);

    expect(
      await status(upload.writePart('org-a', id, 3, sha256(last), little))
    ).toBe(400);
    expect(little.readableEnded).toBe(true);
    expect(
      await status(upload.writePart('org-a', id, 3, sha256(last), endless))
    ).toBe(400);
    expect(endless.readableEnded).toBe(false);
  });

  it('does not take a part whose connection broke', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    const [first] = parts(file, partSize);
    const broken = Readable.from(
      (async function* () {
        yield first.subarray(0, MB);
        throw new Error('aborted');
      })()
    );

    await expect(
      upload.writePart('org-a', id, 1, sha256(first), broken)
    ).rejects.toThrow();
    expect(await upload.status('org-a', id)).toMatchObject({
      missing: [1, 2, 3],
    });

    await send(id, 1, first);
    expect(await upload.status('org-a', id)).toMatchObject({ received: [1] });
  });

  it('finds a part damaged after it arrived and asks only for that part', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    const pieces = parts(file, partSize);
    for (const [i, piece] of pieces.entries()) {
      await send(id, i + 1, piece);
    }
    const handle = await fsPromises.open(join(uploads, '.chunks', id), 'r+');
    await handle.write(Buffer.from('damage'), 0, 6, partSize + 10);
    await handle.close();

    await expect(
      upload.complete('org-a', id, undefined, save)
    ).rejects.toMatchObject({ status: 400, response: { missing: [2] } });
    expect(save).not.toHaveBeenCalled();

    await send(id, 2, pieces[1]);
    const media: any = await upload.complete('org-a', id, undefined, save);
    expect(media.sha256).toBe(sha256(file));
  });

  it('drops the upload when the whole file is not the one the sender has', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    for (const [i, piece] of parts(file, partSize).entries()) {
      await send(id, i + 1, piece);
    }

    expect(
      await status(upload.complete('org-a', id, sha256(randomBytes(8)), save))
    ).toBe(400);
    expect(save).not.toHaveBeenCalled();
    expect(library()).toEqual([]);
    expect(staged()).toEqual([]);
  });

  it('keeps a file of an unsupported type out of the library', async () => {
    const page = Buffer.from('<html></html>');
    const { id } = await upload.create('org-a', { size: page.length });
    await send(id, 1, page);

    expect(await status(upload.complete('org-a', id, undefined, save))).toBe(
      400
    );
    expect(save).not.toHaveBeenCalled();
    expect(staged()).toEqual([]);
  });

  it.each([
    ['a document', '%PDF', 1024],
    ['a picture over 10 MB', 'GIF8', 10 * MB + 1],
  ])('keeps %s out of the library', async (_name, start, size) => {
    const page = Buffer.alloc(size);
    page.write(start);
    const { id, partSize } = await upload.create('org-a', { size });
    for (const [i, piece] of parts(page, partSize).entries()) {
      await send(id, i + 1, piece);
    }

    expect(await status(upload.complete('org-a', id, undefined, save))).toBe(
      400
    );
    expect(save).not.toHaveBeenCalled();
    expect(staged()).toEqual([]);
  });

  it('takes a picture of 10 MB', async () => {
    const picture = Buffer.alloc(10 * MB);
    picture.write('GIF8');
    const { id, partSize } = await upload.create('org-a', {
      size: picture.length,
    });
    for (const [i, piece] of parts(picture, partSize).entries()) {
      await send(id, i + 1, piece);
    }

    expect(await status(upload.complete('org-a', id, undefined, save))).toBe(
      'accepted'
    );
  });

  it('takes files up to the one limit of the instance', async () => {
    expect(await status(upload.create('org-a', { size: 5 * 1024 * MB }))).toBe(
      'accepted'
    );
    expect(
      await status(upload.create('org-a', { size: 5 * 1024 * MB + 1 }))
    ).toBe(400);

    process.env.MAX_UPLOAD_SIZE_MB = '10';
    expect(await status(upload.create('org-a', { size: 10 * MB }))).toBe(
      'accepted'
    );
    expect(await status(upload.create('org-a', { size: 10 * MB + 1 }))).toBe(
      400
    );
  });

  it('counts the uploads that are still coming before it takes another one', async () => {
    mockStatfs.mockResolvedValue({ bavail: 8 * 1024, bsize: MB });

    expect(await status(upload.create('org-a', { size: 2 * 1024 * MB }))).toBe(
      'accepted'
    );
    expect(await status(upload.create('org-a', { size: 2 * 1024 * MB }))).toBe(
      507
    );
    expect(staged()).toHaveLength(1);
  });

  it('lets an organization have 50 unfinished uploads', async () => {
    const { id } = await upload.create('org-a', { size: MB });
    const opened = await Promise.all(
      Array.from({ length: 50 }, () =>
        status(upload.create('org-a', { size: MB }))
      )
    );

    expect(opened.filter((answer) => answer === 'accepted')).toHaveLength(49);
    expect(opened.filter((answer) => answer === 429)).toHaveLength(1);
    expect(await status(upload.create('org-b', { size: MB }))).toBe('accepted');

    await upload.abort('org-a', id);
    expect(await status(upload.create('org-a', { size: MB }))).toBe('accepted');
  });

  it('leaves a part of the free space to the other organizations', async () => {
    const GB = 1024 * MB;
    const open = (org: string) => status(upload.create(org, { size: 4 * GB }));
    mockStatfs.mockResolvedValue({ bavail: 25 * 1024, bsize: MB });

    expect(await open('org-a')).toBe('accepted');
    expect(await open('org-a')).toBe('accepted');
    expect(await open('org-a')).toBe('accepted');
    expect(await open('org-a')).toBe(429);
    expect(await open('org-b')).toBe('accepted');
  });

  it('counts an upload that is opened at the same moment too', async () => {
    mockStatfs.mockResolvedValue({ bavail: 8 * 1024, bsize: MB });

    const answers = await Promise.all(
      [1, 2, 3].map(() =>
        status(upload.create('org-a', { size: 2 * 1024 * MB }))
      )
    );

    expect(answers.sort()).toEqual([507, 507, 'accepted']);
    expect(staged()).toHaveLength(1);
  });

  it('saves one media however often the end is asked for', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    const pieces = parts(file, partSize);
    for (const [i, piece] of pieces.entries()) {
      await send(id, i + 1, piece);
    }

    const answers = await Promise.all([
      upload.complete('org-a', id, undefined, save),
      upload.complete('org-a', id, undefined, save),
    ]);
    const later = await upload.complete('org-a', id, undefined, save);

    expect(save).toHaveBeenCalledTimes(1);
    expect(answers[1]).toEqual(answers[0]);
    expect(later).toEqual(answers[0]);
    expect(await status(send(id, 1, pieces[0]))).toBe(400);
    expect(await upload.status('org-a', id)).toMatchObject({ missing: [] });
  });

  it('stops a copy of a part that is still arriving before it verifies the file', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    const pieces = parts(file, partSize);
    const stuck = new Readable({ read() {} });
    stuck.push(pieces[0].subarray(0, MB));
    const copy = status(
      upload.writePart('org-a', id, 1, sha256(pieces[0]), stuck)
    );
    await new Promise((resolve) => setImmediate(resolve));
    for (const [i, piece] of pieces.entries()) {
      await send(id, i + 1, piece);
    }

    const media: any = await upload.complete('org-a', id, sha256(file), save);

    expect(media.sha256).toBe(sha256(file));
    expect(stuck.destroyed).toBe(true);
    expect(await copy).not.toBe('accepted');
  });

  it.each([0, 1, 2, 3, 4, 5, 6, 8, 10])(
    'never saves other bytes than it verified, %i steps after a late part',
    async (steps) => {
      const small = video(9 * MB);
      const { id, partSize } = await upload.create('org-a', {
        size: small.length,
      });
      const pieces = parts(small, partSize);
      for (const [i, piece] of pieces.entries()) {
        await send(id, i + 1, piece);
      }

      const other = video(partSize);
      const body = new Readable({ read() {} });
      const late = status(
        upload.writePart('org-a', id, 1, sha256(other), body)
      );
      for (let i = 0; i < steps; i++) {
        await Promise.resolve();
      }
      const media: any = await upload
        .complete('org-a', id, undefined, save)
        .catch(() => null);
      body.push(other);
      body.push(null);
      await late;

      const [stored] = library();
      expect(stored ? sha256(readFileSync(join(uploads, stored))) : null).toBe(
        media?.sha256 ?? null
      );
    }
  );

  it('leaves a part that is still arriving alone when others are missing', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    const [first] = parts(file, partSize);
    const slow = new Readable({ read() {} });
    slow.push(first.subarray(0, MB));
    const arriving = status(
      upload.writePart('org-a', id, 1, sha256(first), slow)
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(await status(upload.complete('org-a', id, undefined, save))).toBe(
      400
    );
    slow.push(first.subarray(MB));
    slow.push(null);

    expect(await arriving).toBe('accepted');
  });

  it('answers before the proxy gives up and the next call gets the result', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    for (const [i, piece] of parts(file, partSize).entries()) {
      await send(id, i + 1, piece);
    }
    let saved: () => void = () => {};
    save.mockImplementation(async (uploaded: any) => {
      await new Promise<void>((resolve) => (saved = resolve));
      return { id: 'media-1', ...uploaded };
    });

    mockTimer.mockReturnValueOnce(Promise.resolve());
    expect(await upload.complete('org-a', id, undefined, save)).toBeNull();
    expect(await status(send(id, 1, parts(file, partSize)[0]))).toBe(409);

    const finished = upload.complete('org-a', id, undefined, save);
    while (!save.mock.calls.length) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    saved();

    expect(await finished).toMatchObject({ id: 'media-1' });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('tells the next call why the file was refused after it stopped waiting', async () => {
    const page = Buffer.from('<html></html>');
    const { id } = await upload.create('org-a', { size: page.length });
    await send(id, 1, page);

    mockTimer.mockReturnValueOnce(Promise.resolve());
    expect(await upload.complete('org-a', id, undefined, save)).toBeNull();
    while (staged().length) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(await status(upload.complete('org-b', id, undefined, save))).toBe(
      404
    );
    await expect(
      upload.complete('org-a', id, undefined, save)
    ).rejects.toMatchObject({
      status: 400,
      message: 'Unsupported file type.',
    });
  });

  it('takes a damaged part again without being asked for the result first', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    const pieces = parts(file, partSize);
    for (const [i, piece] of pieces.entries()) {
      await send(id, i + 1, piece);
    }
    const path = join(uploads, '.chunks', id);
    const bytes = readFileSync(path);
    bytes[partSize + 5] ^= 1;
    writeFileSync(path, bytes);

    mockTimer.mockReturnValueOnce(Promise.resolve());
    expect(await upload.complete('org-a', id, undefined, save)).toBeNull();
    while (!(await upload.status('org-a', id)).missing.length) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(await status(send(id, 2, pieces[1]))).toBe('accepted');
    expect(
      await upload.complete('org-a', id, sha256(file), save)
    ).toMatchObject({ id: 'media-1' });
  });

  it('answers with the media when only its result could not be remembered', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    for (const [i, piece] of parts(file, partSize).entries()) {
      await send(id, i + 1, piece);
    }
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest
      .spyOn(ioRedis, 'set')
      .mockRejectedValueOnce(new Error('redis is down'));

    expect(await upload.complete('org-a', id, undefined, save)).toMatchObject({
      id: 'media-1',
      sha256: sha256(file),
    });
    expect(library()).toHaveLength(1);
  });

  it('can finish again when the media could not be saved', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    for (const [i, piece] of parts(file, partSize).entries()) {
      await send(id, i + 1, piece);
    }
    save.mockRejectedValueOnce(new Error('database is down'));

    await expect(upload.complete('org-a', id, undefined, save)).rejects.toThrow(
      'database is down'
    );
    expect(library()).toEqual([]);

    await upload.complete('org-a', id, undefined, save);
    expect(library()).toHaveLength(1);
  });

  it('answers 404 when the server stopped after the file left for the library', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    for (const [i, bytes] of parts(file, partSize).entries()) {
      await send(id, i + 1, bytes);
    }
    rmSync(join(uploads, '.chunks', id));

    expect(await status(upload.complete('org-a', id, undefined, save))).toBe(
      404
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('removes an upload nobody went on with for a day and keeps the others', async () => {
    const old = await upload.create('org-a', { size: file.length });
    const recent = await upload.create('org-a', { size: file.length });
    const age = (id: string, hours: number) => {
      const at = new Date(Date.now() - hours * HOUR);
      utimesSync(join(uploads, '.chunks', id), at, at);
    };
    age(old.id, 25);
    age(recent.id, 23);

    await upload.removeStale();

    expect(staged()).toEqual([recent.id]);
    expect(await status(upload.status('org-a', old.id))).toBe(404);
  });

  it('removes the parts of an upload its sender gave up', async () => {
    const { id, partSize } = await upload.create('org-a', {
      size: file.length,
    });
    await send(id, 1, parts(file, partSize)[0]);

    await upload.abort('org-a', id);

    expect(staged()).toEqual([]);
    expect(await status(upload.status('org-a', id))).toBe(404);
  });
});
