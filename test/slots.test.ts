import { describe, expect, it } from 'vitest';
import { computeSlots } from '../src/lib/slots';
import { addDays, formatJst, hhmm, isDateStr, jstDateStr, jstDayStart, weekdayOf } from '../src/lib/time';

const dayStart = jstDayStart('2027-01-05'); // 火曜
const base = { dayStart, openMinute: 600, closeMinute: 720, durationMinutes: 60, slotMinutes: 30, busy: [], earliest: 0 };
const at = (h: number, m = 0) => dayStart + h * 3600 + m * 60;

describe('time', () => {
  it('JSTの日付と時刻を相互変換する', () => {
    expect(new Date(dayStart * 1000).toISOString()).toBe('2027-01-04T15:00:00.000Z');
    expect(jstDateStr(dayStart)).toBe('2027-01-05');
    expect(jstDateStr(dayStart - 1)).toBe('2027-01-04');
    expect(hhmm(at(14, 30))).toBe('14:30');
    expect(formatJst(at(14))).toBe('1月5日(火) 14:00');
    expect(weekdayOf('2027-01-05')).toBe(2);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
  it('不正な日付を弾く', () => {
    expect(isDateStr('2027-02-28')).toBe(true);
    expect(isDateStr('2027-02-31')).toBe(false);
    expect(isDateStr('2027-1-5')).toBe(false);
  });
});

describe('computeSlots', () => {
  it('営業時間内に収まる枠だけ返す', () => {
    expect(computeSlots(base).map(hhmm)).toEqual(['10:00', '10:30', '11:00']);
  });
  it('既存予約と重なる枠を除く(隣接は可)', () => {
    const busy = [{ start: at(11), end: at(12) }];
    expect(computeSlots({ ...base, closeMinute: 840, busy }).map(hhmm)).toEqual(['10:00', '12:00', '12:30', '13:00']);
  });
  it('受付締切より前の枠を除く', () => {
    expect(computeSlots({ ...base, earliest: at(10, 15) }).map(hhmm)).toEqual(['10:30', '11:00']);
  });
  it('施術時間が営業時間より長ければ空', () => {
    expect(computeSlots({ ...base, durationMinutes: 180 })).toEqual([]);
  });
});
