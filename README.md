# LINE公式アカウント 予約システム

LINE公式アカウントのトーク画面から、メニュー・担当者・日時を選んで予約できる仕組みです。
Cloudflare Workers + D1 で動きます。

## できること

| 対象 | 機能 |
|---|---|
| お客様(LINE内の予約画面) | メニュー選択 → 担当者指名(指名なしも可)→ 空き枠から日時選択 → 予約。予約の確認・キャンセル |
| お客様への通知 | 予約完了・キャンセル時の通知、前日のリマインド |
| 店舗(管理画面 `/admin/`) | 予約一覧、電話・店頭予約の登録、キャンセル、スタッフ・メニュー・営業時間・臨時休業・予約ルールの管理 |
| Googleカレンダー | 予約をスタッフのカレンダーに自動登録。カレンダー上の予定がある時間は予約不可にする |

同じ枠への同時予約は、データベース側で重複チェックと登録を1回の処理で行うため、ダブルブッキングになりません。

## 構成

```
src/
  index.ts              ルーティングとCron(リマインド)
  routes/webhook.ts     LINEからのWebhook(友だち追加・「予約」への自動応答)
  routes/api.ts         お客様向けAPI(LIFFのIDトークンで本人確認)
  routes/admin.ts       管理画面API(パスワードログイン)
  lib/reservations.ts   空き枠計算・予約・キャンセルの本体
  lib/slots.ts          空き枠計算の純粋関数(テスト対象)
  lib/line.ts           LINE Messaging API / IDトークン検証
  lib/gcal.ts           Googleカレンダー連携
  reminder.ts           リマインド送信
public/liff/            お客様向け予約画面
public/admin/           管理画面
migrations/             D1のテーブル定義
```

## ローカルで試す

LINEのアカウントがなくても画面と予約の流れを確認できます。

```sh
npm install
cp .dev.vars.example .dev.vars     # DEV_AUTH_BYPASS=1 でLINEログインを省略
npm run db:migrate:local
npm run db:seed:local              # サンプルのスタッフ・メニュー
npm run dev
```

- 予約画面: http://localhost:8787/liff/
- 管理画面: http://localhost:8787/admin/ (パスワードは `.dev.vars` の `ADMIN_PASSWORD`)

ローカルではLINEへの通知は送られません(ログにエラーが出ますが予約自体は成功します)。

## 本番セットアップ

### 1. LINE側の準備

1. [LINE Official Account Manager](https://manager.line.biz/) で公式アカウントを作成する。
2. 設定 → Messaging API で「Messaging APIを利用する」を有効にする。ここで選ぶ**プロバイダー**を控えておく。
3. [LINE Developers コンソール](https://developers.line.biz/console/) で、同じプロバイダーの下に次の2つのチャネルがある状態にする。
   - **Messaging APIチャネル**(手順2で自動作成される): 「チャネルシークレット」と「チャネルアクセストークン(長期)」を控える。
   - **LINEログインチャネル**(新規作成): 「チャネルID」を控える。「LIFF」タブでLIFFアプリを追加する。
     - サイズ: Full
     - エンドポイントURL: `https://<デプロイ後のURL>/liff/`(手順2のデプロイ後に設定)
     - Scope: `openid` と `profile`
     - 発行された「LIFF ID」を控える。
4. LINEログインチャネルを「公開」状態にする(開発中のままだと管理者しか使えません)。

2つのチャネルを**同じプロバイダー**に置くことが重要です。別々だとユーザーIDが一致せず、通知が届きません。

### 2. Cloudflareへのデプロイ

```sh
npx wrangler login
npx wrangler d1 create line-reservation
# 出力された database_id を wrangler.jsonc の database_id に貼り付ける
npm run db:migrate:remote

npx wrangler secret put LINE_CHANNEL_SECRET        # Messaging APIチャネルのシークレット
npx wrangler secret put LINE_CHANNEL_ACCESS_TOKEN  # 同チャネルのアクセストークン(長期)
npx wrangler secret put LINE_LOGIN_CHANNEL_ID      # LINEログインチャネルのチャネルID
npx wrangler secret put LIFF_ID
npx wrangler secret put ADMIN_PASSWORD             # 管理画面のパスワード(長く推測されにくいもの)
npx wrangler secret put SESSION_SECRET             # ランダムな長い文字列(例: openssl rand -hex 32)

npm run deploy
```

店舗名は `wrangler.jsonc` の `SHOP_NAME` で変更します。
`DEV_AUTH_BYPASS` は本番では絶対に設定しないでください(本人確認が無効になります)。

### 3. LINEとつなぐ

1. LINE Developers → Messaging APIチャネル → Webhook URL に `https://<デプロイ後のURL>/webhook` を設定し、「Webhookの利用」をオンにして「検証」を押す。
2. LIFFアプリのエンドポイントURLを `https://<デプロイ後のURL>/liff/` にする。
3. Official Account Manager でリッチメニューを作り、ボタンのリンク先を次のようにする。
   - 予約する: `https://liff.line.me/<LIFF ID>`
   - 予約の確認: `https://liff.line.me/<LIFF ID>?view=mine`
4. 管理画面 `https://<デプロイ後のURL>/admin/` にログインし、スタッフ・メニュー・営業時間を登録する。

### 4. Googleカレンダー連携(任意)

1. Google Cloud コンソールでプロジェクトを作り、「Google Calendar API」を有効にする。
2. サービスアカウントを作成し、JSON形式の鍵をダウンロードする。
3. 連携したい各スタッフのGoogleカレンダーで、「特定のユーザーと共有」にサービスアカウントのメールアドレスを追加し、権限を「予定の変更」にする。
4. カレンダーの設定画面にある「カレンダーID」を、管理画面のスタッフ欄に入力する。
5. 鍵を登録して再デプロイする。

```sh
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON < service-account.json
```

Googleカレンダー側で予定を入れた時間帯は、その日の空き枠から自動的に外れます。
Google側が一時的に応答しない場合は、カレンダーの予定を考慮せずに受付を続けます(システム内の予約同士の重複は常に防止されます)。

## 運用上の注意

- **配信通数**: 予約完了通知・リマインド・キャンセル通知はプッシュメッセージで、LINE公式アカウントの月間通数にカウントされます(予約1件あたり2〜3通)。「予約」への自動応答は通数に含まれません。
- **管理画面の保護**: パスワード1つによるログインです。スタッフごとのアカウントが必要な場合や、より強固にしたい場合は Cloudflare Access で `/admin` を保護してください。
- **タイムゾーン**: 日本時間固定です。
- **スタッフとメニューの対応**: 現状は全スタッフが全メニューを担当できる前提です。
- **休業・不在の登録**: 登録済みの予約は自動キャンセルされません。予約一覧から個別に対応します。

## テスト

```sh
npm run typecheck
npm test
```
