import { Hono } from 'hono';
import { sendReminders } from './reminder';
import { admin } from './routes/admin';
import { api } from './routes/api';
import { webhook } from './routes/webhook';
import { HttpError, type Env } from './types';

const app = new Hono<{ Bindings: Env }>();

app.route('/webhook', webhook);
app.route('/api', api);
app.route('/admin/api', admin);

app.notFound((c) => c.json({ error: 'Not Found' }, 404));
app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
  console.error(err);
  return c.json({ error: 'サーバーエラーが発生しました' }, 500);
});

export default {
  fetch: app.fetch,
  scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(sendReminders(env));
  },
};
