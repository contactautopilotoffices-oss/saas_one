import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeClashes } from '../../backend/lib/candidates/interview-availability';
import {
  formatLength, formatTime, isBookableDay, lengthFromEnd, monthCells, parseLength, parseTime, toLocal, fromLocal, whenSummary,
} from '../../frontend/components/candidates/interview-time';

test('typed start and end times are read the way HR types them', () => {
  assert.equal(parseTime('11:20', false), 11 * 60 + 20);
  assert.equal(parseTime('1120', false), 11 * 60 + 20);
  assert.equal(parseTime('2pm', false), 14 * 60);
  assert.equal(parseTime('2:30 p', false), 14 * 60 + 30);
  assert.equal(parseTime('14:30', false), 14 * 60 + 30);
  assert.equal(parseTime('2', true), 14 * 60, 'no am/pm keeps the half of the day selected');
  assert.equal(parseTime('12am', false), 0);
  assert.equal(parseTime('12pm', false), 12 * 60);
  assert.equal(parseTime('25:00', false), null);
  assert.equal(parseTime('soon', false), null);
});

test('typed lengths are read in minutes', () => {
  assert.equal(parseLength('50'), 50);
  assert.equal(parseLength('50 min'), 50);
  assert.equal(parseLength('1h'), 60);
  assert.equal(parseLength('1.5h'), 90);
  assert.equal(parseLength('1h 20m'), 80);
  assert.equal(parseLength('1:20'), 80);
  assert.equal(parseLength('90 minutes'), 90);
  assert.equal(parseLength('an hour'), null);
});

test('start, end and length stay linked, and an end before the start is refused', () => {
  assert.deepEqual(lengthFromEnd(660, 710), { length: 50 });
  assert.deepEqual(lengthFromEnd(660, 600), { error: 'The end must be after the start.' });
  assert.deepEqual(lengthFromEnd(600, 600 + 9 * 60), { error: 'An interview is at most 8 hours.' });
  assert.equal(whenSummary('2026-12-18', 660, 60), 'Fri, 18 Dec · 11:00 AM – 12:00 PM (1 h)');
  assert.equal(formatTime(13 * 60 + 5), '1:05 PM');
  assert.equal(formatLength(80), '1 h 20 min');
  assert.equal(toLocal('2026-12-18', 9 * 60 + 30), '2026-12-18T09:30');
  assert.deepEqual(fromLocal('2026-12-18T09:30'), { day: '2026-12-18', minutes: 570 });
});

test('the calendar offers work days only and lays out whole weeks', () => {
  assert.equal(isBookableDay('2026-12-18', '2026-12-17', []), true);
  assert.equal(isBookableDay('2026-12-19', '2026-12-17', []), false, 'Saturday');
  assert.equal(isBookableDay('2026-12-16', '2026-12-17', []), false, 'past');
  assert.equal(isBookableDay('2026-12-25', '2026-12-17', ['2026-12-25']), false, 'holiday');
  const cells = monthCells(2026, 11);
  assert.equal(cells.length % 7, 0);
  assert.equal(cells.filter(c => c.inMonth).length, 31);
  assert.equal(cells[0].day, '2026-11-29');
});

test('a clash names who is busy, with what and when', () => {
  const start = Date.parse('2026-12-18T11:00:00+05:30');
  const text = describeClashes([
    { start, end: start + 3_600_000, kind: 'interview', people: ['p1'], candidate: false, round: 'L1' },
    { start, end: start + 1_800_000, kind: 'meeting', people: ['p1', 'p2'], candidate: true },
  ], new Map([['p1', 'Priya Shah'], ['p2', 'Arjun Rao']]), 'Sanil');
  assert.match(text, /^Priya Shah has an interview \(L1\) 11:00 AM – 12:00 PM \(Fri, 18 Dec\)/);
  assert.match(text, /Sanil, Priya Shah and Arjun Rao have a meeting 11:00 AM – 11:30 AM/);
});
