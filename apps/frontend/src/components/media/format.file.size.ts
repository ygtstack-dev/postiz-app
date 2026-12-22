import i18next from 'i18next';

// rounded down, a limit must not promise more than there is
export const formatFileSize = (bytes: number) => {
  const giga = bytes >= 1e9;
  return new Intl.NumberFormat(i18next.resolvedLanguage, {
    style: 'unit',
    unit: giga ? 'gigabyte' : 'megabyte',
    maximumFractionDigits: 1,
  }).format(Math.floor(bytes / (giga ? 1e8 : 1e5)) / 10);
};
