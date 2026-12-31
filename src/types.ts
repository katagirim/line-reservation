export type Env = {
  DB: D1Database;
  LINE_CHANNEL_SECRET: string;
  LINE_CHANNEL_ACCESS_TOKEN: string;
  LINE_LOGIN_CHANNEL_ID: string;
  LIFF_ID: string;
  ADMIN_PASSWORD: string;
  SESSION_SECRET: string;
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;
  DEV_AUTH_BYPASS?: string;
  SHOP_NAME?: string;
};

export type Staff = {
  id: number;
  name: string;
  google_calendar_id: string | null;
  is_active: number;
  sort_order: number;
};

export type Menu = {
  id: number;
  name: string;
  duration_minutes: number;
  price: number | null;
  is_active: number;
  sort_order: number;
};

export type Reservation = {
  id: number;
  line_user_id: string | null;
  customer_name: string;
  staff_id: number;
  menu_id: number;
  start_at: number;
  end_at: number;
  status: 'confirmed' | 'cancelled';
  note: string | null;
  google_event_id: string | null;
  reminder_at: number | null;
  reminded_at: number | null;
  created_at: number;
  cancelled_at: number | null;
};

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
