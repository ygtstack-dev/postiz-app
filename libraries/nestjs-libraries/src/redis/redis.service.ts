import { Redis } from 'ioredis';

// Create a mock Redis implementation for testing environments
class MockRedis {
  private data: Map<string, any> = new Map();
  private expires: Map<string, number> = new Map();

  private read(key: string) {
    if ((this.expires.get(key) ?? Infinity) <= Date.now()) {
      this.data.delete(key);
      this.expires.delete(key);
    }
    return this.data.get(key);
  }

  async get(key: string) {
    return this.read(key);
  }

  async set(key: string, value: any, ...options: any[]) {
    const exists = this.read(key) !== undefined;
    if (options.includes(exists ? 'NX' : 'XX')) {
      return null;
    }
    this.data.set(key, value);
    if (!options.includes('KEEPTTL')) {
      this.expires.delete(key);
    }
    if (options.includes('EX')) {
      this.expires.set(
        key,
        Date.now() + Number(options[options.indexOf('EX') + 1]) * 1000
      );
    }
    return 'OK';
  }

  async del(...keys: string[]) {
    return keys.filter((key) => this.data.delete(key)).length;
  }

  // the one script of the project: deletes a lock only for its holder
  async eval(_script: string, _keys: number, key: string, holder: string) {
    return this.read(key) === holder ? this.del(key) : 0;
  }

  async hset(key: string, field: string, value: any) {
    this.data.set(key, { ...this.data.get(key), [field]: value });
    return 1;
  }

  async hget(key: string, field: string) {
    return this.data.get(key)?.[field];
  }

  async hgetall(key: string) {
    return { ...this.data.get(key) };
  }

  async hdel(key: string, ...fields: string[]) {
    const hash = { ...this.data.get(key) };
    fields.forEach((field) => delete hash[field]);
    this.data.set(key, hash);
    return fields.length;
  }

  async rpush(key: string, value: any) {
    this.data.set(key, [...(this.data.get(key) || []), value]);
    return this.data.get(key).length;
  }

  async lrange(key: string, start: number, end: number) {
    const list = this.data.get(key) || [];
    return list.slice(start, end === -1 ? undefined : end + 1);
  }

  async expire() {
    return 1;
  }

  // Add other Redis methods as needed for your tests
}

// Use real Redis if REDIS_URL is defined, otherwise use MockRedis
export const ioRedis = process.env.REDIS_URL
  ? new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: null,
      connectTimeout: 10000,
    })
  : (new MockRedis() as unknown as Redis); // Type cast to Redis to maintain interface compatibility
