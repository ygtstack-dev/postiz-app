import { S3Client } from '@aws-sdk/client-s3';
import { CloudflareStorage } from '@gitroom/nestjs-libraries/upload/cloudflare.storage';

jest.mock('file-type', () => ({ fileTypeFromBuffer: jest.fn() }), {
  virtual: true,
});

describe('CloudflareStorage.fileSize', () => {
  const storage = new CloudflareStorage(
    'account',
    'key',
    'secret',
    'auto',
    'bucket',
    'https://media.example'
  );
  const send = jest.spyOn(S3Client.prototype, 'send') as jest.SpyInstance;

  afterAll(() => send.mockRestore());

  it('answers the bytes of a stored file from its public URL', async () => {
    send.mockResolvedValueOnce({ ContentLength: 1234 });

    expect(await storage.fileSize('https://media.example/episode.mp4')).toBe(
      1234
    );
    expect(send.mock.calls[0][0].input).toEqual({
      Bucket: 'bucket',
      Key: 'episode.mp4',
    });
  });

  it('answers nothing only for a file that is not there', async () => {
    send.mockRejectedValueOnce({ $metadata: { httpStatusCode: 404 } });
    expect(
      await storage.fileSize('https://media.example/gone.mp4')
    ).toBeUndefined();

    const refused = { $metadata: { httpStatusCode: 403 } };
    send.mockRejectedValueOnce(refused);
    await expect(
      storage.fileSize('https://media.example/episode.mp4')
    ).rejects.toBe(refused);
  });
});
