export type Interval = { start: number; end: number };

/**
 * 1日・1スタッフ分の予約可能な開始時刻(UNIX秒)を返す。
 * 営業時間内に施術が収まり、busy と重ならず、earliest 以降のものだけ。
 */
export function computeSlots(p: {
  dayStart: number;
  openMinute: number;
  closeMinute: number;
  durationMinutes: number;
  slotMinutes: number;
  busy: Interval[];
  earliest: number;
}): number[] {
  const out: number[] = [];
  if (p.slotMinutes <= 0 || p.durationMinutes <= 0) return out;
  for (let m = p.openMinute; m + p.durationMinutes <= p.closeMinute; m += p.slotMinutes) {
    const start = p.dayStart + m * 60;
    const end = start + p.durationMinutes * 60;
    if (start < p.earliest) continue;
    if (p.busy.some((b) => b.start < end && b.end > start)) continue;
    out.push(start);
  }
  return out;
}
