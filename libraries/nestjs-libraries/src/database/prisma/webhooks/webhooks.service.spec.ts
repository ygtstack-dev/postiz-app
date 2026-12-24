import { createHmac } from 'crypto';
import { WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import { WebhooksRepository } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.repository';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { UpdateDto } from '@gitroom/nestjs-libraries/dtos/webhooks/webhooks.dto';

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service',
  () => ({ NotificationService: class {} })
);

describe('WebhooksService', () => {
  const originalFetch = global.fetch;
  const originalSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    process.env.JWT_SECRET = 'a-secret-only-for-this-test';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    process.env.JWT_SECRET = originalSecret;
    jest.restoreAllMocks();
  });

  const hook = (overrides: Record<string, any> = {}) => ({
    id: 'hook-1',
    organizationId: 'org-1',
    name: 'Automation',
    url: 'https://hooks.example/postiz',
    events: ['post.published'],
    secret: null as string | null,
    integrations: [] as { integration: { id: string } }[],
    ...overrides,
  });

  const setup = (hooks: ReturnType<typeof hook>[]) => {
    const repository = {
      getWebhooks: jest.fn(async (org: string) =>
        hooks.filter((p) => p.organizationId === org)
      ),
      getWebhook: jest.fn(
        async (org: string, id: string) =>
          hooks.find((p) => p.organizationId === org && p.id === id) || null
      ),
      setSecret: jest.fn(async (org: string, id: string, secret: string) => {
        hooks.find((p) => p.id === id)!.secret = secret;
      }),
      countChannels: jest.fn(
        async (org: string, ids: string[]) =>
          ['channel-1', 'channel-2'].filter(
            (id) => org === 'org-1' && ids.includes(id)
          ).length
      ),
      createWebhook: jest.fn(async () => ({ id: 'hook-1' })),
      deleteWebhook: jest.fn(async (_org: string, id: string) => ({ id })),
    };
    const start = jest.fn().mockResolvedValue(undefined);
    const inAppNotification = jest.fn().mockResolvedValue(undefined);
    const service = new WebhooksService(
      repository as any,
      { client: { getRawClient: () => ({ workflow: { start } }) } } as any,
      { inAppNotification } as any
    );
    return { service, repository, start, inAppNotification };
  };

  const posts = async () => [{ id: 'post-1', state: 'PUBLISHED' }];

  const answer = (status: number) => {
    const fetchMock = jest.fn(
      async (_url: any, _init?: any) => new Response(null, { status })
    );
    global.fetch = fetchMock as any;
    return fetchMock;
  };

  const delivery = {
    webhookId: 'hook-1',
    organizationId: 'org-1',
    event: 'post.published' as const,
    deliveryId: 'post.published_run-1',
    body: '[{"id":"post-1"}]',
  };

  it('never returns the secret in the list', async () => {
    const { service } = setup([
      hook({ secret: 'encrypted' }),
      hook({ id: 'b' }),
    ]);

    const list = await service.getWebhooks('org-1');

    expect(list.map((p) => p.hasSecret)).toEqual([true, false]);
    expect(JSON.stringify(list)).not.toContain('encrypted');
    expect(list[0]).not.toHaveProperty('secret');
  });

  // a webhook that is saved without them is told about every channel
  it('saves nothing when a channel is not one of the organization', async () => {
    const { service, repository } = setup([hook()]);
    const body = (...ids: string[]) => ({
      id: 'hook-1',
      name: 'Automation',
      url: 'https://hooks.example/postiz',
      integrations: ids.map((id) => ({ id })),
    });

    for (const ids of [
      ['channel-1', 'channel-of-org-2'],
      ['channel-1', 'channel-1'],
    ]) {
      for (const save of [
        service.createWebhook('org-1', body(...ids)),
        service.updateWebhook('org-1', body(...ids)),
      ]) {
        await expect(save).rejects.toMatchObject({
          status: 404,
          response: { code: 'channel_not_found' },
        });
      }
    }
    expect(repository.createWebhook).not.toHaveBeenCalled();

    await service.createWebhook('org-1', body());
    await service.updateWebhook('org-1', body('channel-1', 'channel-2'));
    expect(repository.createWebhook).toHaveBeenCalledTimes(2);
  });

  it('looks for the channels in the organization, also for deleted ones', async () => {
    const count = jest.fn(async () => 1);
    const repository = new WebhooksRepository(
      {} as any,
      { model: { integration: { count } } } as any
    );

    await expect(
      repository.countChannels('org-1', ['channel-1', 'channel-of-org-2'])
    ).resolves.toBe(1);
    expect(count.mock.calls).toEqual([
      [
        {
          where: {
            organizationId: 'org-1',
            id: { in: ['channel-1', 'channel-of-org-2'] },
          },
        },
      ],
    ]);
  });

  // it would change that webhook, and a deleted one would stay deleted
  it('creates a new webhook also when the body names one', async () => {
    const { service, repository } = setup([hook()]);

    await service.createWebhook('org-1', {
      id: 'hook-1',
      name: 'Automation',
      url: 'https://hooks.example/postiz',
      integrations: [],
    });

    expect(repository.createWebhook).toHaveBeenCalledWith(
      'org-1',
      expect.objectContaining({ id: '', name: 'Automation' })
    );
  });

  it('deletes only a webhook of the organization', async () => {
    const { service, repository } = setup([hook()]);

    await expect(
      service.deleteWebhook('org-2', 'hook-1')
    ).rejects.toMatchObject({ status: 404 });
    expect(repository.deleteWebhook).not.toHaveBeenCalled();

    await expect(service.deleteWebhook('org-1', 'hook-1')).resolves.toEqual({
      id: 'hook-1',
    });
  });

  it('starts a delivery only for the webhooks of the event and the channel', async () => {
    const { service, start } = setup([
      hook({ id: 'published-only' }),
      hook({ id: 'both', events: ['post.published', 'post.failed'] }),
      hook({
        id: 'other-channel',
        events: ['post.failed'],
        integrations: [{ integration: { id: 'channel-2' } }],
      }),
      hook({
        id: 'other-org',
        organizationId: 'org-2',
        events: ['post.failed'],
      }),
    ]);

    await service.notify('org-1', 'post.failed', 'channel-1', 'run-1', posts);

    expect(start.mock.calls.map(([, options]) => options.args[0])).toEqual([
      {
        webhookId: 'both',
        organizationId: 'org-1',
        event: 'post.failed',
        deliveryId: 'post.failed_run-1',
        body: '[{"id":"post-1","state":"PUBLISHED"}]',
      },
    ]);
  });

  it('does not read the posts when no webhook wants the event', async () => {
    const { service, start } = setup([hook()]);
    const load = jest.fn(posts);

    await service.notify('org-1', 'post.failed', 'channel-1', 'run-1', load);

    expect(load).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('delivers an event of one run once', async () => {
    const { service, start } = setup([hook()]);
    start.mockRejectedValueOnce(
      new WorkflowExecutionAlreadyStartedError('started', 'id', 'type')
    );

    await service.notify('org-1', 'post.published', 'c', 'run-1', posts);
    await service.notify('org-1', 'post.published', 'c', 'run-1', posts);
    await service.notify('org-1', 'post.published', 'c', 'run-2', posts);

    const options = start.mock.calls.map(([, p]) => p);
    expect(options[0].workflowId).toBe(options[1].workflowId);
    expect(options[2].workflowId).not.toBe(options[0].workflowId);
    expect(options[0].workflowIdReusePolicy).toBe('REJECT_DUPLICATE');
  });

  it('never throws at the publishing workflow', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { service, start, repository } = setup([hook()]);
    start.mockRejectedValueOnce(new Error('temporal is away'));
    await service.notify('org-1', 'post.published', 'c', 'run-1', posts);

    repository.getWebhooks.mockRejectedValueOnce(new Error('database is away'));
    await service.notify('org-1', 'post.published', 'c', 'run-1', posts);
  });

  it('sends the body as it is, named and unsigned without a secret', async () => {
    const { service } = setup([hook()]);
    const fetchMock = answer(204);

    await service.deliver(delivery);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://hooks.example/postiz');
    expect(init.method).toBe('POST');
    expect(init.body).toBe(delivery.body);
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      'X-Postiz-Event': 'post.published',
      'X-Postiz-Delivery': 'post.published_run-1',
    });
  });

  it('signs the time and the body with the secret it gave out', async () => {
    const { service, repository } = setup([hook()]);
    const { secret } = await service.createSecret('org-1', 'hook-1');
    expect(secret).toMatch(/^whsec_.{48}$/);
    const stored = repository.setSecret.mock.calls[0][2];
    expect(stored).not.toContain(secret);
    expect(AuthService.fixedDecryption(stored)).toBe(secret);

    const fetchMock = answer(200);
    await service.deliver(delivery);

    const signature = fetchMock.mock.calls[0][1].headers['X-Postiz-Signature'];
    const [, time, hash] = signature.match(/^t=(\d+),v1=([0-9a-f]{64})$/)!;
    expect(Math.abs(Date.now() / 1000 - Number(time))).toBeLessThan(5);
    expect(hash).toBe(
      createHmac('sha256', secret)
        .update(
          `${time}.${delivery.event}.${delivery.deliveryId}.${delivery.body}`
        )
        .digest('hex')
    );
  });

  it('gives no secret to a webhook of another organization', async () => {
    const { service, repository } = setup([hook()]);

    await expect(service.createSecret('org-2', 'hook-1')).rejects.toMatchObject(
      {
        status: 404,
      }
    );
    expect(repository.setSecret).not.toHaveBeenCalled();
  });

  it.each([301, 404, 500])(
    'fails on %s so it is tried again',
    async (status) => {
      const { service } = setup([hook({ events: ['post.failed'] })]);
      answer(status);

      await expect(
        service.deliver({ ...delivery, event: 'post.failed' })
      ).rejects.toThrow(String(status));
    }
  );

  it('tries a published post again only for a webhook with a secret', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { service } = setup([hook()]);
    answer(500);
    await service.deliver(delivery);

    await service.createSecret('org-1', 'hook-1');
    await expect(service.deliver(delivery)).rejects.toThrow('500');
  });

  it('follows a redirect only where nothing is tried again', async () => {
    const redirects = async (overrides: Record<string, any>, event: any) => {
      const fetchMock = answer(200);
      await setup([hook(overrides)]).service.deliver({ ...delivery, event });
      return fetchMock.mock.calls[0][1].redirect;
    };
    const secret = AuthService.fixedEncryption('whsec_test');

    expect(await redirects({}, 'post.published')).toBe('follow');
    expect(await redirects({ secret }, 'post.published')).toBe('manual');
    expect(await redirects({ events: ['post.failed'] }, 'post.failed')).toBe(
      'manual'
    );
  });

  it('signs a test of a saved webhook of the organization only', async () => {
    const secret = AuthService.fixedEncryption('whsec_test');
    const saved = hook({ secret }).url;
    const signature = async (org: string, id?: string, url = saved) => {
      const fetchMock = answer(200);
      await setup([hook({ secret })]).service.sendTest(org, { url, id }, [
        { id: 'a' },
      ]);
      const [address, init] = fetchMock.mock.calls[0];
      expect(address).toBe(url);
      expect(init.body).toBe('[{"id":"a"}]');
      return init.headers['X-Postiz-Signature'];
    };

    expect(await signature('org-1', 'hook-1')).toMatch(/^t=\d+,v1=/);
    expect(await signature('org-1')).toBeUndefined();
    expect(await signature('org-2', 'hook-1')).toBeUndefined();
    expect(
      await signature('org-1', 'hook-1', 'https://hooks.example/edited')
    ).toBeUndefined();
  });

  it('stops for a webhook that was deleted or left the event', async () => {
    const fetchMock = answer(200);

    await setup([]).service.deliver(delivery);
    await setup([hook({ events: ['post.failed'] })]).service.deliver(delivery);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('names the webhook that could not be reached', async () => {
    const { service, inAppNotification } = setup([hook()]);

    await service.notDelivered(delivery);

    expect(inAppNotification).toHaveBeenCalledWith(
      'org-1',
      expect.any(String),
      expect.stringContaining('Automation')
    );
  });

  it('accepts only the events there are', () => {
    const errors = (events: unknown) =>
      validateSync(
        plainToInstance(UpdateDto, {
          id: 'hook-1',
          name: 'a',
          url: 'https://hooks.example/a',
          integrations: [],
          events,
        }),
        { skipMissingProperties: false }
      )
        .map((e) => e.property)
        .filter((p) => p === 'events');

    expect(errors(undefined)).toEqual([]);
    expect(errors(['post.failed', 'post.at_risk'])).toEqual([]);
    expect(errors([])).toEqual(['events']);
    expect(errors(['post.deleted'])).toEqual(['events']);
  });
});
