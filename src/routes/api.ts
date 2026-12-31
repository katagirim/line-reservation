import { Hono } from 'hono';
import { verifyIdToken } from '../lib/line';
import { cancelReservation, createReservation, getActiveMenu, getAvailability } from '../lib/reservations';
import { loadSettings } from '../lib/settings';
import { isDateStr, nowSec } from '../lib/time';
import { HttpError, type Env } from '../types';

type Vars = { userId: string; lineName: string };
export const api = new Hono<{ Bindings: Env; Variables: Vars }>();

api.get('/config', (c) =>
  c.json({ liffId: c.env.LIFF_ID, shopName: c.env.SHOP_NAME ?? '', devMode: c.env.DEV_AUTH_BYPASS === '1' }),
);

// 以降はLIFFのIDトークンで本人確認
api.use('*', async (c, next) => {
  const devUser = c.env.DEV_AUTH_BYPASS === '1' ? c.req.header('x-dev-user') : undefined;
  if (devUser) {
    c.set('userId', devUser);
    c.set('lineName', 'テストユーザー');
  } else {
    const token = c.req.header('authorization')?.replace(/^Bearer /, '');
    const user = token ? await verifyIdToken(c.env, token) : null;
    if (!user) throw new HttpError(401, 'ログインの有効期限が切れました。画面を開き直してください');
    c.set('userId', user.userId);
    c.set('lineName', user.name);
  }
  await next();
});

api.get('/bootstrap', async (c) => {
  const [menus, staff, customer] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT id, name, duration_minutes, price FROM menus WHERE is_active = 1 ORDER BY sort_order, id'),
    c.env.DB.prepare('SELECT id, name FROM staff WHERE is_active = 1 ORDER BY sort_order, id'),
    c.env.DB.prepare('SELECT name FROM customers WHERE line_user_id = ?').bind(c.get('userId')),
  ]);
  const s = await loadSettings(c.env.DB);
  return c.json({
    menus: menus.results,
    staff: staff.results,
    name: (customer.results[0] as { name?: string } | undefined)?.name || c.get('lineName'),
    maxDaysAhead: s.max_days_ahead,
    cancelDeadlineHours: s.cancel_deadline_hours,
  });
});

api.get('/availability', async (c) => {
  const date = c.req.query('date');
  const menuId = Number(c.req.query('menu_id'));
  const staffId = Number(c.req.query('staff_id')) || null;
  if (!isDateStr(date) || !Number.isInteger(menuId)) throw new HttpError(400, 'パラメータが不正です');
  const menu = await getActiveMenu(c.env, menuId);
  const slots = await getAvailability(c.env, { date, menu, staffId, now: nowSec() });
  return c.json({ slots: slots.map(({ start_at, time }) => ({ start_at, time })) });
});

api.get('/reservations', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT r.id, r.start_at, r.end_at, r.note, m.name AS menu_name, m.price, s.name AS staff_name
     FROM reservations r JOIN menus m ON m.id = r.menu_id JOIN staff s ON s.id = r.staff_id
     WHERE r.line_user_id = ? AND r.status = 'confirmed' AND r.end_at > ?
     ORDER BY r.start_at`,
  )
    .bind(c.get('userId'), nowSec())
    .all();
  return c.json({ reservations: rows.results });
});

api.post('/reservations', async (c) => {
  const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  const name = typeof b.name === 'string' ? b.name.trim().slice(0, 50) : '';
  const note = typeof b.note === 'string' ? b.note.trim().slice(0, 500) || null : null;
  const menuId = Number(b.menu_id);
  const startAt = Number(b.start_at);
  const staffId = b.staff_id ? Number(b.staff_id) : null;
  if (!name) throw new HttpError(400, 'お名前を入力してください');
  if (!Number.isInteger(menuId) || !Number.isInteger(startAt) || (staffId !== null && !Number.isInteger(staffId))) {
    throw new HttpError(400, 'パラメータが不正です');
  }
  const userId = c.get('userId');
  const r = await createReservation(c.env, c.executionCtx, {
    lineUserId: userId,
    customerName: name,
    menuId,
    staffId,
    startAt,
    note,
  });
  await c.env.DB.prepare(
    `INSERT INTO customers (line_user_id, name, created_at) VALUES (?, ?, ?)
     ON CONFLICT(line_user_id) DO UPDATE SET name = excluded.name`,
  )
    .bind(userId, name, nowSec())
    .run();
  return c.json({ id: r.id, start_at: r.start_at }, 201);
});

api.post('/reservations/:id/cancel', async (c) => {
  await cancelReservation(c.env, c.executionCtx, { id: Number(c.req.param('id')), lineUserId: c.get('userId') });
  return c.json({ ok: true });
});
