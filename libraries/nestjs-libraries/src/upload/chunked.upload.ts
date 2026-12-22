import { BadRequestException, HttpException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { createReadStream, createWriteStream } from 'fs';
import {
  mkdir,
  open,
  readdir,
  stat,
  statfs,
  truncate,
  unlink,
  writeFile,
} from 'fs/promises';
import { join } from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { timer } from '@gitroom/helpers/utils/timer';
import {
  maxUploadSize,
  UPLOAD_PART_SIZE,
} from '@gitroom/helpers/utils/max.upload.size';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { LocalStorage } from '@gitroom/nestjs-libraries/upload/local.storage';
import { UploadedStream } from '@gitroom/nestjs-libraries/upload/upload.interface';
import {
  getMaxSize,
  UPLOAD_ALLOWED_MIME,
} from '@gitroom/nestjs-libraries/upload/custom.upload.validation';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { fileTypeFromBuffer } = require('file-type');

export const CHUNKS_DIRECTORY = '.chunks';

const MB = 1024 * 1024;
export const KEEP_FREE = 5 * 1024 * MB;
const EXPIRE_SECONDS = 24 * 60 * 60;
const MAX_OPEN_UPLOADS = 50;
// of the free disk space, for the unfinished uploads of one organization
const MAX_SHARE = 3 / 4;
const COMPLETE_WAIT = 40 * 1000;

type Session = {
  org: string;
  size: number;
  partSize: number;
  parts: number;
  name?: string;
};

type SavedUpload = { sha256: string; size: number };

type SaveUpload = (
  uploaded: UploadedStream,
  originalName?: string
) => Promise<object>;

type Writer = { stop: AbortController; stopped: Promise<unknown> };

// These hold within the one backend process that takes the parts
const writers = new Map<string, Set<Writer>>();
const verifying = new Map<string, Promise<SavedUpload>>();
const refused = new Map<string, { org: string; err: unknown }>();
let reserving: Promise<unknown> = Promise.resolve();

const sessionKey = (id: string) => `chunked-upload:${id}`;
const partsKey = (id: string) => `chunked-upload:${id}:parts`;
const resultKey = (id: string) => `chunked-upload:${id}:result`;

export class ChunkedUpload {
  constructor(private storage: LocalStorage, private uploadDirectory: string) {}

  async create(org: string, { size, name }: { size: number; name?: string }) {
    if (size > maxUploadSize()) {
      throw new BadRequestException(
        `File is too large. The limit is ${Math.floor(
          maxUploadSize() / MB
        )} MB.`
      );
    }

    await mkdir(this.stagingPath(), { recursive: true });
    await this.removeStale();

    const id = randomBytes(16).toString('hex');
    const session: Session = {
      org,
      size,
      partSize: UPLOAD_PART_SIZE,
      parts: Math.ceil(size / UPLOAD_PART_SIZE),
      ...(name ? { name } : {}),
    };
    const reserved = reserving.then(() => this.reserve(id, session));
    reserving = reserved.catch(() => {});
    await reserved;

    return { id, size, partSize: session.partSize, parts: session.parts };
  }

  async status(org: string, id: string) {
    const session = await this.session(org, id);
    const stored = await ioRedis.hgetall(partsKey(id));
    const missing = this.missingParts(session, stored);
    return {
      id,
      size: session.size,
      partSize: session.partSize,
      parts: session.parts,
      received: this.partNumbers(session).filter(
        (part) => !missing.includes(part)
      ),
      missing,
    };
  }

  async writePart(
    org: string,
    id: string,
    part: number,
    sha256: string,
    body: Readable
  ) {
    const session = await this.session(org, id);
    if (!Number.isInteger(part) || part < 1 || part > session.parts) {
      throw new BadRequestException(
        `This upload has the parts 1 to ${session.parts}.`
      );
    }
    if (await ioRedis.get(resultKey(id))) {
      throw new BadRequestException('This upload is already complete.');
    }
    if (verifying.has(id)) {
      throw this.beingVerified();
    }

    if (body.readableEnded) {
      throw new HttpException(
        'Send the bytes of the part as application/octet-stream.',
        415
      );
    }

    const expected = sha256.toLowerCase();
    if ((await ioRedis.hget(partsKey(id), String(part))) === expected) {
      body.resume();
      return { part, sha256: expected };
    }
    await ioRedis.hdel(partsKey(id), String(part));
    // no await from here until the writer is known to the verification
    if (verifying.has(id)) {
      throw this.beingVerified();
    }

    const start = (part - 1) * session.partSize;
    const size = Math.min(session.partSize, session.size - start);
    const hash = createHash('sha256');
    let received = 0;
    const measure = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > size) {
          // read on without keeping it: ending the pipeline closes the
          // connection before the sender gets the answer
          return callback(
            received > size + session.partSize
              ? new BadRequestException(`Part ${part} has to be ${size} bytes.`)
              : null
          );
        }
        hash.update(chunk);
        callback(null, chunk);
      },
    });

    const stop = new AbortController();
    const written = pipeline(
      body,
      measure,
      createWriteStream(this.stagingPath(id), { flags: 'r+', start }),
      { signal: stop.signal }
    );
    const writer = { stop, stopped: written.catch(() => {}) };
    writers.set(id, (writers.get(id) || new Set<Writer>()).add(writer));
    try {
      await written;
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        throw this.notFound();
      }
      throw err;
    } finally {
      writers.get(id)?.delete(writer);
      if (!writers.get(id)?.size) {
        writers.delete(id);
      }
    }

    if (received !== size) {
      throw new BadRequestException(
        `Part ${part} has to be ${size} bytes, ${received} arrived.`
      );
    }
    if (hash.digest('hex') !== expected) {
      throw new BadRequestException(
        `The SHA-256 of part ${part} does not match its bytes, send it again.`
      );
    }

    refused.delete(id);
    await ioRedis.hset(partsKey(id), String(part), expected);
    await ioRedis.expire(partsKey(id), EXPIRE_SECONDS);
    await ioRedis.expire(sessionKey(id), EXPIRE_SECONDS);
    return { part, sha256: expected };
  }

  // null while the file is still being verified: ask again for the result
  async complete(
    org: string,
    id: string,
    sha256: string | undefined,
    save: SaveUpload
  ): Promise<SavedUpload | null> {
    const refusal = refused.get(id);
    if (refusal?.org === org) {
      refused.delete(id);
      throw refusal.err;
    }

    const session = await this.session(org, id);
    const result = await ioRedis.get(resultKey(id));
    if (result) {
      return JSON.parse(result);
    }

    let work = verifying.get(id);
    if (!work) {
      work = this.verify(id, session, sha256?.toLowerCase(), save).catch(
        (err) => {
          throw err?.code === 'ENOENT' ? this.notFound() : err;
        }
      );
      verifying.set(id, work);
      work.then(
        () => verifying.delete(id),
        (err) => {
          verifying.delete(id);
          refused.set(id, { org, err });
        }
      );
    }

    try {
      return await Promise.race([
        work,
        timer(COMPLETE_WAIT).then((): null => null),
      ]);
    } catch (err) {
      refused.delete(id);
      throw err;
    }
  }

  async abort(org: string, id: string) {
    await this.session(org, id);
    if (verifying.has(id)) {
      throw this.beingVerified();
    }
    await this.remove(id);
  }

  async removeStale() {
    const names = await readdir(this.stagingPath()).catch((): string[] => []);
    for (const name of names) {
      const file = await stat(this.stagingPath(name)).catch(
        (): undefined => undefined
      );
      if (file && Date.now() - file.mtimeMs > EXPIRE_SECONDS * 1000) {
        await this.remove(name);
      }
    }
  }

  private async verify(
    id: string,
    session: Session,
    expected: string | undefined,
    save: SaveUpload
  ): Promise<SavedUpload> {
    const stored = await ioRedis.hgetall(partsKey(id));
    const missing = this.missingParts(session, stored);
    if (missing.length) {
      throw this.incomplete('missing', missing);
    }

    const copies = [...(writers.get(id) || [])];
    copies.forEach(({ stop }) => stop.abort());
    await Promise.all(copies.map(({ stopped }) => stopped));

    const { sha256, damaged } = await this.readBack(id, session, stored);
    if (damaged.length) {
      await ioRedis.hdel(partsKey(id), ...damaged.map(String));
      throw this.incomplete('damaged', damaged);
    }
    if (expected && sha256 !== expected) {
      await this.remove(id);
      throw new BadRequestException(
        `The SHA-256 of the file is ${sha256}, not the expected one. Upload the file again.`
      );
    }

    const type = await this.fileType(id);
    if (!type || !UPLOAD_ALLOWED_MIME.has(type.mime)) {
      await this.remove(id);
      throw new BadRequestException('Unsupported file type.');
    }
    if (
      !type.mime.startsWith('video/') &&
      session.size > getMaxSize(type.mime)
    ) {
      await this.remove(id);
      throw new BadRequestException('File is too large.');
    }

    const uploaded = await this.storage.moveIn(
      this.stagingPath(id),
      type.mime,
      type.ext
    );
    let media: object;
    try {
      media = await save(uploaded, this.originalName(session.name, type.ext));
    } catch (err) {
      await this.storage.moveOut(uploaded.path, this.stagingPath(id));
      throw err;
    }

    const result = { ...media, sha256, size: session.size };
    await ioRedis
      .set(resultKey(id), JSON.stringify(result), 'EX', EXPIRE_SECONDS)
      .catch((err) =>
        console.error(`Could not remember the result of upload ${id}:`, err)
      );
    return result;
  }

  private async readBack(
    id: string,
    session: Session,
    stored: Record<string, string>
  ) {
    const whole = createHash('sha256');
    const damaged: number[] = [];
    let part = 1;
    let hash = createHash('sha256');
    let left = Math.min(session.partSize, session.size);
    let read = 0;

    for await (const chunk of createReadStream(this.stagingPath(id), {
      highWaterMark: MB,
    }) as AsyncIterable<Buffer>) {
      whole.update(chunk);
      read += chunk.length;
      let rest = chunk;
      while (rest.length && part <= session.parts) {
        const piece = rest.subarray(0, left);
        hash.update(piece);
        left -= piece.length;
        rest = rest.subarray(piece.length);
        if (!left) {
          if (hash.digest('hex') !== stored[part]) {
            damaged.push(part);
          }
          left = Math.min(
            session.partSize,
            session.size - part * session.partSize
          );
          part++;
          hash = createHash('sha256');
        }
      }
    }

    if (read !== session.size) {
      await this.remove(id);
      throw new BadRequestException(
        `The file has ${read} bytes instead of ${session.size}. Upload the file again.`
      );
    }
    return { sha256: whole.digest('hex'), damaged };
  }

  private async fileType(id: string) {
    const file = await open(this.stagingPath(id), 'r');
    try {
      const { buffer, bytesRead } = await file.read(
        Buffer.alloc(4100),
        0,
        4100,
        0
      );
      return await fileTypeFromBuffer(buffer.subarray(0, bytesRead));
    } finally {
      await file.close();
    }
  }

  // one at a time, so each sees the uploads and the space the others took
  private async reserve(id: string, session: Session) {
    const { org, size } = session;
    const own: string[] = [];
    for (const name of await readdir(this.stagingPath())) {
      const other = JSON.parse((await ioRedis.get(sessionKey(name))) || 'null');
      if (other?.org === org) {
        own.push(name);
      }
    }
    if (own.length >= MAX_OPEN_UPLOADS) {
      throw new HttpException(
        `There are already ${MAX_OPEN_UPLOADS} unfinished uploads. Finish or abort one of them first.`,
        429
      );
    }

    const free = (await this.freeSpace()) - KEEP_FREE;
    if (free < size) {
      throw new HttpException(
        'There is not enough disk space left for this file.',
        507
      );
    }
    // a single file may take more, a small disk still has room for it
    const coming = await this.coming(own);
    if (own.length && coming + size > (free + coming) * MAX_SHARE) {
      throw new HttpException(
        'Your unfinished uploads already need most of the free disk space. Finish or abort one of them first.',
        429
      );
    }
    await writeFile(this.stagingPath(id), '', { flag: 'wx' });
    await truncate(this.stagingPath(id), size);
    await ioRedis.set(
      sessionKey(id),
      JSON.stringify(session),
      'EX',
      EXPIRE_SECONDS
    );
  }

  private async freeSpace() {
    const { bavail, bsize } = await statfs(this.stagingPath());
    const all = await readdir(this.stagingPath());
    return bavail * bsize - (await this.coming(all));
  }

  // the bytes of these uploads that are reserved and have not arrived yet
  private async coming(names: string[]) {
    let coming = 0;
    for (const name of names) {
      const file = await stat(this.stagingPath(name)).catch(
        (): undefined => undefined
      );
      coming += file ? Math.max(0, file.size - file.blocks * 512) : 0;
    }
    return coming;
  }

  private async session(org: string, id: string): Promise<Session> {
    const session = /^[0-9a-f]{32}$/.test(id)
      ? await ioRedis.get(sessionKey(id))
      : null;
    if (!session || JSON.parse(session).org !== org) {
      throw this.notFound();
    }
    return JSON.parse(session);
  }

  private async remove(id: string) {
    await ioRedis.del(sessionKey(id), partsKey(id));
    await unlink(this.stagingPath(id)).catch(() => {});
  }

  private originalName(name: string | undefined, ext: string) {
    const base = (name || '')
      .replace(/\.[^./\\]*$/, '')
      .replace(/[\\/]/g, '_')
      .slice(0, 100);
    return base ? `${base}.${ext}` : undefined;
  }

  private partNumbers(session: Session) {
    return Array.from({ length: session.parts }, (_, i) => i + 1);
  }

  private missingParts(session: Session, stored: Record<string, string>) {
    return this.partNumbers(session).filter((part) => !stored[part]);
  }

  private stagingPath(id = '') {
    return join(this.uploadDirectory, CHUNKS_DIRECTORY, id);
  }

  private incomplete(why: 'missing' | 'damaged', missing: number[]) {
    return new BadRequestException({
      statusCode: 400,
      message: `The upload is not complete, send these ${why} parts and finish it again: ${missing.join(
        ', '
      )}`,
      missing,
    });
  }

  private beingVerified() {
    return new HttpException('This upload is being verified.', 409);
  }

  private notFound() {
    return new HttpException('Upload not found or expired.', 404);
  }
}
