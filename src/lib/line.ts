import type { Env } from '../types';

const enc = new TextEncoder();

/** Webhookの x-line-signature を検証する */
export async function verifySignature(secret: string, body: string, signature: string | undefined): Promise<boolean> {
  if (!signature) return false;
  let sig: Uint8Array;
  try {
    sig = Uint8Array.from(atob(signature), (c) => c.charCodeAt(0));
  } catch {
    return false;
  }
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', key, sig, enc.encode(body));
}

async function callLine(env: Env, path: string, payload: unknown): Promise<boolean> {
  try {
    const res = await fetch('https://api.line.me/v2/bot/message/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}` },
      body: JSON.stringify(payload),
    });
    if (!res.ok) console.error(`LINE ${path} failed`, res.status, await res.text());
    return res.ok;
  } catch (e) {
    // 通知の失敗で予約処理やリマインドの残りを止めない
    console.error(`LINE ${path} failed`, e);
    return false;
  }
}

export const replyMessage = (env: Env, replyToken: string, messages: unknown[]) =>
  callLine(env, 'reply', { replyToken, messages });

export const pushMessage = (env: Env, to: string, messages: unknown[]) => callLine(env, 'push', { to, messages });

export const pushText = (env: Env, to: string, text: string) => pushMessage(env, to, [{ type: 'text', text }]);

export const liffUrl = (env: Env, query = '') => `https://liff.line.me/${env.LIFF_ID}${query}`;

/** 「予約する / 予約を確認」ボタン付きメッセージ */
export function bookingMenuMessage(env: Env, text: string) {
  return {
    type: 'template',
    altText: text,
    template: {
      type: 'buttons',
      text,
      actions: [
        { type: 'uri', label: '予約する', uri: liffUrl(env) },
        { type: 'uri', label: '予約の確認・キャンセル', uri: liffUrl(env, '?view=mine') },
      ],
    },
  };
}

/** LIFFのIDトークンをLINEのサーバーで検証し、ユーザーIDと表示名を得る */
export async function verifyIdToken(env: Env, idToken: string): Promise<{ userId: string; name: string } | null> {
  const res = await fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id_token: idToken, client_id: env.LINE_LOGIN_CHANNEL_ID }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { sub?: string; name?: string };
  return data.sub ? { userId: data.sub, name: data.name ?? '' } : null;
}
