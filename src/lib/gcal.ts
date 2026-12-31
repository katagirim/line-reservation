import type { Env } from '../types';
import type { Interval } from './slots';

// Googleカレンダー連携(サービスアカウント方式)。
// 各スタッフのカレンダーをサービスアカウントのメールアドレスに「予定の変更」権限で共有しておく。

const enc = new TextEncoder();
const b64url = (data: ArrayBuffer | string) => {
  const bytes = typeof data === 'string' ? enc.encode(data) : new Uint8Array(data);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

let cached: { token: string; exp: number } | null = null;

export const gcalEnabled = (env: Env) => !!env.GOOGLE_SERVICE_ACCOUNT_JSON;

async function accessToken(env: Env): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.exp - 60 > now) return cached.token;
  const sa = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON!) as { client_email: string; private_key: string };
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/calendar',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }),
  );
  const pem = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(`${header}.${claim}`));
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claim}.${b64url(sig)}`,
    }),
  });
  if (!res.ok) throw new Error(`Google token error ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cached = { token: data.access_token, exp: now + data.expires_in };
  return cached.token;
}

async function gfetch(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch('https://www.googleapis.com/calendar/v3' + path, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await accessToken(env)}` },
  });
  if (!res.ok && res.status !== 404 && res.status !== 410) {
    throw new Error(`Google Calendar error ${res.status}: ${await res.text()}`);
  }
  return res;
}

const iso = (epoch: number) => new Date(epoch * 1000).toISOString();

/** カレンダーIDごとの予定あり時間帯を返す */
export async function freeBusy(env: Env, calendarIds: string[], from: number, to: number): Promise<Record<string, Interval[]>> {
  const res = await gfetch(env, '/freeBusy', {
    method: 'POST',
    body: JSON.stringify({ timeMin: iso(from), timeMax: iso(to), items: calendarIds.map((id) => ({ id })) }),
  });
  const data = (await res.json()) as { calendars?: Record<string, { busy?: { start: string; end: string }[] }> };
  const out: Record<string, Interval[]> = {};
  for (const [id, cal] of Object.entries(data.calendars ?? {})) {
    out[id] = (cal.busy ?? []).map((b) => ({ start: Date.parse(b.start) / 1000, end: Date.parse(b.end) / 1000 }));
  }
  return out;
}

export async function insertEvent(
  env: Env,
  calendarId: string,
  ev: { summary: string; description: string; start: number; end: number },
): Promise<string> {
  const res = await gfetch(env, `/calendars/${encodeURIComponent(calendarId)}/events`, {
    method: 'POST',
    body: JSON.stringify({
      summary: ev.summary,
      description: ev.description,
      start: { dateTime: iso(ev.start), timeZone: 'Asia/Tokyo' },
      end: { dateTime: iso(ev.end), timeZone: 'Asia/Tokyo' },
    }),
  });
  if (!res.ok) throw new Error(`Google Calendar: calendar not found (${calendarId})`);
  return ((await res.json()) as { id: string }).id;
}

export async function deleteEvent(env: Env, calendarId: string, eventId: string): Promise<void> {
  await gfetch(env, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, {
    method: 'DELETE',
  });
}
