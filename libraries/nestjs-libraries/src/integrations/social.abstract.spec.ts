import {
  DefaultFailureConverter,
  defaultPayloadConverter,
} from '@temporalio/common';
import { XProvider } from '@gitroom/nestjs-libraries/integrations/social/x.provider';
import { LinkedinProvider } from '@gitroom/nestjs-libraries/integrations/social/linkedin.provider';
import { BlueskyProvider } from '@gitroom/nestjs-libraries/integrations/social/bluesky.provider';
import { PinterestProvider } from '@gitroom/nestjs-libraries/integrations/social/pinterest.provider';
import { FacebookProvider } from '@gitroom/nestjs-libraries/integrations/social/facebook.provider';
import { RedditProvider } from '@gitroom/nestjs-libraries/integrations/social/reddit.provider';
import {
  BadBody,
  Unconfirmed,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';

const caught = (promise: Promise<unknown>): Promise<any> =>
  promise.then(
    () => undefined,
    (err) => err
  );

describe('Unconfirmed', () => {
  // the frozen workflows know the type, the stored error has the mark
  it('ends the publish like a refusal and keeps its mark through Temporal', () => {
    const converter = new DefaultFailureConverter();
    const err = converter.failureToError(
      converter.errorToFailure(
        new Unconfirmed('platform', 'It may be out'),
        defaultPayloadConverter
      ),
      defaultPayloadConverter
    );

    expect(JSON.parse(JSON.stringify(err))).toMatchObject({
      type: 'bad_body',
      nonRetryable: true,
      details: [{ identifier: 'platform', json: '{}', unconfirmed: true }],
      failure: { message: 'It may be out' },
    });
  });

  it.each([
    ['X', new XProvider(), {}],
    ['LinkedIn', new LinkedinProvider(), {}],
    ['Bluesky', new BlueskyProvider(), {}],
    ['Pinterest', new PinterestProvider(), {}],
    ['Facebook', new FacebookProvider(), { postType: 'story', items: [] }],
  ])(
    'is what %s says when a try ended without an answer',
    async (name, provider: any, data) => {
      const err = await caught(
        provider.checkPostStatus(
          'token',
          { ...data, attempting: 1, confirmed: true },
          {}
        )
      );

      expect(err).toBeInstanceOf(BadBody);
      expect(err.message).toContain(`${name} may have already published`);
      expect(err.details[0].unconfirmed).toBe(true);
    }
  );

  it('is what Reddit says when it took too long', async () => {
    const provider = new RedditProvider();
    const start = Date.now();
    jest
      .spyOn(Date, 'now')
      .mockReturnValueOnce(start)
      .mockReturnValue(start + 9 * 60_000);
    jest
      .spyOn(provider, 'postPending')
      .mockResolvedValue([{ id: '1', pendingData: {} }] as any);
    jest
      .spyOn(provider, 'checkPostStatus')
      .mockResolvedValue({ status: 'pending', pendingData: {} } as any);

    const err = await caught(provider.post('1', 'token', [], {} as any));
    jest.restoreAllMocks();

    expect(err.message).toContain('took too long');
    expect(err.details[0].unconfirmed).toBe(true);
  });
});
