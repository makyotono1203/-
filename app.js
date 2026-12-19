/* =========================================================
   シフト連動・就寝前ルーティンチェックPWA メインロジック
   ビルド不要・Vanilla JS。Gemini等から一部修正しやすいよう
   機能ごとに関数を分離しています。
   ========================================================= */

const APP_VERSION = "v1.0.0";
const STORAGE_KEYS = {
  SETTINGS: "shift_sleep_pwa_settings_v1",
  CHECKS: "shift_sleep_pwa_checks_v1",
  CACHE: "shift_sleep_pwa_calendar_cache_v1",
};

const SHIFT_ORDER = ["early", "day", "late", "night"];

/* ---------------------------------------------------------
   1. デフォルト設定
   --------------------------------------------------------- */
function createDefaultTasks() {
  return [
    {
      id: generateId(),
      title: "シャワー",
      mode: "relative", // "relative" | "fixed"
      minutesBeforeBed: 60,
      fixedTime: "22:30",
    },
    {
      id: generateId(),
      title: "ピルクルを飲む",
      mode: "relative",
      minutesBeforeBed: 60,
      fixedTime: "22:30",
    },
  ];
}

function createDefaultSettings() {
  return {
    gasUrl: "",
    sleepHoursBefore: 8,
    manualShiftId: null, // null ならカレンダー自動判定を優先
    shifts: {
      early: {
        id: "early",
        label: "早番",
        start: "07:30",
        end: "16:00",
        keywords: ["早番"],
        tasks: createDefaultTasks(),
      },
      day: {
        id: "day",
        label: "日勤",
        start: "08:30",
        end: "17:00",
        keywords: ["日勤"],
        tasks: createDefaultTasks(),
      },
      late: {
        id: "late",
        label: "遅番",
        start: "11:00",
        end: "19:30",
        keywords: ["遅番"],
        tasks: createDefaultTasks(),
      },
      night: {
        id: "night",
        label: "夜勤",
        start: "16:30",
        end: "08:30",
        keywords: ["夜勤"],
        tasks: createDefaultTasks(),
      },
    },
  };
}

/* アプリ実行時メモリ状態 */
const state = {
  settings: null,
  checks: {},          // { [cycleKey]: { [taskId]: true } }
  calendarCache: null, // { syncedAt: string, events: [...] }
  activeView: "home",
  editShiftId: "early",
  currentCycle: null,  // 現在表示中の勤務サイクル
  countdownTimer: null,
  swWaitingWorker: null,
};

/* ---------------------------------------------------------
   2. ユーティリティ
   --------------------------------------------------------- */
function generateId() {
  return "t_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function pad2(num) {
  return String(num).padStart(2, "0");
}

function formatTimeHHMM(date) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function formatDateKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatShortDateWithWeekday(date) {
  const w = ["日", "月", "火", "水", "木", "金", "土"][date.getDay()];
  return `${date.getMonth() + 1}/${date.getDate()}(${w})`;
}

function parseTimeToMinutes(hhmm) {
  const [h, m] = (hhmm || "00:00").split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return 0;
  return h * 60 + m;
}

function getRelativeDayLabel(targetDate, now = new Date()) {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetStart = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate()).getTime();
  const diffDays = Math.round((targetStart - todayStart) / 86400000);
  if (diffDays === 0) return "今日";
  if (diffDays === 1) return "明日";
  if (diffDays === 2) return "明後日";
  if (diffDays === -1) return "昨日";
  return formatShortDateWithWeekday(targetDate);
}

function showToast(message) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = message;
  el.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    el.classList.add("hidden");
  }, 2400);
}

/* ---------------------------------------------------------
   3. localStorage 読み書き
   --------------------------------------------------------- */
function loadFromStorage() {
  const defaults = createDefaultSettings();
  try {
    const rawSettings = localStorage.getItem(STORAGE_KEYS.SETTINGS);
    if (rawSettings) {
      const parsed = JSON.parse(rawSettings);
      // 既存保存データに新しいキーが足りない場合でも壊れないようマージ
      state.settings = {
        ...defaults,
        ...parsed,
        shifts: {
          early: { ...defaults.shifts.early, ...(parsed.shifts?.early || {}) },
          day: { ...defaults.shifts.day, ...(parsed.shifts?.day || {}) },
          late: { ...defaults.shifts.late, ...(parsed.shifts?.late || {}) },
          night: { ...defaults.shifts.night, ...(parsed.shifts?.night || {}) },
        },
      };
    } else {
      state.settings = defaults;
    }
  } catch (err) {
    console.warn("設定の読み込みに失敗したため初期値を使用します:", err);
    state.settings = defaults;
  }

  try {
    const rawChecks = localStorage.getItem(STORAGE_KEYS.CHECKS);
    state.checks = rawChecks ? JSON.parse(rawChecks) : {};
  } catch (err) {
    state.checks = {};
  }

  try {
    const rawCache = localStorage.getItem(STORAGE_KEYS.CACHE);
    state.calendarCache = rawCache ? JSON.parse(rawCache) : null;
  } catch (err) {
    state.calendarCache = null;
  }
}

function saveSettings() {
  localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(state.settings));
}

function saveChecks() {
  localStorage.setItem(STORAGE_KEYS.CHECKS, JSON.stringify(state.checks));
}

function saveCalendarCache() {
  localStorage.setItem(STORAGE_KEYS.CACHE, JSON.stringify(state.calendarCache));
}

/* ---------------------------------------------------------
   4. Googleカレンダー連携（GAS取得 & 勤務判定）
   --------------------------------------------------------- */
function matchShiftFromTitle(title) {
  if (!title) return null;
  const text = String(title);
  for (const shiftId of SHIFT_ORDER) {
    const keywords = state.settings.shifts[shiftId]?.keywords || [];
    for (const kw of keywords) {
      const trimmed = kw.trim();
      if (trimmed && text.includes(trimmed)) {
        return shiftId;
      }
    }
  }
  return null;
}

async function fetchCalendarEvents(url) {
  const targetUrl = (url || state.settings.gasUrl || "").trim();
  if (!targetUrl) {
    throw new Error("GASのウェブアプリURLが未設定です。");
  }

  const sep = targetUrl.includes("?") ? "&" : "?";
  const res = await fetch(`${targetUrl}${sep}_ts=${Date.now()}`, {
    method: "GET",
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(`HTTPエラー (${res.status})`);
  }

  const data = await res.json();
  // GAS側が { events: [...] } または配列 [...] のどちらで返しても受け取れるようにする
  const events = Array.isArray(data) ? data : Array.isArray(data.events) ? data.events : [];
  return events;
}

async function syncCalendar({ clearManual = true, silent = false } = {}) {
  const syncBtn = document.getElementById("btn-sync");
  if (!state.settings.gasUrl.trim()) {
    if (!silent) showToast("設定画面でGAS URLを入力してください");
    return false;
  }

  syncBtn?.classList.add("spinning");
  try {
    const events = await fetchCalendarEvents(state.settings.gasUrl);
    state.calendarCache = {
      syncedAt: new Date().toISOString(),
      events,
    };
    saveCalendarCache();
    if (clearManual) {
      state.settings.manualShiftId = null;
      saveSettings();
    }
    if (!silent) showToast(`カレンダー同期完了（${events.length}件）`);
    renderHome();
    return true;
  } catch (err) {
    console.error("カレンダー同期失敗:", err);
    if (!silent) showToast(`同期失敗: ${err.message}`);
    renderHome();
    return false;
  } finally {
    syncBtn?.classList.remove("spinning");
  }
}

/* ---------------------------------------------------------
   5. 次の勤務・就寝目標・タスク時刻の計算
   --------------------------------------------------------- */
function buildShiftStartDate(baseDate, startHHMM) {
  const [h, m] = (startHHMM || "08:00").split(":").map(Number);
  return new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), h || 0, m || 0, 0, 0);
}

/**
 * カレンダー予定から「現在時刻以降で一番近い次の勤務」を返す
 */
function findNextCalendarShift(now = new Date()) {
  const events = state.calendarCache?.events || [];
  if (!events.length) return null;

  const candidates = [];

  for (const ev of events) {
    const shiftId = matchShiftFromTitle(ev.title);
    if (!shiftId) continue;

    const shiftDef = state.settings.shifts[shiftId];
    let startDate = ev.start ? new Date(ev.start) : null;
    if (!startDate || Number.isNaN(startDate.getTime())) continue;

    // 終日イベントは設定された勤務開始時刻を当てはめる
    if (ev.allDay) {
      startDate = buildShiftStartDate(startDate, shiftDef.start);
    }

    if (startDate.getTime() > now.getTime()) {
      candidates.push({
        shiftId,
        startDate,
        eventTitle: ev.title,
        source: "calendar",
      });
    }
  }

  candidates.sort((a, b) => a.startDate.getTime() - b.startDate.getTime());
  return candidates[0] || null;
}

/**
 * 手動選択された勤務から直近の勤務開始日時を計算する
 */
function buildManualShift(shiftId, now = new Date()) {
  if (shiftId === "off") {
    return {
      shiftId: "off",
      startDate: null,
      eventTitle: "休み",
      source: "manual",
      cycleKey: `${formatDateKey(now)}_off`,
    };
  }

  const shiftDef = state.settings.shifts[shiftId];
  let startDate = buildShiftStartDate(now, shiftDef.start);
  // 今日の開始時刻を過ぎていれば翌日扱い
  if (startDate.getTime() <= now.getTime()) {
    startDate = new Date(startDate.getTime() + 86400000);
  }

  return {
    shiftId,
    startDate,
    eventTitle: shiftDef.label,
    source: "manual",
    cycleKey: `${formatDateKey(startDate)}_${shiftId}`,
  };
}

/**
 * 現在表示すべき勤務サイクルを決定する
 */
function resolveCurrentCycle(now = new Date()) {
  if (state.settings.manualShiftId) {
    return buildManualShift(state.settings.manualShiftId, now);
  }

  const calShift = findNextCalendarShift(now);
  if (calShift) {
    return {
      ...calShift,
      cycleKey: `${formatDateKey(calShift.startDate)}_${calShift.shiftId}`,
    };
  }

  // カレンダー未連携または直近予定なしの場合は「早番」を仮表示（手動切替ですぐ変更可能）
  return {
    ...buildManualShift("early", now),
    source: state.settings.gasUrl ? "fallback" : "unlinked",
  };
}

/**
 * 就寝目標時刻を計算する（勤務開始の N 時間前）
 */
function calculateBedtime(shiftStartDate) {
  const hoursBefore = Number(state.settings.sleepHoursBefore) || 8;
  return new Date(shiftStartDate.getTime() - hoursBefore * 3600000);
}

/**
 * 個別タスクの実行目安時刻を計算する
 */
function calculateTaskTargetDate(task, bedtimeDate) {
  if (task.mode === "fixed" && task.fixedTime) {
    const [h, m] = task.fixedTime.split(":").map(Number);
    const candidate = new Date(
      bedtimeDate.getFullYear(),
      bedtimeDate.getMonth(),
      bedtimeDate.getDate(),
      h || 0,
      m || 0,
      0,
      0
    );
    // 就寝時刻より大幅に後になる場合は前日とみなす（例: 就寝00:30, 固定23:30）
    if (candidate.getTime() - bedtimeDate.getTime() > 6 * 3600000) {
      candidate.setDate(candidate.getDate() - 1);
    }
    return candidate;
  }

  const mins = Number(task.minutesBeforeBed ?? 60);
  return new Date(bedtimeDate.getTime() - mins * 60000);
}

/* ---------------------------------------------------------
   6. ホーム画面の描画
   --------------------------------------------------------- */
function renderHome() {
  const now = new Date();
  const cycle = resolveCurrentCycle(now);
  state.currentCycle = cycle;

  // 手動切替ピルのアクティブ表示
  document.querySelectorAll(".shift-pill").forEach((btn) => {
    const id = btn.dataset.shift;
    btn.classList.toggle("active", id === cycle.shiftId);
  });

  const badge = document.getElementById("shift-badge");
  const sourceEl = document.getElementById("shift-source");
  const nextLabel = document.getElementById("next-shift-label");
  const sleepGoalArea = document.getElementById("sleep-goal-area");
  const offDayArea = document.getElementById("off-day-area");
  const syncStatus = document.getElementById("sync-status");

  const isOff = cycle.shiftId === "off";
  badge.dataset.shift = cycle.shiftId;
  badge.textContent = isOff ? "休み" : state.settings.shifts[cycle.shiftId].label;

  const sourceMap = {
    calendar: "カレンダー自動判定",
    manual: "手動切替",
    fallback: "予定なし（手動切替可）",
    unlinked: "未連携（仮表示）",
  };
  sourceEl.textContent = sourceMap[cycle.source] || "";

  if (state.calendarCache?.syncedAt) {
    const d = new Date(state.calendarCache.syncedAt);
    syncStatus.textContent = `最終同期: ${formatShortDateWithWeekday(d)} ${formatTimeHHMM(d)}`;
  } else {
    syncStatus.textContent = state.settings.gasUrl ? "まだ同期していません" : "カレンダー未連携（設定でGAS URLを登録できます）";
  }

  if (isOff) {
    nextLabel.textContent = "本日はオフ日です";
    sleepGoalArea.classList.add("hidden");
    offDayArea.classList.remove("hidden");
    renderChecklist(null, null);
    updateCountdown();
    return;
  }

  const shiftDef = state.settings.shifts[cycle.shiftId];
  const bedtime = calculateBedtime(cycle.startDate);
  cycle.bedtimeDate = bedtime;

  sleepGoalArea.classList.remove("hidden");
  offDayArea.classList.add("hidden");

  nextLabel.textContent = `次の勤務: ${getRelativeDayLabel(cycle.startDate, now)} ${formatShortDateWithWeekday(cycle.startDate)} ${formatTimeHHMM(cycle.startDate)}〜${shiftDef.end}`;
  document.getElementById("bedtime-display").textContent = formatTimeHHMM(bedtime);
  document.getElementById("bedtime-date").textContent = `${getRelativeDayLabel(bedtime, now)} (${formatShortDateWithWeekday(bedtime)})`;

  renderChecklist(cycle, bedtime);
  updateCountdown();
}

function renderChecklist(cycle, bedtime) {
  const listEl = document.getElementById("checklist");
  const emptyEl = document.getElementById("checklist-empty");
  const progressText = document.getElementById("progress-text");
  const progressBar = document.getElementById("progress-bar");
  const resetBtn = document.getElementById("btn-reset-checks");

  listEl.innerHTML = "";

  if (!cycle || cycle.shiftId === "off") {
    emptyEl.classList.add("hidden");
    progressText.textContent = "0 / 0";
    progressBar.style.width = "0%";
    resetBtn.classList.add("hidden");
    return;
  }

  const tasks = state.settings.shifts[cycle.shiftId].tasks || [];
  if (!tasks.length) {
    emptyEl.classList.remove("hidden");
    progressText.textContent = "0 / 0";
    progressBar.style.width = "0%";
    resetBtn.classList.add("hidden");
    return;
  }

  emptyEl.classList.add("hidden");
  resetBtn.classList.remove("hidden");

  const doneMap = state.checks[cycle.cycleKey] || {};
  let doneCount = 0;

  tasks.forEach((task) => {
    const isDone = Boolean(doneMap[task.id]);
    if (isDone) doneCount++;

    const targetDate = calculateTaskTargetDate(task, bedtime);
    const li = document.createElement("li");
    li.className = "check-item" + (isDone ? " done" : "");

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = isDone;
    checkbox.setAttribute("aria-label", task.title);

    const content = document.createElement("div");
    content.className = "check-content";

    const timeEl = document.createElement("span");
    timeEl.className = "check-time";
    timeEl.textContent = formatTimeHHMM(targetDate);

    const titleEl = document.createElement("span");
    titleEl.className = "check-title";
    titleEl.textContent = task.title;

    const noteEl = document.createElement("span");
    noteEl.className = "check-note";
    noteEl.textContent =
      task.mode === "fixed"
        ? "固定時刻"
        : `就寝の${task.minutesBeforeBed ?? 60}分前`;

    content.append(timeEl, titleEl, noteEl);
    li.append(checkbox, content);

    const toggleCheck = () => {
      if (!state.checks[cycle.cycleKey]) state.checks[cycle.cycleKey] = {};
      state.checks[cycle.cycleKey][task.id] = !state.checks[cycle.cycleKey][task.id];
      saveChecks();
      renderChecklist(cycle, bedtime);
    };

    li.addEventListener("click", (e) => {
      if (e.target === checkbox) return;
      toggleCheck();
    });
    checkbox.addEventListener("change", () => {
      if (!state.checks[cycle.cycleKey]) state.checks[cycle.cycleKey] = {};
      state.checks[cycle.cycleKey][task.id] = checkbox.checked;
      saveChecks();
      renderChecklist(cycle, bedtime);
    });

    listEl.appendChild(li);
  });

  const percent = Math.round((doneCount / tasks.length) * 100);
  progressText.textContent = `${doneCount} / ${tasks.length}`;
  progressBar.style.width = `${percent}%`;
}

function updateCountdown() {
  const display = document.getElementById("countdown-display");
  const status = document.getElementById("countdown-status");
  if (!display || !status) return;

  const cycle = state.currentCycle;
  if (!cycle || cycle.shiftId === "off" || !cycle.bedtimeDate) {
    display.textContent = "--:--:--";
    display.classList.remove("overdue");
    status.textContent = "";
    return;
  }

  const diffMs = cycle.bedtimeDate.getTime() - Date.now();
  const absSec = Math.floor(Math.abs(diffMs) / 1000);
  const h = Math.floor(absSec / 3600);
  const m = Math.floor((absSec % 3600) / 60);
  const s = absSec % 60;

  if (diffMs >= 0) {
    display.textContent = `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
    display.classList.remove("overdue");
    status.textContent = diffMs <= 3600000 ? "そろそろ就寝準備" : "就寝目標まで";
  } else {
    display.textContent = `-${pad2(h)}:${pad2(m)}:${pad2(s)}`;
    display.classList.add("overdue");
    status.textContent = "就寝目標を過ぎています";
  }
}

/* ---------------------------------------------------------
   7. 設定画面の描画 & 編集処理
   --------------------------------------------------------- */
function renderSettings() {
  document.getElementById("input-gas-url").value = state.settings.gasUrl || "";
  document.getElementById("input-sleep-hours").value = state.settings.sleepHoursBefore ?? 8;
  document.getElementById("app-version").textContent = APP_VERSION;

  renderKeywordEditor();
  renderShiftTimeEditor();
  renderTaskEditor();
}

function renderKeywordEditor() {
  const container = document.getElementById("keyword-editor-list");
  container.innerHTML = "";

  SHIFT_ORDER.forEach((shiftId) => {
    const shift = state.settings.shifts[shiftId];
    const row = document.createElement("div");
    row.className = "keyword-row";

    const label = document.createElement("span");
    label.className = "shift-badge";
    label.dataset.shift = shiftId;
    label.textContent = shift.label;

    const input = document.createElement("input");
    input.type = "text";
    input.className = "input";
    input.value = (shift.keywords || []).join(", ");
    input.placeholder = "例: 早番, A勤";
    input.addEventListener("change", () => {
      shift.keywords = input.value
        .split(/[、,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      saveSettings();
      renderHome();
      showToast(`${shift.label}のキーワードを保存しました`);
    });

    row.append(label, input);
    container.appendChild(row);
  });
}

function renderShiftTimeEditor() {
  const container = document.getElementById("shift-time-editor");
  container.innerHTML = "";

  SHIFT_ORDER.forEach((shiftId) => {
    const shift = state.settings.shifts[shiftId];
    const row = document.createElement("div");
    row.className = "shift-time-row";

    const label = document.createElement("span");
    label.className = "shift-badge";
    label.dataset.shift = shiftId;
    label.textContent = shift.label;

    const startInput = document.createElement("input");
    startInput.type = "time";
    startInput.className = "input";
    startInput.value = shift.start;
    startInput.addEventListener("change", () => {
      shift.start = startInput.value || shift.start;
      saveSettings();
      renderHome();
    });

    const sep = document.createElement("span");
    sep.textContent = "〜";
    sep.style.color = "var(--text-muted)";

    const endInput = document.createElement("input");
    endInput.type = "time";
    endInput.className = "input";
    endInput.value = shift.end;
    endInput.addEventListener("change", () => {
      shift.end = endInput.value || shift.end;
      saveSettings();
      renderHome();
    });

    row.append(label, startInput, sep, endInput);
    container.appendChild(row);
  });
}

function renderTaskEditor() {
  document.querySelectorAll("#task-shift-tabs .tab-pill").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.editShift === state.editShiftId);
  });

  const listEl = document.getElementById("task-editor-list");
  listEl.innerHTML = "";
  const tasks = state.settings.shifts[state.editShiftId].tasks || [];

  if (!tasks.length) {
    const li = document.createElement("li");
    li.className = "helper-text";
    li.textContent = "まだタスクがありません。下のフォームから追加してください。";
    listEl.appendChild(li);
    return;
  }

  tasks.forEach((task, index) => {
    const li = document.createElement("li");
    li.className = "task-editor-item";

    const top = document.createElement("div");
    top.className = "task-editor-top";

    const titleInput = document.createElement("input");
    titleInput.type = "text";
    titleInput.className = "input";
    titleInput.value = task.title;
    titleInput.addEventListener("change", () => {
      const v = titleInput.value.trim();
      if (!v) return;
      task.title = v;
      saveSettings();
      renderHome();
    });
    top.appendChild(titleInput);

    const meta = document.createElement("div");
    meta.className = "task-editor-meta";

    const timingWrap = document.createElement("div");
    timingWrap.style.display = "flex";
    timingWrap.style.gap = "6px";
    timingWrap.style.alignItems = "center";

    const modeSelect = document.createElement("select");
    modeSelect.className = "input";
    modeSelect.style.padding = "6px 8px";
    modeSelect.style.fontSize = "0.82rem";
    modeSelect.innerHTML = `
      <option value="relative">就寝前(分)</option>
      <option value="fixed">固定時刻</option>
    `;
    modeSelect.value = task.mode || "relative";

    const valueInput = document.createElement("input");
    valueInput.className = "input";
    valueInput.style.padding = "6px 8px";
    valueInput.style.fontSize = "0.82rem";
    valueInput.style.width = "92px";

    const syncValueInput = () => {
      if (modeSelect.value === "fixed") {
        valueInput.type = "time";
        valueInput.value = task.fixedTime || "22:30";
      } else {
        valueInput.type = "number";
        valueInput.min = "0";
        valueInput.max = "480";
        valueInput.value = String(task.minutesBeforeBed ?? 60);
      }
    };
    syncValueInput();

    modeSelect.addEventListener("change", () => {
      task.mode = modeSelect.value;
      syncValueInput();
      saveSettings();
      renderHome();
    });

    valueInput.addEventListener("change", () => {
      if (task.mode === "fixed") {
        task.fixedTime = valueInput.value || "22:30";
      } else {
        task.minutesBeforeBed = Math.max(0, Number(valueInput.value) || 0);
      }
      saveSettings();
      renderHome();
    });

    timingWrap.append(modeSelect, valueInput);

    const btnGroup = document.createElement("div");
    btnGroup.style.display = "flex";
    btnGroup.style.gap = "4px";

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "mini-btn";
    upBtn.textContent = "↑";
    upBtn.disabled = index === 0;
    upBtn.addEventListener("click", () => moveTask(index, -1));

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "mini-btn";
    downBtn.textContent = "↓";
    downBtn.disabled = index === tasks.length - 1;
    downBtn.addEventListener("click", () => moveTask(index, 1));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "mini-btn danger";
    delBtn.textContent = "削除";
    delBtn.addEventListener("click", () => deleteTask(index));

    btnGroup.append(upBtn, downBtn, delBtn);
    meta.append(timingWrap, btnGroup);

    li.append(top, meta);
    listEl.appendChild(li);
  });
}

function moveTask(index, delta) {
  const tasks = state.settings.shifts[state.editShiftId].tasks;
  const newIndex = index + delta;
  if (newIndex < 0 || newIndex >= tasks.length) return;
  const [item] = tasks.splice(index, 1);
  tasks.splice(newIndex, 0, item);
  saveSettings();
  renderTaskEditor();
  renderHome();
}

function deleteTask(index) {
  const tasks = state.settings.shifts[state.editShiftId].tasks;
  tasks.splice(index, 1);
  saveSettings();
  renderTaskEditor();
  renderHome();
  showToast("タスクを削除しました");
}

function addNewTask(applyAll) {
  const titleInput = document.getElementById("input-new-task-title");
  const mode = document.getElementById("select-new-task-mode").value;
  const minutes = Math.max(0, Number(document.getElementById("input-new-task-minutes").value) || 0);
  const fixedTime = document.getElementById("input-new-task-time").value || "22:30";
  const title = titleInput.value.trim();

  if (!title) {
    showToast("タスク名を入力してください");
    return;
  }

  const targetShifts = applyAll ? SHIFT_ORDER : [state.editShiftId];
  targetShifts.forEach((shiftId) => {
    state.settings.shifts[shiftId].tasks.push({
      id: generateId(),
      title,
      mode,
      minutesBeforeBed: minutes,
      fixedTime,
    });
  });

  titleInput.value = "";
  saveSettings();
  renderTaskEditor();
  renderHome();
  showToast(applyAll ? "全勤務形態に追加しました" : "タスクを追加しました");
}

/* ---------------------------------------------------------
   8. JSONエクスポート / インポート / 初期化
   --------------------------------------------------------- */
function exportDataJson() {
  const payload = {
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    settings: state.settings,
    checks: state.checks,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `shift-sleep-backup-${formatDateKey(new Date())}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast("JSONをエクスポートしました");
}

function importDataJson(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result));
      if (!parsed.settings || !parsed.settings.shifts) {
        throw new Error("形式が正しくありません");
      }
      state.settings = parsed.settings;
      state.checks = parsed.checks || {};
      saveSettings();
      saveChecks();
      renderSettings();
      renderHome();
      showToast("設定をインポートしました");
    } catch (err) {
      showToast(`インポート失敗: ${err.message}`);
    }
  };
  reader.readAsText(file);
}

/* ---------------------------------------------------------
   9. ナビゲーション & Service Worker登録
   --------------------------------------------------------- */
function switchView(viewName) {
  state.activeView = viewName;
  document.getElementById("view-home").classList.toggle("active", viewName === "home");
  document.getElementById("view-settings").classList.toggle("active", viewName === "settings");

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    const active = btn.dataset.view === viewName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-current", active ? "page" : "false");
  });

  if (viewName === "settings") {
    renderSettings();
  } else {
    renderHome();
  }
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;

  navigator.serviceWorker
    .register("./sw.js")
    .then((reg) => {
      // 既に待機中の新バージョンがある場合
      if (reg.waiting) {
        state.swWaitingWorker = reg.waiting;
        showUpdateBanner();
      }
      reg.addEventListener("updatefound", () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener("statechange", () => {
          if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
            state.swWaitingWorker = newWorker;
            showUpdateBanner();
          }
        });
      });
    })
    .catch((err) => console.warn("SW登録失敗:", err));

  // 新SWが制御を開始したら自動リロード
  let refreshing = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  });
}

function showUpdateBanner() {
  document.getElementById("update-banner").classList.remove("hidden");
}

/* ---------------------------------------------------------
   10. イベント登録 & 初期化
   --------------------------------------------------------- */
function bindEvents() {
  // 下部タブ切替
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  // ホーム：手動シフト切替
  document.querySelectorAll(".shift-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.settings.manualShiftId = btn.dataset.shift;
      saveSettings();
      renderHome();
    });
  });

  // ホーム：同期ボタン
  document.getElementById("btn-sync").addEventListener("click", () => {
    syncCalendar({ clearManual: true });
  });

  // ホーム：空状態から設定へ
  document.getElementById("btn-go-settings").addEventListener("click", () => {
    state.editShiftId = state.currentCycle?.shiftId && state.currentCycle.shiftId !== "off"
      ? state.currentCycle.shiftId
      : "early";
    switchView("settings");
  });

  // ホーム：現在のサイクルのチェックリセット
  document.getElementById("btn-reset-checks").addEventListener("click", () => {
    if (!state.currentCycle) return;
    delete state.checks[state.currentCycle.cycleKey];
    saveChecks();
    renderHome();
    showToast("チェックをリセットしました");
  });

  // 設定：GAS URL保存 & 接続テスト
  document.getElementById("btn-save-gas").addEventListener("click", () => {
    state.settings.gasUrl = document.getElementById("input-gas-url").value.trim();
    saveSettings();
    showToast("GAS URLを保存しました");
    renderHome();
  });

  document.getElementById("btn-test-gas").addEventListener("click", async () => {
    const resultEl = document.getElementById("gas-test-result");
    const url = document.getElementById("input-gas-url").value.trim();
    resultEl.className = "helper-text";
    resultEl.textContent = "接続確認中…";
    try {
      const events = await fetchCalendarEvents(url);
      state.settings.gasUrl = url;
      saveSettings();
      resultEl.className = "helper-text ok";
      resultEl.textContent = `接続成功！予定を ${events.length} 件取得しました。`;
    } catch (err) {
      resultEl.className = "helper-text err";
      resultEl.textContent = `接続失敗: ${err.message}`;
    }
  });

  // 設定：就寝何時間前
  document.getElementById("input-sleep-hours").addEventListener("change", (e) => {
    const val = Math.min(16, Math.max(1, Number(e.target.value) || 8));
    state.settings.sleepHoursBefore = val;
    e.target.value = String(val);
    saveSettings();
    renderHome();
  });

  // 設定：タスク編集対象タブ
  document.querySelectorAll("#task-shift-tabs .tab-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.editShiftId = btn.dataset.editShift;
      renderTaskEditor();
    });
  });

  // 設定：タスク追加モード切替
  document.getElementById("select-new-task-mode").addEventListener("change", (e) => {
    const isFixed = e.target.value === "fixed";
    document.getElementById("wrap-new-task-minutes").classList.toggle("hidden", isFixed);
    document.getElementById("wrap-new-task-time").classList.toggle("hidden", !isFixed);
  });

  document.getElementById("btn-add-task").addEventListener("click", () => addNewTask(false));
  document.getElementById("btn-add-task-all").addEventListener("click", () => addNewTask(true));

  // 設定：エクスポート / インポート / リセット
  document.getElementById("btn-export-json").addEventListener("click", exportDataJson);
  document.getElementById("input-import-json").addEventListener("change", (e) => {
    importDataJson(e.target.files?.[0]);
    e.target.value = "";
  });

  document.getElementById("btn-reset-all").addEventListener("click", () => {
    if (!confirm("すべての設定とチェック履歴を初期値に戻しますか？")) return;
    state.settings = createDefaultSettings();
    state.checks = {};
    state.calendarCache = null;
    localStorage.removeItem(STORAGE_KEYS.SETTINGS);
    localStorage.removeItem(STORAGE_KEYS.CHECKS);
    localStorage.removeItem(STORAGE_KEYS.CACHE);
    renderSettings();
    renderHome();
    showToast("初期値にリセットしました");
  });

  // SW更新ボタン
  document.getElementById("btn-apply-update").addEventListener("click", () => {
    if (state.swWaitingWorker) {
      state.swWaitingWorker.postMessage({ type: "SKIP_WAITING" });
    } else {
      window.location.reload();
    }
  });
}

function init() {
  loadFromStorage();
  bindEvents();
  renderHome();
  registerServiceWorker();

  // 1秒ごとにカウントダウン更新
  state.countdownTimer = setInterval(updateCountdown, 1000);

  // GAS URLが設定済みかつ手動固定していない場合、起動時に静かに自動同期
  if (state.settings.gasUrl && !state.settings.manualShiftId) {
    syncCalendar({ clearManual: false, silent: true });
  }
}

document.addEventListener("DOMContentLoaded", init);
