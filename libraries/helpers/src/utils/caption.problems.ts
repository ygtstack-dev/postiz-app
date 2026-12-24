import { size } from 'lodash';
import { parseSrt } from '@gitroom/helpers/utils/parse.srt';

export type CaptionProblem = 'backwards' | 'overlap' | 'too_fast' | 'after_end';

const CHARACTERS_A_SECOND = 25;
// files round the end of the last caption up
const END_TOLERANCE = 0.5;
// about a frame, programs that count in frames are off by one
const OVERLAP_TOLERANCE = 0.05;

// Without <i> and {\an8}, the marks for the look and the place of a caption
export const captionWords = (text: string) =>
  text
    .replace(/<[^<>]*>|\{\\[^{}]*\}/g, '')
    .replace(/\s+/g, ' ')
    .trim();

// What viewers would notice in the captions of a video of `length` seconds.
// Each one is compared with the one before it, so one wrong time is not
// reported for all that follow.
export const captionProblems = (
  captions: ReturnType<typeof parseSrt>,
  length?: number
) =>
  captions
    .map(({ time, from, to, text }, index) => {
      const before = captions[index - 1];
      const problems: CaptionProblem[] = [];
      if (to < from || (before && from < before.from)) {
        problems.push('backwards');
      } else if (before && before.to - from > OVERLAP_TOLERANCE) {
        problems.push('overlap');
      }

      const milliseconds = Math.round((to - from) * 1000);
      if (
        milliseconds >= 0 &&
        size(captionWords(text)) * 1000 > milliseconds * CHARACTERS_A_SECOND
      ) {
        problems.push('too_fast');
      }
      if (length && (from >= length || to > length + END_TOLERANCE)) {
        problems.push('after_end');
      }
      return { time, text, problems };
    })
    .filter(({ problems }) => problems.length);
