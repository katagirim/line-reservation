// 店舗のタイムゾーンは日本時間(UTC+9、夏時間なし)固定
export const JST_OFFSET = 9 * 3600;
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
const pad = (n: number) => String(n).padStart(2, '0');

export const nowSec = () => Math.floor(Date.now() / 1000);

export function isDateStr(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

/** JSTの日付文字列 → その日の0:00(JST)のUNIX秒 */
export function jstDayStart(date: string): number {
  return Date.parse(date + 'T00:00:00Z') / 1000 - JST_OFFSET;
}

export function jstDateStr(epoch: number): string {
  return new Date((epoch + JST_OFFSET) * 1000).toISOString().slice(0, 10);
}

export function weekdayOf(date: string): number {
  return new Date(date + 'T00:00:00Z').getUTCDay();
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}

export function hhmm(epoch: number): string {
  const d = new Date((epoch + JST_OFFSET) * 1000);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** 例: 1月5日(火) 14:00 */
export function formatJst(epoch: number): string {
  const d = new Date((epoch + JST_OFFSET) * 1000);
  return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日(${WEEKDAYS[d.getUTCDay()]}) ${hhmm(epoch)}`;
}
