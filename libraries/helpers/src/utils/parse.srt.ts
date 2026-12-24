import { last } from 'lodash';

const seconds = (time = '') => {
  const [, hours, minutes, whole, part] =
    time.match(/(?:(\d{1,3}):)?(\d{1,3}):(\d{1,3})(?:[.,][ \t]*(\d{1,3}))?/) ||
    [];
  return (
    Number(hours || 0) * 3600 +
    Number(minutes || 0) * 60 +
    Number(whole || 0) +
    Number((part || '0').padEnd(3, '0')) / 1000
  );
};

// The captions with their timings, a blank line inside of a text is dropped
export const parseSrt = (srt: string) => {
  const [head, ...blocks] = `\n${srt
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')}`.split(/\n(?=[ \t]*\d+:[\d:., \t]+-->)/);
  const isNumber = (line = '') => /^\s*\d+\s*$/.test(line);
  const numbered = isNumber(last(head.trim().split('\n')));
  return blocks
    .map((block, index) => {
      const [time, ...text] = block.split('\n');
      const lines = text.filter((line) => line.trim());
      // the number of the next one stands at the end
      if (numbered && index < blocks.length - 1 && isNumber(last(lines))) {
        lines.pop();
      }
      const [from, to] = time.split('-->');
      return {
        time: time.trim(),
        // in seconds
        from: seconds(from),
        to: seconds(to),
        text: lines.join('\n'),
      };
    })
    .filter(({ text }) => text);
};
