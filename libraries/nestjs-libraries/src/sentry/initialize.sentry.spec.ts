import { sentryScrubHooks } from '@gitroom/nestjs-libraries/sentry/initialize.sentry';

const TOKEN = '123456789:made-up_for-this_test';

describe('what Sentry gets', () => {
  it('has no bot token from the path of a url', () => {
    const url = `https://api.telegram.org/bot${TOKEN}/sendMessage`;
    const file = `https://api.telegram.org/file/bot${TOKEN}/photos/a.jpg`;

    expect(
      sentryScrubHooks.beforeBreadcrumb({
        category: 'http',
        data: { url, 'http.method': 'POST' },
      })
    ).toEqual({
      category: 'http',
      data: {
        url: 'https://api.telegram.org/bot[Filtered]/sendMessage',
        'http.method': 'POST',
      },
    });
    for (const sent of [
      sentryScrubHooks.beforeSendSpan({
        description: `GET ${file}`,
        data: { 'url.full': file, 'url.path': new URL(file).pathname },
      }),
      sentryScrubHooks.beforeSend({
        exception: { values: [{ value: `fetch failed: ${url}` }] },
      }),
      sentryScrubHooks.beforeSendTransaction({
        contexts: { trace: { data: { target: encodeURIComponent(url) } } },
      }),
      sentryScrubHooks.beforeSendLog({
        message: `asked ${url}`,
        attributes: { url },
      }),
    ]) {
      expect(JSON.stringify(sent)).toContain('bot[Filtered]');
      expect(JSON.stringify(sent)).not.toContain('made-up_for');
    }
  });

  it('has no access token from a query', () => {
    expect(
      sentryScrubHooks.beforeBreadcrumb({
        data: { url: 'https://graph.example/me?access_token=abc&fields=id' },
      })
    ).toEqual({
      data: {
        url: 'https://graph.example/me?access_token=[Filtered]&fields=id',
      },
    });
  });

  it('keeps an address that only looks similar', () => {
    const data = { url: 'https://example.com/bot/12:30/robots?bot=1:2' };

    expect(sentryScrubHooks.beforeBreadcrumb({ data })).toEqual({ data });
  });
});
