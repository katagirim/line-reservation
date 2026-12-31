import { HttpError, type Env, type Menu, type Reservation, type Staff } from '../types';
import { deleteEvent, freeBusy, gcalEnabled, insertEvent } from './gcal';
import { pushText } from './line';
import { loadSettings } from './settings';
import { computeSlots, type Interval } from './slots';
import { addDays, formatJst, hhmm, jstDateStr, jstDayStart, nowSec, weekdayOf } from './time';

export type Slot = { start_at: number; time: string; staff_ids: number[] };

/** スタッフごとの予約不可時間帯(既存予約・休業/不在・Googleカレンダーの予定) */
async function loadBusy(env: Env, staff: Staff[], from: number, to: number): Promise<Map<number, Interval[]>> {
  const busy = new Map<number, Interval[]>(staff.map((s) => [s.id, []]));
  const ids = staff.map((s) => s.id);
  const ph = ids.map(() => '?').join(',');

  const [res, clo] = await env.DB.batch<{ staff_id: number | null; start_at: number; end_at: number }>([
    env.DB.prepare(
      `SELECT staff_id, start_at, end_at FROM reservations
       WHERE status='confirmed' AND staff_id IN (${ph}) AND start_at < ? AND end_at > ?`,
    ).bind(...ids, to, from),
    env.DB.prepare(
      `SELECT staff_id, start_at, end_at FROM closures
       WHERE (staff_id IS NULL OR staff_id IN (${ph})) AND start_at < ? AND end_at > ?`,
    ).bind(...ids, to, from),
  ]);
  for (const r of [...res.results, ...clo.results]) {
    const iv = { start: r.start_at, end: r.end_at };
    if (r.staff_id === null) busy.forEach((list) => list.push(iv));
    else busy.get(r.staff_id)?.push(iv);
  }

  const withCal = staff.filter((s) => s.google_calendar_id);
  if (gcalEnabled(env) && withCal.length) {
    try {
      const fb = await freeBusy(env, withCal.map((s) => s.google_calendar_id!), from, to);
      for (const s of withCal) busy.get(s.id)!.push(...(fb[s.google_calendar_id!] ?? []));
    } catch (e) {
      // Google側の障害で予約受付を止めない(DB上の予約による重複防止は常に有効)
      console.error('freeBusy failed', e);
    }
  }
  return busy;
}

export async function getAvailability(
  env: Env,
  p: { date: string; menu: Menu; staffId?: number | null; now: number; admin?: boolean },
): Promise<Slot[]> {
  const s = await loadSettings(env.DB);
  if (!p.admin) {
    const today = jstDateStr(p.now);
    if (p.date < today || p.date > addDays(today, s.max_days_ahead)) return [];
  }
  const bh = await env.DB.prepare('SELECT * FROM business_hours WHERE weekday = ?')
    .bind(weekdayOf(p.date))
    .first<{ open_minute: number; close_minute: number; is_closed: number }>();
  if (!bh || bh.is_closed) return [];

  let staff = (await env.DB.prepare('SELECT * FROM staff WHERE is_active = 1 ORDER BY sort_order, id').all<Staff>()).results;
  if (p.staffId) staff = staff.filter((x) => x.id === p.staffId);
  if (!staff.length) return [];

  const dayStart = jstDayStart(p.date);
  const busy = await loadBusy(env, staff, dayStart, dayStart + 86400);
  const earliest = p.admin ? 0 : p.now + s.lead_minutes * 60;

  const bySlot = new Map<number, number[]>();
  for (const st of staff) {
    const starts = computeSlots({
      dayStart,
      openMinute: bh.open_minute,
      closeMinute: bh.close_minute,
      durationMinutes: p.menu.duration_minutes,
      slotMinutes: s.slot_minutes,
      busy: busy.get(st.id)!,
      earliest,
    });
    for (const t of starts) bySlot.set(t, [...(bySlot.get(t) ?? []), st.id]);
  }
  return [...bySlot.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([start_at, staff_ids]) => ({ start_at, time: hhmm(start_at), staff_ids }));
}

export async function getActiveMenu(env: Env, id: number): Promise<Menu> {
  const menu = await env.DB.prepare('SELECT * FROM menus WHERE id = ? AND is_active = 1').bind(id).first<Menu>();
  if (!menu) throw new HttpError(400, 'メニューが見つかりません');
  return menu;
}

export async function createReservation(
  env: Env,
  ctx: { waitUntil(p: Promise<unknown>): void },
  p: {
    lineUserId: string | null;
    customerName: string;
    menuId: number;
    staffId: number | null;
    startAt: number;
    note: string | null;
    admin?: boolean;
  },
): Promise<Reservation> {
  const now = nowSec();
  const settings = await loadSettings(env.DB);
  const menu = await getActiveMenu(env, p.menuId);

  if (p.lineUserId && !p.admin) {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM reservations WHERE line_user_id = ? AND status = 'confirmed' AND end_at > ?",
    )
      .bind(p.lineUserId, now)
      .first<{ n: number }>();
    if ((row?.n ?? 0) >= settings.max_active_per_user) {
      throw new HttpError(409, `同時にご予約いただけるのは${settings.max_active_per_user}件までです`);
    }
  }

  // 空き枠を再計算して検証(営業時間・休業・リードタイム・カレンダー予定)
  const slots = await getAvailability(env, {
    date: jstDateStr(p.startAt),
    menu,
    staffId: p.staffId,
    now,
    admin: p.admin,
  });
  const slot = slots.find((s) => s.start_at === p.startAt);
  if (!slot) throw new HttpError(409, 'この時間は予約できなくなりました。別の時間をお選びください');

  const endAt = p.startAt + menu.duration_minutes * 60;
  // 前日の指定時刻にリマインド。予約時点でその時刻を過ぎていれば送らない
  const remindAt = jstDayStart(jstDateStr(p.startAt)) - 86400 + settings.reminder_hour * 3600;
  const reminderAt = p.lineUserId && remindAt > now ? remindAt : null;

  // 重複チェックとINSERTを1文で行い、同時予約によるダブルブッキングを防ぐ
  let id: number | null = null;
  let staffId = 0;
  for (const candidate of slot.staff_ids) {
    const r = await env.DB.prepare(
      `INSERT INTO reservations
         (line_user_id, customer_name, staff_id, menu_id, start_at, end_at, status, note, reminder_at, created_at)
       SELECT ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM reservations
         WHERE staff_id = ? AND status = 'confirmed' AND start_at < ? AND end_at > ?
       )`,
    )
      .bind(p.lineUserId, p.customerName, candidate, menu.id, p.startAt, endAt, p.note, reminderAt, now, candidate, endAt, p.startAt)
      .run();
    if (r.meta.changes === 1) {
      id = r.meta.last_row_id;
      staffId = candidate;
      break;
    }
  }
  if (id === null) throw new HttpError(409, 'この時間は予約できなくなりました。別の時間をお選びください');

  const staff = (await env.DB.prepare('SELECT * FROM staff WHERE id = ?').bind(staffId).first<Staff>())!;

  if (gcalEnabled(env) && staff.google_calendar_id) {
    try {
      const eventId = await insertEvent(env, staff.google_calendar_id, {
        summary: `${p.customerName}様 ${menu.name}`,
        description: [`予約ID: ${id}`, p.note ? `備考: ${p.note}` : ''].filter(Boolean).join('\n'),
        start: p.startAt,
        end: endAt,
      });
      await env.DB.prepare('UPDATE reservations SET google_event_id = ? WHERE id = ?').bind(eventId, id).run();
    } catch (e) {
      console.error('insertEvent failed', e);
    }
  }

  if (p.lineUserId) {
    ctx.waitUntil(
      pushText(
        env,
        p.lineUserId,
        `ご予約を承りました。\n\n日時: ${formatJst(p.startAt)}\nメニュー: ${menu.name}\n担当: ${staff.name}\n\nご来店をお待ちしております。`,
      ),
    );
  }
  return (await env.DB.prepare('SELECT * FROM reservations WHERE id = ?').bind(id).first<Reservation>())!;
}

export async function cancelReservation(
  env: Env,
  ctx: { waitUntil(p: Promise<unknown>): void },
  p: { id: number; lineUserId?: string; admin?: boolean },
): Promise<void> {
  const now = nowSec();
  const r = await env.DB.prepare('SELECT * FROM reservations WHERE id = ?').bind(p.id).first<Reservation>();
  if (!r || (!p.admin && r.line_user_id !== p.lineUserId)) throw new HttpError(404, '予約が見つかりません');
  if (r.status !== 'confirmed') throw new HttpError(409, 'この予約はすでにキャンセルされています');
  if (!p.admin) {
    const { cancel_deadline_hours } = await loadSettings(env.DB);
    if (now > r.start_at - cancel_deadline_hours * 3600) {
      throw new HttpError(409, 'キャンセル期限を過ぎています。お手数ですが店舗まで直接ご連絡ください');
    }
  }
  const upd = await env.DB.prepare(
    "UPDATE reservations SET status = 'cancelled', cancelled_at = ? WHERE id = ? AND status = 'confirmed'",
  )
    .bind(now, p.id)
    .run();
  if (upd.meta.changes !== 1) throw new HttpError(409, 'この予約はすでにキャンセルされています');

  const staff = await env.DB.prepare('SELECT * FROM staff WHERE id = ?').bind(r.staff_id).first<Staff>();
  if (gcalEnabled(env) && staff?.google_calendar_id && r.google_event_id) {
    ctx.waitUntil(
      deleteEvent(env, staff.google_calendar_id, r.google_event_id).catch((e) => console.error('deleteEvent failed', e)),
    );
  }
  if (r.line_user_id) {
    const text = p.admin
      ? `店舗の都合により、下記のご予約をキャンセルさせていただきました。\n\n日時: ${formatJst(r.start_at)}\n\nご迷惑をおかけし申し訳ございません。`
      : `ご予約をキャンセルしました。\n\n日時: ${formatJst(r.start_at)}\n\nまたのご利用をお待ちしております。`;
    ctx.waitUntil(pushText(env, r.line_user_id, text));
  }
}
