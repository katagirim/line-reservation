import { pushText } from './lib/line';
import { formatJst, nowSec } from './lib/time';
import type { Env } from './types';

/** リマインド時刻を過ぎた未送信の予約にLINEで通知する(Cronから毎時実行) */
export async function sendReminders(env: Env): Promise<number> {
  const now = nowSec();
  const rows = (
    await env.DB.prepare(
      `SELECT r.id, r.line_user_id, r.start_at, m.name AS menu_name, s.name AS staff_name
       FROM reservations r JOIN menus m ON m.id = r.menu_id JOIN staff s ON s.id = r.staff_id
       WHERE r.status = 'confirmed' AND r.line_user_id IS NOT NULL
         AND r.reminded_at IS NULL AND r.reminder_at <= ? AND r.start_at > ?
       ORDER BY r.start_at LIMIT 200`,
    )
      .bind(now, now)
      .all<{ id: number; line_user_id: string; start_at: number; menu_name: string; staff_name: string }>()
  ).results;

  let sent = 0;
  for (const r of rows) {
    const ok = await pushText(
      env,
      r.line_user_id,
      `【ご予約のリマインド】\n\n日時: ${formatJst(r.start_at)}\nメニュー: ${r.menu_name}\n担当: ${r.staff_name}\n\nご来店をお待ちしております。変更・キャンセルはメニューの「予約の確認」からお願いします。`,
    );
    if (ok) {
      await env.DB.prepare('UPDATE reservations SET reminded_at = ? WHERE id = ?').bind(now, r.id).run();
      sent++;
    }
  }
  return sent;
}
