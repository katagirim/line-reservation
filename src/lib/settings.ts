export const SETTING_DEFAULTS = {
  slot_minutes: 30, // 予約枠の刻み(分)
  lead_minutes: 60, // 何分前まで予約を受け付けるか
  max_days_ahead: 60, // 何日先まで予約可能か
  cancel_deadline_hours: 3, // お客様がキャンセルできる期限(開始の何時間前まで)
  reminder_hour: 18, // 前日の何時(JST)にリマインドを送るか
  max_active_per_user: 3, // 1人が同時に持てる予約数
};
export type Settings = typeof SETTING_DEFAULTS;

export async function loadSettings(db: D1Database): Promise<Settings> {
  const rows = (await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>()).results;
  const s: Settings = { ...SETTING_DEFAULTS };
  for (const r of rows) {
    const n = Number(r.value);
    if (r.key in s && Number.isFinite(n)) s[r.key as keyof Settings] = n;
  }
  return s;
}
