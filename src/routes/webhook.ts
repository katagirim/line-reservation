import { Hono } from 'hono';
import { bookingMenuMessage, replyMessage, verifySignature } from '../lib/line';
import type { Env } from '../types';

type LineEvent = {
  type: string;
  replyToken?: string;
  message?: { type: string; text?: string };
};

export const webhook = new Hono<{ Bindings: Env }>();

webhook.post('/', async (c) => {
  const body = await c.req.text();
  if (!(await verifySignature(c.env.LINE_CHANNEL_SECRET, body, c.req.header('x-line-signature')))) {
    return c.text('invalid signature', 401);
  }
  const events = (JSON.parse(body) as { events?: LineEvent[] }).events ?? [];
  c.executionCtx.waitUntil(Promise.all(events.map((e) => handleEvent(c.env, e))));
  return c.text('ok');
});

async function handleEvent(env: Env, e: LineEvent): Promise<void> {
  if (!e.replyToken) return;
  if (e.type === 'follow') {
    await replyMessage(env, e.replyToken, [
      bookingMenuMessage(env, '友だち追加ありがとうございます。ご予約は下のボタンからどうぞ。'),
    ]);
    return;
  }
  // 「予約」を含むメッセージにだけ自動応答し、それ以外は有人チャット対応に任せる
  if (e.type === 'message' && e.message?.type === 'text' && e.message.text?.includes('予約')) {
    await replyMessage(env, e.replyToken, [bookingMenuMessage(env, 'ご予約・予約内容の確認はこちらから。')]);
  }
}
