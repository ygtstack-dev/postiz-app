'use client';

import React, { FC, ReactNode, useCallback, useEffect, useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { Button } from '@gitroom/react/form/button';
import { Input } from '@gitroom/react/form/input';
import { Select } from '@gitroom/react/form/select';
import { Slider } from '@gitroom/react/form/slider';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useUser } from '@gitroom/frontend/components/layout/user.context';

interface ChatSwitches {
  report: boolean;
  emptyDays: boolean;
  takeoff: boolean;
  slowStart: boolean;
  problems: boolean;
}

interface ChatNotifications extends ChatSwitches {
  channel: string | null;
  time: string;
  factor: number;
  // the server runs its jobs
  scheduler: boolean;
  platforms: string[];
  channels: {
    id: string;
    name: string;
    picture?: string;
    identifier: string;
    problem?: 'disabled' | 'reconnect';
  }[];
}

export const useChatNotifications = () => {
  const fetch = useFetch();

  const load = useCallback(async () => {
    const res = await fetch('/settings/notifications');
    if (!res.ok) {
      throw new Error(String(res.status));
    }
    return res.json();
  }, []);

  return useSWR<ChatNotifications>('chat-notifications', load, {
    revalidateOnFocus: false,
  });
};

const useChatNotificationsError = () => {
  const t = useT();

  return useCallback(
    (error: { code?: string; message?: string } | null, fallback: string) => {
      switch (error?.code) {
        case 'channel_not_found':
          return t('channel_not_found', 'The channel was not found');
        case 'channel_unavailable':
          return t(
            'captions_channel_unavailable',
            'The channel is disabled or has to be reconnected first'
          );
        case 'rate_limited':
          return t(
            'channel_rate_limited',
            'The platform limits the requests of this channel. Try again in a few minutes.'
          );
        case 'notification_refused':
          return (
            t('channel_refused', 'The platform refused:') +
            ' ' +
            (error.message || '')
          );
        case 'notification_unknown':
          return t(
            'chat_notifications_unknown',
            'The platform did not answer. Look in the chat whether the message is there.'
          );
        default:
          return fallback;
      }
    },
    [t]
  );
};

const Setting: FC<{ title: string; hint: string; children: ReactNode }> = ({
  title,
  hint,
  children,
}) => (
  <div className="flex items-center justify-between gap-[24px]">
    <div className="flex flex-col flex-1 min-w-0">
      <div className="text-[14px]">{title}</div>
      <div className="text-[12px] text-textItemBlur">{hint}</div>
    </div>
    {children}
  </div>
);

const ChatNotificationsComponent = () => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const user = useUser();
  const errorText = useChatNotificationsError();
  const { data, error, mutate } = useChatNotifications();
  const [channel, setChannel] = useState('');
  const [time, setTime] = useState('22:30');
  const [factor, setFactor] = useState('2');
  const [switches, setSwitches] = useState<ChatSwitches>({
    report: false,
    emptyDays: false,
    takeoff: false,
    slowStart: false,
    problems: false,
  });
  const [changed, setChanged] = useState(false);
  const [working, setWorking] = useState<'save' | 'test' | null>(null);

  useEffect(() => {
    if (data) {
      const { report, emptyDays, takeoff, slowStart, problems } = data;
      setChannel(data.channel || '');
      setTime(data.time);
      setFactor(String(data.factor));
      setSwitches({ report, emptyDays, takeoff, slowStart, problems });
      setChanged(false);
    }
  }, [data]);

  const send = useCallback(
    async (path: string, options: RequestInit) => {
      const response = await fetch(
        `/settings/notifications${path}`,
        options
      ).catch((): null => null);
      const answer = await response?.json().catch((): null => null);
      return { ok: !!response?.ok && !!answer, answer };
    },
    [fetch]
  );

  const save = useCallback(async () => {
    const times = Number(factor);
    const isFactor = times >= 1.5 && times <= 10;
    // a field that is not shown does not stop the others
    if (channel && (switches.report || switches.emptyDays) && !time) {
      toaster.show(
        t('chat_notifications_time_invalid', 'Enter the time of the report'),
        'warning'
      );
      return;
    }
    if (channel && switches.takeoff && !isFactor) {
      toaster.show(
        t(
          'chat_notifications_factor_invalid',
          'Enter a number between 1.5 and 10'
        ),
        'warning'
      );
      return;
    }

    setWorking('save');
    const { ok, answer } = await send('', {
      method: 'PUT',
      body: JSON.stringify({
        ...switches,
        channel: channel || null,
        time: time || data?.time,
        factor: isFactor ? Math.round(times * 100) / 100 : data?.factor,
      }),
    });
    setWorking(null);
    if (!ok) {
      toaster.show(
        errorText(
          answer,
          t(
            'chat_notifications_save_failed',
            'Could not save the chat notifications'
          )
        ),
        'warning'
      );
      return;
    }
    setChanged(false);
    mutate(answer, { revalidate: false });
    toaster.show(t('settings_updated', 'Settings updated'), 'success');
  }, [
    data,
    channel,
    time,
    factor,
    switches,
    send,
    errorText,
    mutate,
    toaster,
    t,
  ]);

  const test = useCallback(async () => {
    setWorking('test');
    const { ok, answer } = await send('/test', { method: 'POST' });
    setWorking(null);
    toaster.show(
      ok
        ? t('chat_notifications_test_sent', 'The test message was sent')
        : errorText(
            answer,
            t(
              'chat_notifications_test_failed',
              'The message could not be sent. Check the connection of the server to the platform.'
            )
          ),
      ok ? 'success' : 'warning'
    );
  }, [send, errorText, toaster, t]);

  if (!data) {
    return (
      <div className="my-[16px] mt-[16px] bg-sixth border-fifth border rounded-[4px] p-[24px]">
        {error ? (
          <div>
            {t(
              'chat_notifications_error',
              'The chat notifications could not be loaded. Try again in a few minutes.'
            )}
          </div>
        ) : (
          <div className="animate-pulse">{t('loading', 'Loading...')}</div>
        )}
      </div>
    );
  }

  const isAdmin = user?.role !== 'USER';
  const platforms = data.platforms.join(', ');
  const problem = data.channels.find((p) => p.id === channel)?.problem;

  const toggle = (name: keyof ChatSwitches, label: string) =>
    isAdmin ? (
      <Slider
        value={switches[name] ? 'on' : 'off'}
        onChange={(value) => {
          setSwitches((current) => ({ ...current, [name]: value === 'on' }));
          setChanged(true);
        }}
        fill={true}
        label={label}
      />
    ) : (
      <div className="text-[14px]">
        {switches[name]
          ? t('chat_notifications_on', 'On')
          : t('chat_notifications_off', 'Off')}
      </div>
    );

  return (
    <div className="my-[16px] mt-[16px] bg-sixth border-fifth border rounded-[4px] p-[24px] flex flex-col gap-[24px]">
      <div className="flex flex-col">
        <div className="mt-[4px]">
          {t('chat_notifications', 'Chat notifications')}
        </div>
        <div className="text-[12px] text-textItemBlur">
          {t(
            'chat_notifications_description',
            'Short messages in Turkish about your posts, sent to one of your own channels ({{platforms}}). The server sends them, Postiz does not have to be open.',
            { interpolation: { escapeValue: false }, platforms }
          )}
        </div>
      </div>
      {!data.scheduler && (
        <div className="text-[14px]" role="status">
          {t(
            'chat_notifications_no_scheduler',
            'The server does not run its scheduled jobs, so no message goes out by itself. Set RUN_CRON=true on the server and restart it.'
          )}
        </div>
      )}
      {!data.channels.length ? (
        <div className="text-[14px]">
          {t(
            'chat_notifications_no_channel',
            'There is no channel to choose yet. Add a channel of {{platforms}} in the calendar first, then come back here.',
            { interpolation: { escapeValue: false }, platforms }
          )}
        </div>
      ) : (
        <div className="flex items-center justify-between gap-[24px] mobile:flex-col mobile:items-stretch mobile:gap-[8px]">
          <div className="flex flex-col flex-1 min-w-0">
            <div className="text-[14px]">
              {t('chat_notifications_channel', 'Channel')}
            </div>
            <div className="text-[12px] text-textItemBlur">
              {problem === 'disabled'
                ? t(
                    'chat_notifications_channel_disabled',
                    'This channel is disabled and gets no messages. Enable it in its menu in the calendar.'
                  )
                : problem === 'reconnect'
                ? t(
                    'chat_notifications_channel_reconnect',
                    'This channel gets no messages until it is reconnected in the calendar.'
                  )
                : t(
                    'chat_notifications_channel_hint',
                    'Everybody who reads this channel sees the messages. Its own posts are not in the report.'
                  )}
            </div>
          </div>
          <Select
            label=""
            name="channel"
            disableForm={true}
            hideErrors={true}
            disabled={!isAdmin}
            className="w-[300px] mobile:w-full"
            aria-label={t('chat_notifications_channel', 'Channel')}
            value={channel}
            onChange={(event) => {
              setChannel(event.target.value);
              setChanged(true);
            }}
          >
            <option value="">
              {t('chat_notifications_none', 'None, send nothing')}
            </option>
            {data.channels.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </div>
      )}
      {!!channel && (
        <>
          <Setting
            title={t('chat_notifications_report', 'Report of the day')}
            hint={t(
              'chat_notifications_report_hint',
              'What was published with its views so far, what failed and what still waits.'
            )}
          >
            {toggle(
              'report',
              t('chat_notifications_report', 'Report of the day')
            )}
          </Setting>
          <Setting
            title={t('chat_notifications_empty_days', 'Empty days')}
            hint={t(
              'chat_notifications_empty_days_hint',
              'The next three days without a planned post, for channels that usually publish on them. They are part of the report, or come alone at its time.'
            )}
          >
            {toggle(
              'emptyDays',
              t('chat_notifications_empty_days', 'Empty days')
            )}
          </Setting>
          {(switches.report || switches.emptyDays) && (
            <Setting
              title={t('chat_notifications_time', 'Time of the report')}
              hint={t(
                'chat_notifications_time_hint',
                'In Istanbul. Before noon it tells about the day before.'
              )}
            >
              <Input
                label=""
                name="time"
                type="time"
                disableForm={true}
                removeError={true}
                disabled={!isAdmin}
                className="w-[120px] [&>input]:min-w-0"
                aria-label={t('chat_notifications_time', 'Time of the report')}
                value={time}
                onChange={(event) => {
                  setTime(event.target.value);
                  setChanged(true);
                }}
              />
            </Setting>
          )}
          <Setting
            title={t('chat_notifications_takeoff', 'An episode takes off')}
            hint={t(
              'chat_notifications_takeoff_hint',
              'Compares the views after 6 and 24 hours with the usual ones of the channel, once it has five earlier posts.'
            )}
          >
            {toggle(
              'takeoff',
              t('chat_notifications_takeoff', 'An episode takes off')
            )}
          </Setting>
          {switches.takeoff && (
            <Setting
              title={t(
                'chat_notifications_factor',
                'How many times the usual views'
              )}
              hint={t(
                'chat_notifications_factor_hint',
                'From 1.5 to 10. It also takes at least 50 views more than usual.'
              )}
            >
              <Input
                label=""
                name="factor"
                type="number"
                disableForm={true}
                removeError={true}
                disabled={!isAdmin}
                className="w-[120px] [&>input]:min-w-0"
                min={1.5}
                max={10}
                step={0.5}
                aria-label={t(
                  'chat_notifications_factor',
                  'How many times the usual views'
                )}
                value={factor}
                onChange={(event) => {
                  setFactor(event.target.value);
                  setChanged(true);
                }}
              />
            </Setting>
          )}
          <Setting
            title={t('chat_notifications_slow', 'An episode starts slowly')}
            hint={t(
              'chat_notifications_slow_hint',
              'After 6 hours it has at most half of the usual views.'
            )}
          >
            {toggle(
              'slowStart',
              t('chat_notifications_slow', 'An episode starts slowly')
            )}
          </Setting>
          <Setting
            title={t('chat_notifications_problems', 'Problems')}
            hint={t(
              'chat_notifications_problems_hint',
              'A post that failed, and a planned post that will probably fail.'
            )}
          >
            {toggle('problems', t('chat_notifications_problems', 'Problems'))}
          </Setting>
        </>
      )}
      {isAdmin && !!data.channels.length && (
        <div className="flex flex-wrap items-center gap-[12px]">
          <Button
            type="button"
            loading={working === 'save'}
            disabled={!changed || !!working}
            onClick={save}
          >
            {t('save', 'Save')}
          </Button>
          <Button
            type="button"
            secondary={true}
            loading={working === 'test'}
            disabled={changed || !data.channel || !!problem || !!working}
            onClick={test}
          >
            {t('chat_notifications_test', 'Send a test message')}
          </Button>
          {changed && (
            <div className="text-[12px] text-textItemBlur">
              {t(
                'chat_notifications_unsaved',
                'Save the changes, then you can send a test message.'
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ChatNotificationsComponent;
