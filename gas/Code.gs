/**
 * Googleカレンダーの予定（今日〜明後日）をJSONで返す Google Apps Script
 *
 * 【デプロイ手順】
 * 1. Google Apps Script (https://script.google.com/) で新規プロジェクトを作成
 * 2. このファイルのコードを Code.gs に貼り付けて保存
 * 3. 右上「デプロイ」→「新しいデプロイ」
 * 4. 種類:「ウェブアプリ」を選択
 *    - 実行するユーザー:「自分」
 *    - アクセスできるユーザー:「全員」
 * 5. 発行された「ウェブアプリURL」（末尾が /exec）をアプリの「設定」画面に貼り付け
 *
 * ※特定のサブカレンダーを使う場合は CALENDAR_ID をそのカレンダーIDに変更してください。
 *   デフォルト（メインカレンダー）のままなら "primary" のままでOKです。
 */
const CALENDAR_ID = "primary";

function doGet(e) {
  try {
    const calendar =
      CALENDAR_ID === "primary"
        ? CalendarApp.getDefaultCalendar()
        : CalendarApp.getCalendarById(CALENDAR_ID);

    if (!calendar) {
      return createJsonResponse({
        ok: false,
        error: "指定されたカレンダーが見つかりません。",
        events: [],
      });
    }

    const now = new Date();
    // 今日の00:00から3日後（明後日の23:59:59まで）を取得
    const startRange = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    const endRange = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3, 23, 59, 59);

    const rawEvents = calendar.getEvents(startRange, endRange);
    const events = rawEvents.map(function (ev) {
      return {
        id: ev.getId(),
        title: ev.getTitle(),
        start: ev.getStartTime().toISOString(),
        end: ev.getEndTime().toISOString(),
        allDay: ev.isAllDayEvent(),
      };
    });

    return createJsonResponse({
      ok: true,
      fetchedAt: now.toISOString(),
      events: events,
    });
  } catch (err) {
    return createJsonResponse({
      ok: false,
      error: String(err),
      events: [],
    });
  }
}

function createJsonResponse(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(
    ContentService.MimeType.JSON
  );
}
