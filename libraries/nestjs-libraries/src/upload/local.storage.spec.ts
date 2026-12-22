import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { LocalStorage } from '@gitroom/nestjs-libraries/upload/local.storage';

jest.mock('file-type', () => ({ fileTypeFromBuffer: jest.fn() }), {
  virtual: true,
});

describe('LocalStorage.fileSize', () => {
  const frontendUrl = process.env.FRONTEND_URL;
  let root: string;
  let uploads: string;

  beforeEach(() => {
    process.env.FRONTEND_URL = 'https://app.example';
    root = mkdtempSync(join(tmpdir(), 'local-storage-'));
    uploads = join(root, 'uploads');
    mkdirSync(join(uploads, '2026/12/01'), { recursive: true });
    writeFileSync(join(uploads, '2026/12/01/episode.mp4'), Buffer.alloc(1234));
    writeFileSync(join(root, 'secret.txt'), 'outside the uploads');
  });

  afterEach(() => {
    process.env.FRONTEND_URL = frontendUrl;
    rmSync(root, { recursive: true, force: true });
  });

  it('answers the bytes of a stored file from its public URL', async () => {
    const storage = new LocalStorage(uploads);

    expect(
      await storage.fileSize(
        'https://app.example/uploads/2026/12/01/episode.mp4'
      )
    ).toBe(1234);
  });

  it('answers nothing for a missing file or a file outside the uploads', async () => {
    const storage = new LocalStorage(uploads);

    expect(
      await storage.fileSize('https://app.example/uploads/2026/12/01/gone.mp4')
    ).toBeUndefined();
    expect(
      await storage.fileSize('https://app.example/uploads/../secret.txt')
    ).toBeUndefined();
  });

  it('fails while the disk does not tell', async () => {
    const storage = new LocalStorage(uploads);

    await expect(
      storage.fileSize(
        `https://app.example/uploads/2026/12/01/${'a'.repeat(300)}.mp4`
      )
    ).rejects.toMatchObject({ code: 'ENAMETOOLONG' });
  });
});
