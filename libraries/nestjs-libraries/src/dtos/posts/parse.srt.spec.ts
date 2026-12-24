import { parseSrt } from '@gitroom/helpers/utils/parse.srt';

const time = (second: number) =>
  `00:00:0${second},000 --> 00:00:0${second},900`;

describe('parseSrt', () => {
  it.each([
    [
      'the usual file',
      `1\n${time(1)}\nA\nB\n\n2\n${time(2)}\nC\n`,
      ['A\nB', 'C'],
    ],
    [
      'a byte order mark and Windows line ends',
      `\uFEFF1\r\n${time(1)}\r\nA\r\n\r\n2\r\n${time(2)}\r\nC`,
      ['A', 'C'],
    ],
    [
      'a blank line after the number',
      `1\n\n${time(1)}\nA\n\n2\n\n${time(2)}\nC\n`,
      ['A', 'C'],
    ],
    [
      'no numbers and no blank lines',
      `${time(1)}\nA\n${time(2)}\nC\n`,
      ['A', 'C'],
    ],
    [
      'a blank line inside of a text',
      `1\n${time(1)}\nA\n\nB\n\n2\n${time(2)}\nC\n`,
      ['A\nB', 'C'],
    ],
    [
      'a number as the text',
      `1\n${time(1)}\n1984\n\n2\n${time(2)}\n7\n`,
      ['1984', '7'],
    ],
    ['an empty caption', `1\n${time(1)}\n\n2\n${time(2)}\nC\n`, ['C']],
    [
      'a header',
      `WEBVTT\n\n1\n${time(1)}\n10\n\n2\n${time(2)}\nC\n`,
      ['10', 'C'],
    ],
    [
      'an arrow in the text',
      `1\n${time(1)}\na --> b\n\n2\n${time(2)}\nC\n`,
      ['a --> b', 'C'],
    ],
    [
      'a space in the time',
      `1\n00:00:01, 000 --> 00:00:01, 900\nA\n\n2\n${time(2)}\nC\n`,
      ['A', 'C'],
    ],
    ['nothing', '', []],
    ['a text without captions', 'hello', []],
  ])('reads %s', (_, srt, texts) => {
    expect(parseSrt(srt).map(({ text }) => text)).toEqual(texts);
  });

  it.each([
    ['01:02:03,500 --> 01:02:04,25', 3723.5, 3724.25],
    ['00:00:01, 000 --> 00:00:01, 900', 1, 1.9],
    ['02:03.040 --> 02:05', 123.04, 125],
  ])('gives the seconds of %s', (line, from, to) => {
    expect(parseSrt(`${line}\nA`)).toEqual([
      { time: line, from, to, text: 'A' },
    ]);
  });
});
