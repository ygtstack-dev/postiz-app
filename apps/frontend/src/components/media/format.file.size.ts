import i18next from 'i18next';

export const formatFileSize = (bytes: number) => {
  const giga = bytes >= 1e9;
  return new Intl.NumberFormat(i18next.resolvedLanguage, {
    style: 'unit',
    unit: giga ? 'gigabyte' : 'megabyte',
    maximumFractionDigits: 1,
  }).format(giga ? bytes / 1e9 : bytes / 1e6);
};
