import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { cancelReservation, createReservation, getActiveMenu, getAvailability } from '../lib/reservations';
import { SETTING_DEFAULTS, loadSettings } from '../lib/settings';
import { isDateStr, jstDayStart, nowSec } from '../lib/time';
import { HttpError, type Env } from '../types';

const COOKIE = 'admin_session';
const SESSION_TTL = 12 * 3600;
const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function hmac(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}

/** 長さ・内容による時間差が出ないよう、ハッシュ同士を比較する */
async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', enc.encode(s))));
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export const admin = new Hono<{ Bindings: Env }>();

admin.post('/login', async (c) => {
  const { password } = await c.req.json<{ password?: string }>().catch(() => ({ password: undefined }));
  if (!c.env.ADMIN_PASSWORD || !c.env.SESSION_SECRET || typeof password !== 'string' || !(await safeEqual(password, c.env.ADMIN_PASSWORD))) {
    throw new HttpError(401, 'パスワードが違います');
  }
  const exp = String(nowSec() + SESSION_TTL);
  setCookie(c, COOKIE, `${exp}.${await hmac(c.env.SESSION_SECRET, exp)}`, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Strict',
    path: '/admin',
    maxAge: SESSION_TTL,
  });
  return c.json({ ok: true });
});

admin.post('/logout', (c) => {
  deleteCookie(c, COOKIE, { path: '/admin' });
  return c.json({ ok: true });
});

admin.use('*', async (c, next) => {
  const [exp, sig] = (getCookie(c, COOKIE) ?? '').split('.');
  const valid =
    !!exp && !!sig && !!c.env.SESSION_SECRET && Number(exp) > nowSec() && (await safeEqual(sig, await hmac(c.env.SESSION_SECRET, exp)));
  if (!valid) throw new HttpError(401, 'ログインが必要です');
  await next();
});

admin.get('/me', (c) => c.json({ ok: true }));

const body = async (c: { req: { json<T>(): Promise<T> } }) =>
  c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v: unknown, msg = 'パラメータが不正です') => {
  const n = Number(v);
  if (v === null || v === undefined || v === '' || !Number.isInteger(n)) throw new HttpError(400, msg);
  return n;
};

// ---- 予約 ----
admin.get('/reservations', async (c) => {
  const date = c.req.query('date');
  if (!isDateStr(date)) throw new HttpError(400, '日付が不正です');
  const from = jstDayStart(date);
  const rows = await c.env.DB.prepare(
    `SELECT r.id, r.customer_name, r.start_at, r.end_at, r.status, r.note, r.line_user_id IS NOT NULL AS via_line,
            m.name AS menu_name, s.name AS staff_name
     FROM reservations r JOIN menus m ON m.id = r.menu_id JOIN staff s ON s.id = r.staff_id
     WHERE r.start_at >= ? AND r.start_at < ? ORDER BY r.start_at, s.sort_order`,
  )
    .bind(from, from + 86400)
    .all();
  return c.json({ reservations: rows.results });
});

admin.get('/availability', async (c) => {
  const date = c.req.query('date');
  if (!isDateStr(date)) throw new HttpError(400, '日付が不正です');
  const menu = await getActiveMenu(c.env, int(c.req.query('menu_id')));
  const staffId = Number(c.req.query('staff_id')) || null;
  const slots = await getAvailability(c.env, { date, menu, staffId, now: nowSec(), admin: true });
  return c.json({ slots: slots.map(({ start_at, time }) => ({ start_at, time })) });
});

admin.post('/reservations', async (c) => {
  const b = await body(c);
  const name = str(b.customer_name, 50);
  if (!name) throw new HttpError(400, 'お客様名を入力してください');
  const r = await createReservation(c.env, c.executionCtx, {
    lineUserId: null,
    customerName: name,
    menuId: int(b.menu_id),
    staffId: b.staff_id ? int(b.staff_id) : null,
    startAt: int(b.start_at),
    note: str(b.note, 500) || null,
    admin: true,
  });
  return c.json({ id: r.id }, 201);
});

admin.post('/reservations/:id/cancel', async (c) => {
  await cancelReservation(c.env, c.executionCtx, { id: int(c.req.param('id')), admin: true });
  return c.json({ ok: true });
});

// ---- スタッフ ----
admin.get('/staff', async (c) =>
  c.json({ staff: (await c.env.DB.prepare('SELECT * FROM staff ORDER BY sort_order, id').all()).results }),
);

admin.post('/staff', async (c) => {
  const b = await body(c);
  const name = str(b.name, 50);
  if (!name) throw new HttpError(400, '名前を入力してください');
  await c.env.DB.prepare('INSERT INTO staff (name, google_calendar_id, sort_order) VALUES (?, ?, ?)')
    .bind(name, str(b.google_calendar_id) || null, Number(b.sort_order) || 0)
    .run();
  return c.json({ ok: true }, 201);
});

admin.put('/staff/:id', async (c) => {
  const b = await body(c);
  const name = str(b.name, 50);
  if (!name) throw new HttpError(400, '名前を入力してください');
  await c.env.DB.prepare('UPDATE staff SET name = ?, google_calendar_id = ?, is_active = ?, sort_order = ? WHERE id = ?')
    .bind(name, str(b.google_calendar_id) || null, b.is_active ? 1 : 0, Number(b.sort_order) || 0, int(c.req.param('id')))
    .run();
  return c.json({ ok: true });
});

// ---- メニュー ----
admin.get('/menus', async (c) =>
  c.json({ menus: (await c.env.DB.prepare('SELECT * FROM menus ORDER BY sort_order, id').all()).results }),
);

const menuFields = (b: Record<string, unknown>) => {
  const name = str(b.name, 50);
  const duration = int(b.duration_minutes, '所要時間を入力してください');
  if (!name) throw new HttpError(400, 'メニュー名を入力してください');
  if (duration < 5 || duration > 600) throw new HttpError(400, '所要時間は5〜600分で入力してください');
  const price = b.price === '' || b.price === null || b.price === undefined ? null : int(b.price);
  return { name, duration, price, sort: Number(b.sort_order) || 0 };
};

admin.post('/menus', async (c) => {
  const f = menuFields(await body(c));
  await c.env.DB.prepare('INSERT INTO menus (name, duration_minutes, price, sort_order) VALUES (?, ?, ?, ?)')
    .bind(f.name, f.duration, f.price, f.sort)
    .run();
  return c.json({ ok: true }, 201);
});

admin.put('/menus/:id', async (c) => {
  const b = await body(c);
  const f = menuFields(b);
  await c.env.DB.prepare('UPDATE menus SET name = ?, duration_minutes = ?, price = ?, is_active = ?, sort_order = ? WHERE id = ?')
    .bind(f.name, f.duration, f.price, b.is_active ? 1 : 0, f.sort, int(c.req.param('id')))
    .run();
  return c.json({ ok: true });
});

// ---- 営業時間 ----
admin.get('/business-hours', async (c) =>
  c.json({ hours: (await c.env.DB.prepare('SELECT * FROM business_hours ORDER BY weekday').all()).results }),
);

admin.put('/business-hours', async (c) => {
  const b = await body(c);
  const hours = Array.isArray(b.hours) ? (b.hours as Record<string, unknown>[]) : [];
  const stmts = hours.map((h) => {
    const weekday = int(h.weekday);
    const open = int(h.open_minute);
    const close = int(h.close_minute);
    if (weekday < 0 || weekday > 6 || open < 0 || close > 1440 || open >= close) {
      throw new HttpError(400, '営業時間が不正です(開店は閉店より前にしてください)');
    }
    return c.env.DB.prepare(
      `INSERT INTO business_hours (weekday, open_minute, close_minute, is_closed) VALUES (?, ?, ?, ?)
       ON CONFLICT(weekday) DO UPDATE SET open_minute = excluded.open_minute,
         close_minute = excluded.close_minute, is_closed = excluded.is_closed`,
    ).bind(weekday, open, close, h.is_closed ? 1 : 0);
  });
  if (stmts.length) await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

// ---- 臨時休業・スタッフ不在 ----
admin.get('/closures', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT c.*, s.name AS staff_name FROM closures c LEFT JOIN staff s ON s.id = c.staff_id
     WHERE c.end_at > ? ORDER BY c.start_at`,
  )
    .bind(nowSec())
    .all();
  return c.json({ closures: rows.results });
});

admin.post('/closures', async (c) => {
  const b = await body(c);
  const start = int(b.start_at, '開始日時を入力してください');
  const end = int(b.end_at, '終了日時を入力してください');
  if (start >= end) throw new HttpError(400, '終了は開始より後にしてください');
  await c.env.DB.prepare('INSERT INTO closures (staff_id, start_at, end_at, note) VALUES (?, ?, ?, ?)')
    .bind(b.staff_id ? int(b.staff_id) : null, start, end, str(b.note) || null)
    .run();
  return c.json({ ok: true }, 201);
});

admin.delete('/closures/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM closures WHERE id = ?').bind(int(c.req.param('id'))).run();
  return c.json({ ok: true });
});

// ---- 設定 ----
admin.get('/settings', async (c) => c.json({ settings: await loadSettings(c.env.DB) }));

admin.put('/settings', async (c) => {
  const b = await body(c);
  const stmts = [];
  for (const key of Object.keys(SETTING_DEFAULTS)) {
    if (!(key in b)) continue;
    const n = int(b[key]);
    if (n < 0 || (key === 'slot_minutes' && n < 5) || (key === 'reminder_hour' && n > 23)) {
      throw new HttpError(400, `設定値が不正です: ${key}`);
    }
    stmts.push(
      c.env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(
        key,
        String(n),
      ),
    );
  }
  if (stmts.length) await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});
