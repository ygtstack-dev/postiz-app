import {
  captionProblems,
  captionWords,
} from '@gitroom/helpers/utils/caption.problems';
import { parseSrt } from '@gitroom/helpers/utils/parse.srt';

describe('captionProblems', () => {
  const check = (srt: string, length?: number) =>
    captionProblems(parseSrt(srt), length).map(({ text, problems }) => [
      text,
      problems,
    ]);

  const good = [
    '1\n00:00:01,000 --> 00:00:02,900\nMerhaba',
    '2\n00:00:02,900 --> 00:00:05,000\nNasılsın?',
  ].join('\n\n');

  it('says nothing about good captions', () => {
    expect(check(good)).toEqual([]);
    expect(check(good, 5)).toEqual([]);
    expect(check('')).toEqual([]);
  });

  it('says nothing about an overlap nobody can see', () => {
    // programs that count in frames are off by one
    expect(check(good.replace('00:00:02,900 -->', '00:00:02,860 -->'))).toEqual(
      []
    );
    expect(check(good.replace('00:00:02,900 -->', '00:00:02,800 -->'))).toEqual(
      [['Nasılsın?', ['overlap']]]
    );
  });

  it('reads an odd file quickly', () => {
    const size = 120 * 1024;
    const started = Date.now();
    captionWords('<'.repeat(size));
    captionWords('{\\'.repeat(size / 2));
    parseSrt(`1: ${'1'.repeat(size)} -->\nx`);
    parseSrt('1:1 -->\n'.repeat(size / 8));
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('counts only what viewers read', () => {
    // 1.16 * 25 is a little less than 29 for a computer
    const at = '00:00:00,000 --> 00:00:01,160\n';
    const line = 'ğ'.repeat(29);
    expect(check(`${at}${line}`)).toEqual([]);
    expect(check(`${at}{\\an8}${line}`)).toEqual([]);
    expect(check(`${at}${line.normalize('NFD')}`)).toEqual([]);
    expect(check(`${at}${line}!`)).toEqual([[`${line}!`, ['too_fast']]]);
  });

  it('names the caption with its time as it stands in the file', () => {
    expect(
      captionProblems(
        parseSrt(good.replace('00:00:02,900 -->', '00:00:02,5 -->'))
      )
    ).toEqual([
      {
        time: '00:00:02,5 --> 00:00:05,000',
        text: 'Nasılsın?',
        problems: ['overlap'],
      },
    ]);
  });

  it('finds a caption that ends before it starts or starts before the last one', () => {
    expect(
      check(
        [
          '00:00:10,000 --> 00:00:09,000\nA',
          '00:00:05,000 --> 00:00:07,000\nB',
          '00:00:08,000 --> 00:00:09,000\nC',
        ].join('\n')
      )
    ).toEqual([
      ['A', ['backwards']],
      ['B', ['backwards']],
    ]);
  });

  it('allows 25 characters a second, without marks and line breaks', () => {
    // 1.1 to 3.1 is a little less than two seconds for a computer
    const at = '00:00:01,100 --> 00:00:03,100\n';
    const line = 'ğ'.repeat(25);
    expect(check(`${at}<i>${line}</i>\n${line.slice(1)}`)).toEqual([]);
    expect(check(`${at}${line}\n${line}`)).toEqual([
      [`${line}\n${line}`, ['too_fast']],
    ]);
    expect(check('00:00:01,000 --> 00:00:01,000\nA')).toEqual([
      ['A', ['too_fast']],
    ]);
  });

  it('finds what is shown after the end, only when the length is known', () => {
    const srt = `${good}\n\n3\n00:00:05,000 --> 00:00:07,000\nSon`;
    expect(check(srt)).toEqual([]);
    expect(check(srt, NaN)).toEqual([]);
    expect(check(srt, 6)).toEqual([['Son', ['after_end']]]);
    // files round the end up
    expect(check(srt, 6.7)).toEqual([]);
    expect(check(srt, 4)).toEqual([
      ['Nasılsın?', ['after_end']],
      ['Son', ['after_end']],
    ]);
  });

  it('names every problem of a caption', () => {
    expect(
      check(
        `${good}\n\n3\n00:00:04,000 --> 00:00:05,000\n${'a'.repeat(26)}`,
        3
      )[1]
    ).toEqual(['a'.repeat(26), ['overlap', 'too_fast', 'after_end']]);
  });
});
