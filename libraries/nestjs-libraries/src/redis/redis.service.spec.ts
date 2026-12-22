import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

// the store of an installation without REDIS_URL
describe('ioRedis without a Redis', () => {
  afterEach(() => jest.useRealTimers());

  it('gives a lock to one caller until it expires', async () => {
    jest.useFakeTimers();

    expect(await ioRedis.set('lock', '1', 'EX', 10, 'NX')).toBe('OK');
    expect(await ioRedis.set('lock', '2', 'EX', 10, 'NX')).toBeNull();
    expect(await ioRedis.get('lock')).toBe('1');

    jest.advanceTimersByTime(10_000);
    expect(await ioRedis.get('lock')).toBeFalsy();
    expect(await ioRedis.set('lock', '3', 'EX', 10, 'NX')).toBe('OK');
  });

  it('gives a lock to one of two callers of the same moment', async () => {
    const both = await Promise.all([
      ioRedis.set('both', '1', 'EX', 10, 'NX'),
      ioRedis.set('both', '2', 'EX', 10, 'NX'),
    ]);

    expect(both).toEqual(['OK', null]);
  });

  it('lets only the holder of a lock delete it', async () => {
    await ioRedis.set('held', 'holder', 'EX', 10, 'NX');

    expect(await ioRedis.eval('', 1, 'held', 'other')).toBe(0);
    expect(await ioRedis.get('held')).toBe('holder');
    expect(await ioRedis.eval('', 1, 'held', 'holder')).toBe(1);
    expect(await ioRedis.get('held')).toBeFalsy();
  });

  it('keeps a value that is written again without an expiry', async () => {
    jest.useFakeTimers();

    await ioRedis.set('value', '1', 'EX', 10);
    await ioRedis.set('value', '2');
    jest.advanceTimersByTime(20_000);

    expect(await ioRedis.get('value')).toBe('2');
  });
});
