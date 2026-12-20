/** The pure parts of team lessons (plan 8a2019f2, P3). */
import { describe, expect, it } from 'vitest';
import { TEAM_LESSON_MAX_CHARS, cleanTeamLessons, newTeamLessons } from './team-lessons';

describe('cleanTeamLessons', () => {
  it('keeps one-line lessons, at most three, each cut to the cap', () => {
    const long = `Always ${'check the folder first and '.repeat(20)}then read.`;
    const out = cleanTeamLessons([
      '  Read the rows  of a sheet\nbefore a vision call. ',
      long,
      'Ask for the drawing index before a search of tag names.',
      'A fourth lesson that is long enough to keep otherwise.',
    ]);
    expect(out).toHaveLength(3);
    expect(out[0]).toBe('Read the rows of a sheet before a vision call.');
    expect(out[1]!.length).toBe(TEAM_LESSON_MAX_CHARS);
  });

  it('drops a lesson with a number, a short one, and anything not text', () => {
    expect(
      cleanTeamLessons([
        'Line 12-PX-004 needs the revision B sheet.',
        'Too short.',
        null,
        { lesson: 'an object is not a lesson, whatever it says inside' },
      ]),
    ).toEqual([]);
    expect(cleanTeamLessons('one lesson as a string is not a list')).toEqual([]);
    expect(cleanTeamLessons(undefined)).toEqual([]);
  });
});

describe('newTeamLessons', () => {
  it('drops a lesson a workspace already holds in other words, and a repeat', () => {
    const known = ['Read the rows of a sheet with the row reader before any vision call.'];
    expect(
      newTeamLessons(known, [
        'Before any vision call, read the rows of a sheet with the row reader.',
        'Ask which workspace a new page belongs in before making it.',
        'Ask which workspace a new page belongs in before making it!',
      ]),
    ).toEqual(['Ask which workspace a new page belongs in before making it.']);
  });
});
