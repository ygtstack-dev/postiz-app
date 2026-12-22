'use client';

import React, { FC, Fragment, useCallback, useState } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import useSWR from 'swr';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { Button } from '@gitroom/react/form/button';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { Input } from '@gitroom/react/form/input';
import { FormProvider, useForm } from 'react-hook-form';
import { array, object, string } from 'yup';
import { yupResolver } from '@hookform/resolvers/yup';
import { Select } from '@gitroom/react/form/select';
import { PickPlatforms } from '@gitroom/frontend/components/launches/helpers/pick.platform.component';
import { useToaster } from '@gitroom/react/toaster/toaster';
import clsx from 'clsx';
import copy from 'copy-to-clipboard';
import { Checkbox } from '@gitroom/react/form/checkbox';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

export const Webhooks: FC = () => {
  const fetch = useFetch();
  const user = useUser();
  const modal = useModals();
  const toaster = useToaster();
  const t = useT();
  const list = useCallback(async () => {
    return (await fetch('/webhooks')).json();
  }, []);
  const { data, mutate } = useSWR('webhooks', list);
  const addWebhook = useCallback(
    (data?: any) => () => {
      modal.openModal({
        title: data ? t('update_webhook', 'Update webhook') : t('add_webhook', 'Add webhook'),
        withCloseButton: true,
        children: <AddOrEditWebhook data={data} reload={mutate} />,
      });
    },
    [t]
  );
  const deleteHook = useCallback(
    (data: any) => async () => {
      if (
        await deleteDialog(
          t(
            'are_you_sure_you_want_to_delete',
            `Are you sure you want to delete ${data.name}?`,
            { name: data.name }
          )
        )
      ) {
        await fetch(`/webhooks/${data.id}`, {
          method: 'DELETE',
        });
        mutate();
        toaster.show(t('webhook_deleted_successfully', 'Webhook deleted successfully'), 'success');
      }
    },
    []
  );

  return (
    <div className="flex flex-col">
      <h3 className="text-[20px]">
        {t('webhooks', 'Webhooks')} ({data?.length || 0}/{user?.tier?.webhooks})
      </h3>
      <div className="text-customColor18 mt-[4px]">
        {t(
          'webhooks_are_a_way_to_get_notified_when_something_happens_in_postiz_via_an_http_request',
          'Webhooks are a way to get notified when something happens in Postiz via\n        an HTTP request.'
        )}
      </div>
      <div className="my-[16px] mt-[16px] bg-sixth border-fifth items-center border rounded-[4px] p-[24px] flex gap-[24px]">
        <div className="flex flex-col w-full">
          {!!data?.length && (
            <div className="grid grid-cols-[1fr,1fr,1fr,1fr] w-full gap-y-[10px]">
              <div>{t('name', 'Name')}</div>
              <div>{t('url', 'URL')}</div>
              <div>{t('edit', 'Edit')}</div>
              <div>{t('delete', 'Delete')}</div>
              {data?.map((p: any) => (
                <Fragment key={p.id}>
                  <div className="flex flex-col justify-center">{p.name}</div>
                  <div className="flex flex-col justify-center">{p.url}</div>
                  <div className="flex flex-col justify-center">
                    <div>
                      <Button onClick={addWebhook(p)}>
                        {t('edit', 'Edit')}
                      </Button>
                    </div>
                  </div>
                  <div className="flex flex-col justify-center">
                    <div>
                      <Button onClick={deleteHook(p)}>
                        {t('delete', 'Delete')}
                      </Button>
                    </div>
                  </div>
                </Fragment>
              ))}
            </div>
          )}
          <div>
            <Button
              onClick={addWebhook()}
              className={clsx((data?.length || 0) > 0 && 'my-[16px]')}
            >
              {t('add_a_webhook', 'Add a webhook')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};
const details = object().shape({
  name: string().required(),
  url: string().url().required(),
  integrations: array(),
  events: array().min(1),
});
const getWebhookEvents = (t: (key: string, fallback: string) => string) => [
  {
    label: t('webhook_event_published', 'A post is published'),
    value: 'post.published',
  },
  {
    label: t('webhook_event_failed', 'A post could not be published'),
    value: 'post.failed',
  },
  {
    label: t(
      'webhook_event_at_risk',
      'A post due soon will probably fail (checked every hour, 6 hours ahead)'
    ),
    value: 'post.at_risk',
  },
];
const getWebhookOptions = (t: (key: string, fallback: string) => string) => [
  {
    label: t('all_integrations', 'All integrations'),
    value: 'all',
  },
  {
    label: t('specific_integrations', 'Specific integrations'),
    value: 'specific',
  },
];
// The secret the deliveries are signed with, readable only when it is made
const WebhookSecret: FC<{ data: any; reload: () => void }> = ({
  data,
  reload,
}) => {
  const fetch = useFetch();
  const t = useT();
  const toast = useToaster();
  const [secret, setSecret] = useState('');
  const [hasSecret, setHasSecret] = useState(!!data.hasSecret);
  const [creating, setCreating] = useState(false);

  const create = useCallback(async () => {
    if (
      hasSecret &&
      !(await deleteDialog(
        t(
          'webhook_secret_replace',
          'The current secret stops working. Your receiver needs the new one.'
        ),
        t('webhook_secret_replace_confirm', 'Create a new secret')
      ))
    ) {
      return;
    }
    setCreating(true);
    try {
      const res = await fetch(`/webhooks/${data.id}/secret`, {
        method: 'POST',
      });
      if (!res.ok) {
        throw new Error(String(res.status));
      }
      setSecret((await res.json()).secret);
      setHasSecret(true);
      reload();
    } catch {
      toast.show(
        t('webhook_secret_error', 'The secret could not be created'),
        'warning'
      );
    } finally {
      setCreating(false);
    }
  }, [data, hasSecret, reload]);

  const copySecret = useCallback(() => {
    copy(secret);
    toast.show(t('webhook_secret_copied', 'Secret copied'), 'success');
  }, [secret]);

  return (
    <div className="flex flex-col gap-[8px] mt-[16px]">
      <div className="text-[14px]">{t('webhook_secret', 'Signature')}</div>
      <div className="text-[13px] text-textItemBlur">
        {t(
          'webhook_secret_description',
          'With a secret every request carries the X-Postiz-Signature header, so your receiver knows it comes from Postiz. Published posts are then also sent again if your receiver does not answer.'
        )}
      </div>
      {!!secret && (
        <div className="flex items-center gap-[10px]">
          <code className="flex-1 min-w-0 break-all text-[13px] p-[8px] rounded-[8px] bg-newBgLineColor">
            {secret}
          </code>
          <Button type="button" onClick={copySecret}>
            {t('copy', 'Copy')}
          </Button>
        </div>
      )}
      {!!secret && (
        <div className="text-[13px] text-textItemBlur">
          {t(
            'webhook_secret_once',
            'Copy it now, it will not be shown again.'
          )}
        </div>
      )}
      <div>
        <Button
          type="button"
          secondary={true}
          onClick={create}
          disabled={creating}
          loading={creating}
        >
          {hasSecret
            ? t('webhook_secret_replace_confirm', 'Create a new secret')
            : t('webhook_secret_create', 'Create a secret')}
        </Button>
      </div>
    </div>
  );
};
export const AddOrEditWebhook: FC<{
  data?: any;
  reload: () => void;
}> = (props) => {
  const { data, reload } = props;
  const fetch = useFetch();
  const t = useT();
  const options = getWebhookOptions(t);
  const [allIntegrations, setAllIntegrations] = useState(
    (data?.integrations?.length || 0) > 0 ? options[1] : options[0]
  );
  const modal = useModals();
  const toast = useToaster();
  const [testing, setTesting] = useState(false);
  const form = useForm({
    resolver: yupResolver(details),
    values: {
      name: data?.name || '',
      url: data?.url || '',
      integrations: data?.integrations?.map((p: any) => p.integration) || [],
      events: (data?.events || ['post.published']) as string[],
    },
  });
  const integrations = form.watch('integrations');
  const events = form.watch('events') as string[];
  const changeEvent = useCallback(
    (event: string) => () => {
      const events = form.getValues('events') as string[];
      form.setValue(
        'events',
        events.includes(event)
          ? events.filter((p) => p !== event)
          : [...events, event],
        { shouldValidate: true }
      );
    },
    [form]
  );
  const integration = useCallback(async () => {
    return (await fetch('/integrations/list')).json();
  }, []);
  const changeIntegration = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      const findValue = options.find(
        (option) => option.value === e.target.value
      )!;
      setAllIntegrations(findValue);
      if (findValue.value === 'all') {
        form.setValue('integrations', []);
      }
    },
    []
  );
  const { data: dataList, isLoading } = useSWR('integrations', integration, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    revalidateIfStale: false,
    revalidateOnMount: true,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
  });
  // every other field is checked in the form, only the address can be refused
  const refusal = useCallback(
    (status: number | undefined, message: string) =>
      toast.show(
        status === 400
          ? t(
              'webhook_url_refused',
              'The URL must be a public address that starts with https://'
            )
          : message,
        'warning'
      ),
    [t]
  );
  const callBack = useCallback(
    async (values: any) => {
      const res = await fetch('/webhooks', {
        method: data?.id ? 'PUT' : 'POST',
        body: JSON.stringify({
          ...(data?.id
            ? {
                id: data.id,
              }
            : {}),
          ...values,
        }),
      }).catch(() => null);
      if (!res?.ok) {
        refusal(
          res?.status,
          t('webhook_save_error', 'The webhook could not be saved')
        );
        return;
      }
      toast.show(
        data?.id
          ? t('webhook_updated_successfully', 'Webhook updated successfully')
          : t('webhook_added_successfully', 'Webhook added successfully'),
        'success'
      );
      modal.closeCurrent();
      reload();
    },
    [data, integrations, refusal]
  );
  const sendTest = useCallback(async () => {
    const query = new URLSearchParams({
      url: form.getValues('url'),
      // a saved webhook signs its test like its other requests
      ...(data?.id ? { id: data.id } : {}),
    });
    setTesting(true);
    try {
      const res = await fetch(`/webhooks/send?${query}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify([
          {
            id: 'cm6tcts4f0005qcwit25cis26',
            content: 'This is the first post to instagram',
            publishDate: '2025-02-06T13:09:00.000Z',
            releaseURL: 'https://facebook.com/release/release',
            state: 'PUBLISHED',
            integration: {
              id: 'cm6s4uyou0001i2r47pxix6z1',
              name: 'test',
              providerIdentifier: 'instagram',
              picture: 'https://uploads.gitroom.com/F6LSCD8wrrQ.jpeg',
              type: 'social',
            },
          },
          {
            id: 'cm6tcts4f0005qcwit25cis26',
            content: 'This is the second post to facebook',
            publishDate: '2025-02-06T13:09:00.000Z',
            releaseURL: 'https://facebook.com/release2/release2',
            state: 'PUBLISHED',
            integration: {
              id: 'cm6s4uyou0001i2r47pxix6z1',
              name: 'test2',
              providerIdentifier: 'facebook',
              picture: 'https://uploads.gitroom.com/F6LSCD8wrrQ.jpeg',
              type: 'social',
            },
          },
        ]),
      }).catch(() => null);
      const { send } = res?.ok
        ? await res.json().catch(() => ({}))
        : { send: false };
      if (!send) {
        refusal(
          res?.status,
          t('webhook_test_error', 'The test could not be sent')
        );
        return;
      }
      toast.show(t('webhook_sent', 'Webhook send'), 'success');
    } finally {
      setTesting(false);
    }
  }, [data, refusal]);

  return (
    <FormProvider {...form}>
      <form onSubmit={form.handleSubmit(callBack)}>
        <div className="relative flex gap-[20px] flex-col flex-1 rounded-[4px] pt-0">
          <div>
            <Input
              label="Name"
              translationKey="label_name"
              {...form.register('name')}
            />
            <Input
              label="URL"
              translationKey="label_url"
              {...form.register('url')}
            />
            <Select
              value={allIntegrations.value}
              name="integrations"
              label="Integrations"
              translationKey="label_integrations"
              disableForm={true}
              onChange={changeIntegration}
            >
              {options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            {allIntegrations.value === 'specific' && dataList && !isLoading && (
              <PickPlatforms
                integrations={dataList.integrations}
                selectedIntegrations={integrations as any[]}
                onChange={(e) => form.setValue('integrations', e)}
                singleSelect={false}
                toolTip={true}
                isMain={true}
              />
            )}
            <div className="flex flex-col gap-[10px] mt-[16px]">
              <div className="text-[14px]">
                {t('webhook_events', 'Send when')}
              </div>
              {getWebhookEvents(t).map((event) => (
                <Checkbox
                  key={event.value}
                  disableForm={true}
                  name={event.value}
                  label={event.label}
                  checked={events.includes(event.value)}
                  onChange={changeEvent(event.value)}
                />
              ))}
              {!events.length && (
                <div className="text-red-400 text-[12px]">
                  {t('webhook_events_required', 'Choose at least one')}
                </div>
              )}
            </div>
            {!!data?.id && <WebhookSecret data={data} reload={reload} />}
            <div className="flex gap-[10px]">
              <Button
                type="submit"
                className="mt-[24px]"
                loading={form.formState.isSubmitting}
                disabled={
                  form.formState.isSubmitting ||
                  !form.formState.isValid ||
                  (allIntegrations.value === 'specific' &&
                    !integrations?.length)
                }
              >
                {t('save', 'Save')}
              </Button>
              <Button
                type="button"
                secondary={true}
                className="mt-[24px]"
                onClick={sendTest}
                loading={testing}
                disabled={
                  testing ||
                  !form.formState.isValid ||
                  (allIntegrations.value === 'specific' &&
                    !integrations?.length)
                }
              >
                {t('send_test', 'Send Test')}
              </Button>
            </div>
          </div>
        </div>
      </form>
    </FormProvider>
  );
};
