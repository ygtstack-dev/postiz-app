'use client';

import { FC, useEffect, useState } from 'react';
import { useCustomProviderFunction } from '@gitroom/frontend/components/launches/helpers/use.custom.provider.function';
import { Select } from '@gitroom/react/form/select';
import { useSettings } from '@gitroom/frontend/components/launches/helpers/use.values';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
export const YoutubePlaylist: FC<{
  name: string;
  onChange: (event: {
    target: {
      value: string;
      name: string;
    };
  }) => void;
}> = (props) => {
  const { onChange, name } = props;
  const t = useT();

  const customFunc = useCustomProviderFunction();
  const [playlists, setPlaylists] = useState<undefined | any[]>();
  const { getValues } = useSettings();
  const [current, setCurrent] = useState<string | undefined>();
  const onChangeInner = (event: {
    target: {
      value: string;
      name: string;
    };
  }) => {
    setCurrent(event.target.value);
    onChange(event);
  };
  useEffect(() => {
    customFunc
      .get('playlists')
      .then((data) => setPlaylists(Array.isArray(data) ? data : []))
      .catch(() => setPlaylists([]));
    const settings = getValues()[props.name];
    if (settings) {
      setCurrent(settings);
    }
  }, []);
  // the stored playlist can always be taken out, also when YouTube does not
  // list it
  if (!playlists?.length && !(playlists && current)) {
    return null;
  }
  return (
    <Select
      name={name}
      label={t('youtube_playlist', 'Playlist')}
      onChange={onChangeInner}
      value={current}
    >
      <option value="">{t('youtube_no_playlist', 'No playlist')}</option>
      {!!current && !playlists.some((playlist) => playlist.id === current) && (
        <option value={current}>
          {t('youtube_playlist_unlisted', 'Playlist {{id}} (not in the list)', {
            id: current,
          })}
        </option>
      )}
      {playlists.map((playlist: any) => (
        <option key={playlist.id} value={playlist.id}>
          {playlist.name}
        </option>
      ))}
    </Select>
  );
};
