'use client';

import React from 'react';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import dynamic from 'next/dynamic';
import AuthenticationComponent from '@gitroom/frontend/components/settings/authentication.component';
import EmailNotificationsComponent from '@gitroom/frontend/components/settings/email-notifications.component';
import ChatNotificationsComponent from '@gitroom/frontend/components/settings/chat-notifications.component';
import ShortlinkPreferenceComponent from '@gitroom/frontend/components/settings/shortlink-preference.component';
import MediaCleanupComponent from '@gitroom/frontend/components/settings/media-cleanup.component';
import AiSettingsComponent from '@gitroom/frontend/components/settings/ai-settings.component';
import AutoLinkPreviewComponent from '@gitroom/frontend/components/settings/auto-link-preview.component';
import DeleteAccountComponent from '@gitroom/frontend/components/settings/delete-account.component';

const MetricComponent = dynamic(
  () => import('@gitroom/frontend/components/settings/metric.component'),
  {
    ssr: false,
  }
);

export const GlobalSettings = () => {
  const t = useT();
  return (
    <div className="flex flex-col">
      <h3 className="text-[20px]">{t('global_settings', 'Global Settings')}</h3>
      <AuthenticationComponent />
      <MetricComponent />
      <EmailNotificationsComponent />
      <ChatNotificationsComponent />
      <ShortlinkPreferenceComponent />
      <MediaCleanupComponent />
      <AiSettingsComponent />
      <AutoLinkPreviewComponent />
      <DeleteAccountComponent />
    </div>
  );
};
