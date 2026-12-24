import { FC, useCallback, useMemo } from 'react';
import useSWR from 'swr';
import i18next from 'i18next';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  formatMetric,
  formatShare,
} from '@gitroom/frontend/components/platform-analytics/analytics.metric';

interface ViewerCountriesData {
  days: number;
  countries: {
    country: string;
    views: number;
    minutesWatched: number;
    averageWatched: number;
    share: number;
  }[];
  languages: {
    language: string;
    countries: string[];
    share: number;
    own: boolean;
  }[];
}

const COUNTRIES = 8;
const LANGUAGES = 5;
const LANGUAGE_COUNTRIES = 3;

const useViewerCountries = (integrationId: string) => {
  const fetch = useFetch();
  const load = useCallback(async () => {
    const res = await fetch(`/analytics/${integrationId}/countries`);
    if (!res.ok) {
      throw new Error(String(res.status));
    }
    return res.json();
  }, [integrationId]);

  return useSWR<ViewerCountriesData>(
    `analytics-countries-${integrationId}`,
    load,
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      revalidateIfStale: false,
      refreshWhenHidden: false,
      refreshWhenOffline: false,
      shouldRetryOnError: false,
    }
  );
};

// The countries the viewers of a channel were in, and the languages that
// follow from them
export const ViewerCountries: FC<{
  integrationId: string;
  addsLanguages: boolean;
}> = ({ integrationId, addsLanguages }) => {
  const t = useT();
  const { data, error, isLoading } = useViewerCountries(integrationId);
  const countries = (data?.countries || []).slice(0, COUNTRIES);
  const own = data?.languages.find((language) => language.own);
  const others = (data?.languages || [])
    .filter((language) => !language.own)
    .slice(0, LANGUAGES);
  const highest = countries[0]?.share || 1;
  const locale = i18next.resolvedLanguage || 'en';
  const [country, language] = useMemo(
    () =>
      (['region', 'language'] as const).map((type) => {
        const names = new Intl.DisplayNames([locale], { type });
        return (code: string) => names.of(code) || code;
      }),
    [locale]
  );

  return (
    <div className="flex flex-col gap-[12px] p-[16px] bg-newTableHeader border border-newTableBorder rounded-[12px] min-w-0">
      <div className="flex items-baseline justify-between gap-[12px]">
        <div className="text-[15px] font-[600]">
          {t('analytics_countries', 'Where your viewers are')}
        </div>
        {!!countries.length && (
          <div className="text-[13px] text-textItemBlur">
            {t('analytics_countries_days', 'Last {{value}} days', {
              value: data!.days,
            })}
          </div>
        )}
      </div>
      {isLoading ? (
        [0, 1, 2].map((row) => (
          <div
            key={row}
            className="h-[32px] rounded-[6px] bg-newBgLineColor animate-pulse"
          />
        ))
      ) : error ? (
        <div className="text-[14px] text-textItemBlur">
          {t(
            'analytics_countries_error',
            "The countries couldn't be loaded. Try again in a few minutes."
          )}
        </div>
      ) : !countries.length ? (
        <div className="text-[14px] text-textItemBlur">
          {t(
            'analytics_countries_empty',
            'There are no views with a known country in the last {{value}} days.',
            { value: data?.days }
          )}
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-[4px]">
            {countries.map((row) => (
              <div
                key={row.country}
                className="relative flex items-center gap-[12px] min-h-[32px] px-[10px] text-[14px] mobile:flex-wrap mobile:gap-y-0 mobile:py-[6px]"
              >
                <div
                  className="absolute inset-y-0 start-0 rounded-[6px] bg-[#612bd3]/15"
                  style={{
                    width: `${Math.max((row.share / highest) * 100, 2)}%`,
                  }}
                />
                <div className="relative flex-1 min-w-0 truncate">
                  {country(row.country)}
                </div>
                <div className="relative text-[13px] text-textItemBlur tabular-nums mobile:order-last mobile:w-full">
                  {t(
                    'analytics_countries_watched',
                    '{{minutes}} min, {{share}} of a video on average',
                    {
                      minutes: formatMetric(row.minutesWatched, {}),
                      share: formatShare(row.averageWatched),
                    }
                  )}
                </div>
                <div
                  className="relative w-[52px] text-end tabular-nums"
                  title={t('analytics_countries_views', '{{value}} views', {
                    value: formatMetric(row.views, {}, false),
                  })}
                >
                  {formatShare(row.share, row.share < 0.1 ? 1 : 0)}
                </div>
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-[8px] pt-[12px] border-t border-newTableBorder text-[14px]">
            <div className="text-[12px] font-[500] uppercase tracking-[0.04em] text-textItemBlur">
              {t(
                'analytics_countries_languages',
                'Languages worth a translation'
              )}
            </div>
            {others.length ? (
              others.map((row) => (
                <div
                  key={row.language}
                  className="flex items-baseline justify-between gap-[12px]"
                >
                  <div className="min-w-0">
                    <span className="font-[500]">{language(row.language)}</span>{' '}
                    <span className="text-[13px] text-textItemBlur">
                      {row.countries
                        .slice(0, LANGUAGE_COUNTRIES)
                        .map(country)
                        .join(', ')}
                      {row.countries.length > LANGUAGE_COUNTRIES &&
                        ` +${row.countries.length - LANGUAGE_COUNTRIES}`}
                    </span>
                  </div>
                  <div className="tabular-nums">
                    {formatShare(row.share, row.share < 0.1 ? 1 : 0)}
                  </div>
                </div>
              ))
            ) : (
              <div className="text-textItemBlur">
                {t(
                  'analytics_countries_no_languages',
                  'Nearly all of your viewers are where the language of the channel is spoken.'
                )}
              </div>
            )}
            {own && (
              <div className="text-[13px] text-textItemBlur">
                {t(
                  'analytics_countries_own',
                  'Language of the channel: {{language}}, with {{share}} of the views with a known country.',
                  {
                    language: language(own.language),
                    share: formatShare(own.share),
                  }
                )}
              </div>
            )}
            <div className="text-[13px] text-textItemBlur">
              {t(
                'analytics_countries_note',
                'A country is not a language: some of the viewers abroad may speak the language of your channel.'
              )}
              {addsLanguages && !!others.length && (
                <>
                  {' '}
                  {t(
                    'analytics_countries_add',
                    'You add a language to a published video in the calendar, with “{{button}}” on its post.',
                    { button: t('add_languages', 'Add languages') }
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
