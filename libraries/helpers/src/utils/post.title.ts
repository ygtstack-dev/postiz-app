import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';

// The title in the stored settings of a post, empty without one
export const titleOf = (settings?: string | null) => {
  try {
    return String(JSON.parse(settings || '{}').title || '');
  } catch (err) {
    return '';
  }
};

// by characters, so an emoji or a styled letter is never cut in half
export const excerpt = (content: string | null) =>
  Array.from(stripHtmlValidation('normal', content || '', true))
    .slice(0, 200)
    .join('');
