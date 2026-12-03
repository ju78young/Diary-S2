'use strict';
/* ============================================================
   누룽지 위클리 다이어리 · app.js
   - 일간 / 주간 / 월간 보기, IndexedDB 로컬 저장 (기록·일정·사진·식단·기분·약)
   - JSON 백업/복원, Google 드라이브 백업, Google 캘린더 동기화, .ics 가져오기
   - PDF 저장(안드로이드 PrintManager / 브라우저 인쇄)
   ============================================================ */
(function () {
  /* 앱 버전 — 안드로이드 앱에서는 네이티브가 build.gradle.kts 의 versionName 을 그대로 넘겨 준다.
     웹 미리보기에서는 아래 값(릴리스마다 갱신)을 쓴다. 설정 화면·백업에 모두 이 값이 쓰인다. */
  const APP_VERSION = (function () {
    try {
      const b = window.NurungjiBridge;
      const v = (b && typeof b.appVersion === 'function') ? String(b.appVersion() || '') : '';
      return v || '1.3.8';
    } catch (e) { return '1.3.8'; }
  })();
  const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
  const WEATHERS = [
    { k: 'sunny', e: '☀️', label: '맑음' },
    { k: 'cloud', e: '⛅', label: '구름' },
    { k: 'overcast', e: '☁️', label: '흐림' },
    { k: 'rain', e: '🌧️', label: '비' },
    { k: 'snow', e: '❄️', label: '눈' },
    { k: 'wind', e: '💨', label: '바람' }
  ];
  const SHIFTS = {
    morning: { label: '오전근무조', short: '오전', cls: 'morning' },
    afternoon: { label: '오후근무조', short: '오후', cls: 'afternoon' },
    holiday: { label: '휴일근무', short: '휴일', cls: 'holiday' },
    vacation: { label: '휴가', short: '휴가', cls: 'vacation' },
    halfpm: { label: '오후반차', short: '오후반차', cls: 'halfpm' },
    off: { label: '휴무', short: '휴무', cls: 'off' },
    // 예전 기록에만 남는 값 — v1.2.3 에서 선택 버튼에서 뺐다(야간·병가). 저장된 날은 그대로 보인다.
    night: { label: '야간', short: '야간', cls: 'night' },
    sick: { label: '병가', short: '병가', cls: 'sick' }
  };
  // 일간 근무현황 선택 버튼 — 이 순서로 보인다 (v1.2.3: 휴일근무·오후반차 추가, 야간·병가 삭제)
  const SHIFT_CHOICES = ['morning', 'afternoon', 'holiday', 'vacation', 'halfpm', 'off'];
  // 화면에는 점심·저녁 2칸만 보여 준다(v1.1.7 — 아침은 늘 비슷해 뺐다).
  // 'breakfast'·'snack'은 예전 백업과의 호환을 위해 데이터에만 남긴다.
  const MEALS = [['lunch', '점심', 'l'], ['dinner', '저녁', 'd']];
  const MEAL_KEYS = ['breakfast', 'lunch', 'dinner', 'snack'];
  // 상단 기분·상태 이모티콘 — 날짜 칸 머리에 근무현황·날씨와 나란히 표시된다
  // v1.3.6 — 여러 개를 한꺼번에 고를 수 있다(day.moods 배열, day.mood 는 첫 번째 값의 예전 호환).
  //   40~50대 일상에 맞춰 유아틱한 표정은 덜고(🥰→😄, 🤯→😣, 😢→😔) 뜨밤·한잔·나들이·산책·경사를 더했다.
  const MOODS = [
    { k: '', e: '—', label: '없음' },
    { k: 'good', e: '😊', label: '좋음' },
    { k: 'happy', e: '😄', label: '기쁨' },
    { k: 'calm', e: '😌', label: '평온' },
    { k: 'steamy', e: '❤️‍🔥', label: '뜨밤' },
    { k: 'drink', e: '🍺', label: '한잔' },
    { k: 'coffee', e: '☕', label: '여유' },
    { k: 'drive', e: '🚗', label: '나들이' },
    { k: 'walk', e: '🚶', label: '산책' },
    { k: 'workout', e: '💪', label: '운동' },
    { k: 'tired', e: '😴', label: '피곤' },
    { k: 'fire', e: '🔥', label: '열일' },
    { k: 'angry', e: '😤', label: '스트레스' },
    { k: 'busy', e: '😣', label: '바쁨' },
    { k: 'sick', e: '🤒', label: '아픔' },
    { k: 'party', e: '🎉', label: '경사' },
    { k: 'music', e: '🎵', label: '음악' },
    { k: 'sad', e: '😔', label: '아쉬움' }
  ];
  /** 실제로 고를 수 있는 기분 키(빈 값 제외) */
  const MOOD_KEYS = new Set(MOODS.map(m => m.k).filter(Boolean));
  /** 예전 기록(day.mood 문자열)도 잃지 않고 배열로 읽어 준다 */
  function moodKeysOf(day) {
    if (!day) return [];
    const arr = Array.isArray(day.moods) ? day.moods.filter(k => MOOD_KEYS.has(k)) : [];
    if (arr.length) return arr.filter((k, i) => arr.indexOf(k) === i);
    return (typeof day.mood === 'string' && MOOD_KEYS.has(day.mood)) ? [day.mood] : [];
  }
  function moodOpts(day) {
    return moodKeysOf(day).map(k => MOODS.find(m => m.k === k)).filter(Boolean);
  }
  /** 첫 번째 기분 — 예전 코드(검색·요약)와의 호환 */
  function moodOpt(day) {
    return moodOpts(day)[0] || null;
  }
  /** 고른 기분을 저장한다 — 배열과 예전 문자열을 함께 맞춰 둔다(예전 버전·백업 호환) */
  function setMoods(day, keys) {
    const list = (keys || []).filter(k => MOOD_KEYS.has(k));
    day.moods = list;
    day.mood = list[0] || '';
  }
  /** 여러 기분을 한 줄로 — 칸이 좁으면 max 개까지만 보이고 나머지는 +n */
  function moodEmojis(day, max) {
    const list = moodOpts(day);
    if (!list.length) return '';
    const shown = list.slice(0, max);
    const rest = list.length - shown.length;
    return esc(shown.map(m => m.e).join('')) + (rest > 0 ? `<span class="mood-more">+${rest}</span>` : '');
  }
  function moodTitle(day) {
    return moodOpts(day).map(m => m.label).join(' · ');
  }
  const MED_LEGACY_KEYS = ['morning', 'lunch', 'evening'];
  const SCOPE_CAL = 'https://www.googleapis.com/auth/calendar.readonly';
  const SCOPE_DRIVE = 'https://www.googleapis.com/auth/drive.file';
  const SCOPE_DRIVE_READ = 'https://www.googleapis.com/auth/drive.readonly';
  const SCOPE_EMAIL = 'https://www.googleapis.com/auth/userinfo.email';
  /** 앱(안드로이드 네이티브)에서 연결한 구글 계정을 가리키는 예약어 — 네이티브 브리지의 NATIVE_KEY 와 같아야 한다 */
  const NATIVE_KEY = 'native';
  /** 원터치 연결 때 요청하는 권한 (오픈아이디·이메일은 계정 표시용) */
  const NATIVE_SCOPES = ['openid', SCOPE_EMAIL, SCOPE_CAL, SCOPE_DRIVE];
  const BACKUP_NAME = '누룽지_위클리다이어리_백업.json';

  /* 국내 공휴일·휴장일 (설날·추석·부처님오신날은 음력이라 연도별로 표에 적었다)
     ※ 사용자 구글 캘린더에 들어온 '휴일·공휴일' 일정도 같이 본다. */
  const HOLIDAYS = {
    '2026-01-01': '신정',
    '2026-02-16': '설날 연휴', '2026-02-17': '설날', '2026-02-18': '설날 연휴',
    '2026-03-01': '삼일절', '2026-03-02': '삼일절 대체공휴일',
    '2026-05-01': '노동절', '2026-05-05': '어린이날',
    '2026-05-24': '부처님오신날', '2026-05-25': '부처님오신날 대체공휴일',
    '2026-06-06': '현충일', '2026-07-17': '제헌절',
    '2026-08-15': '광복절', '2026-08-17': '광복절 대체공휴일',
    '2026-09-24': '추석 연휴', '2026-09-25': '추석', '2026-09-26': '추석 연휴',
    '2026-10-03': '개천절', '2026-10-05': '개천절 대체공휴일',
    '2026-10-09': '한글날', '2026-12-25': '성탄절', '2026-12-31': '연말 휴장',
    '2027-01-01': '신정',
    '2027-02-06': '설날 연휴', '2027-02-07': '설날', '2027-02-08': '설날 연휴',
    '2027-02-09': '설날 대체공휴일',
    '2027-03-01': '삼일절',
    '2027-05-01': '노동절', '2027-05-03': '노동절 대체공휴일',
    '2027-05-05': '어린이날', '2027-05-13': '부처님오신날',
    '2027-06-06': '현충일',
    '2027-07-17': '제헌절', '2027-07-19': '제헌절 대체공휴일',
    '2027-08-15': '광복절', '2027-08-16': '광복절 대체공휴일',
    '2027-09-14': '추석 연휴', '2027-09-15': '추석', '2027-09-16': '추석 연휴',
    '2027-10-03': '개천절', '2027-10-04': '개천절 대체공휴일',
    '2027-10-09': '한글날', '2027-10-11': '한글날 대체공휴일',
    '2027-12-25': '성탄절', '2027-12-27': '성탄절 대체공휴일', '2027-12-31': '연말 휴장'
  };
  const HOLIDAY_RE = /공휴일|휴일|신정|설날|삼일절|3[·.]\s?1절|어린이날|부처님|석가탄신일|현충일|광복절|개천절|한글날|성탄절|크리스마스|추석|대체공휴일|근로자의\s?날|노동절|제헌절|휴장/;
  function holidayNameOf(dateStr, day) {
    if (HOLIDAYS[dateStr]) return HOLIDAYS[dateStr];
    for (const s of ((day && day.schedules) || [])) {
      if (s && s.title && HOLIDAY_RE.test(s.title)) return String(s.title).trim();
    }
    return null;
  }
  function marketState(dateStr, day) {
    const d = parseYmd(dateStr);
    const wd = d.getDay();
    if (wd === 0) return { open: false, reason: '일요일 휴장' };
    if (wd === 6) return { open: false, reason: '토요일 휴장' };
    const h = holidayNameOf(dateStr, day);
    if (h) return { open: false, reason: h };
    return { open: true, reason: '장 열리는 날' };
  }

  /* ---------------- 유틸 ---------------- */
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => { const x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; };
  const startOfWeek = d => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); const w = x.getDay(); return addDays(x, w === 0 ? -6 : 1 - w); };
  const firstOfMonth = d => new Date(d.getFullYear(), d.getMonth(), 1);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const todayStr = () => ymd(new Date());
  function weekTitleOf(monday) {
    const y = monday.getFullYear(), m = monday.getMonth();
    const firstDom = new Date(y, m, 1);
    const offset = (8 - firstDom.getDay()) % 7;      // 이 달의 첫 월요일까지의 일수
    const firstMon = new Date(y, m, 1 + offset);
    const nth = Math.floor((monday - firstMon) / 604800000) + 1;
    return `${y}년 ${m + 1}월 ${nth}주차`;
  }
  function rangeLabel(monday) {
    const sun = addDays(monday, 6);
    const mm = m => `${m.getMonth() + 1}.${m.getDate()}`;
    if (monday.getMonth() === sun.getMonth()) return `${mm(monday)} – ${sun.getDate()}`;
    return `${mm(monday)} – ${mm(sun)}`;
  }
  function toast(msg, ms) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add('hidden'), ms || 2400);
  }
  function busy(on, text) {
    const el = $('#busy');
    if (on) { $('#busyText').textContent = text || '처리 중…'; el.classList.remove('hidden'); }
    else el.classList.add('hidden');
  }
  function confirmDialog(title, body) {
    return new Promise(resolve => {
      $('#confirmTitle').textContent = title;
      $('#confirmBody').textContent = body;
      const m = $('#confirmModal');
      m.classList.remove('hidden');
      const done = v => {
        m.classList.add('hidden');
        $('#confirmOk').onclick = null;
        $('#confirmCancel').onclick = null;
        resolve(v);
      };
      $('#confirmOk').onclick = () => done(true);
      $('#confirmCancel').onclick = () => done(false);
    });
  }
  function readJSON(s) { try { return JSON.parse(s); } catch (e) { return null; } }


  /* ---------------- ☁️ 날씨 가져오기 (Open-Meteo · 무료) ----------------
     지금 보고 있는 날짜의 날씨 아이콘과 최저/최고 기온을 채운다.
     채운 뒤에도 날씨 버튼·기온 칸은 그대로 손으로 고칠 수 있다. */
  const WEATHER_PLACE = '부산 기장 정관';
  const WEATHER_LAT = 35.326, WEATHER_LON = 129.174;
  const WMO_KEY = {
    0: 'sunny', 1: 'cloud', 2: 'cloud', 3: 'overcast', 45: 'overcast', 48: 'overcast',
    51: 'rain', 53: 'rain', 55: 'rain', 56: 'rain', 57: 'rain',
    61: 'rain', 63: 'rain', 65: 'rain', 66: 'rain', 67: 'rain',
    71: 'snow', 73: 'snow', 75: 'snow', 77: 'snow',
    80: 'rain', 81: 'rain', 82: 'rain', 85: 'snow', 86: 'snow',
    95: 'rain', 96: 'rain', 99: 'rain'
  };
  function weatherKeyOf(code) { return WMO_KEY[Number(code)] || null; }
  /** 인터넷에서 글자 받기 — 폰은 네이티브 브리지, PC 는 fetch */
  async function getText(url) {
    if (hasBridge) {
      const r = await netRequest('', 'GET', url, {});
      return { status: r.status, text: r.body || '' };
    }
    const r = await fetch(url);
    return { status: r.status, text: await r.text() };
  }
  async function fillWeatherForDay(day) {
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day.date || '')) return false;
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + WEATHER_LAT +
      '&longitude=' + WEATHER_LON +
      '&daily=weathercode,temperature_2m_max,temperature_2m_min' +
      '&timezone=Asia%2FSeoul&past_days=7&forecast_days=16';
    const btn = $('#weatherFetch');
    if (btn) btn.disabled = true;
    busy(true, '☁️ ' + WEATHER_PLACE + ' 날씨를 가져오는 중…');
    try {
      const r = await getText(url);
      if (r.status !== 200) throw new Error('날씨 서버 응답 ' + r.status);
      const obj = readJSON(r.text);
      const daily = obj && obj.daily;
      if (!daily || !Array.isArray(daily.time)) throw new Error('날씨 자료를 읽을 수 없습니다');
      const i = daily.time.indexOf(day.date);
      if (i < 0) {
        toast('이 날짜는 자동으로 받을 수 없습니다 (오늘 기준 7일 전 ~ 15일 후)', 4200);
        return false;
      }
      const key = weatherKeyOf((daily.weathercode || [])[i]);
      const tmin = (daily.temperature_2m_min || [])[i];
      const tmax = (daily.temperature_2m_max || [])[i];
      if (key) day.weather = key;
      if (typeof tmin === 'number' && typeof tmax === 'number') {
        day.temp = '최저 ' + Math.round(tmin) + '° / 최고 ' + Math.round(tmax) + '°';
      }
      await putDay(day);
      await renderDay();
      const label = key && WEATHERS.find(w => w.k === key) ? WEATHERS.find(w => w.k === key).label : '';
      toast(WEATHER_PLACE + ' 날씨 · ' + (label || '—') + (day.temp ? ' · ' + day.temp : '') + ' (직접 고칠 수 있어요)', 3600);
      return true;
    } catch (e) {
      toast('날씨를 가져오지 못했습니다: ' + (e.message || e), 4200);
      return false;
    } finally {
      busy(false);
      if (btn) btn.disabled = false;
    }
  }

  /* ---------------- 날짜별 입력 격리 ----------------
     날짜를 옮길 때 (1) 늦게 도착한 옛 날짜의 읽기가 새 화면을 덮어쓰지 않게 하고,
     (2) 아직 저장되지 않은 입력은 그 입력이 적힌 날짜에 마저 저장해
     다른 날짜의 기록에 섞이지 않게 한다. */
  const dayLoad = { seq: 0 };
  /** 지금 화면에 보이는 날짜의 기록 — 화면 날짜와 다르면 null (엉뚱한 날짜에 쓰지 않는다) */
  function dayForEdit() {
    return (state.dayData && state.dayData.date === state.day) ? state.dayData : null;
  }
  const pendingDayEdits = new Set();
  /** 지연 저장 — ms 뒤 run() 을 실행한다. 날짜를 옮기면 flushDayEdits() 가 즉시 실행한다. */
  function deferDayEdit(run, ms) {
    const rec = { timer: 0, run };
    rec.timer = setTimeout(() => { pendingDayEdits.delete(rec); rec.timer = 0; run(); }, ms);
    pendingDayEdits.add(rec);
    return rec;
  }
  function cancelDayEdit(rec) {
    if (!rec) return;
    if (rec.timer) clearTimeout(rec.timer);
    rec.timer = 0;
    pendingDayEdits.delete(rec);
  }
  /** 입력 중이던 칸을 지금 값으로 확정한다(포커스 해제 → change 이벤트 유도). */
  function commitFocusedInput() {
    const el = document.activeElement;
    if (!el || el === document.body || typeof el.blur !== 'function') return;
    if (el.id === 'medTime') return;           // 복용 시각은 아래 medTime 로직이 직접 처리한다
    el.blur();
  }
  function flushDayEdits() {
    Array.from(pendingDayEdits).forEach(rec => {
      if (!rec.timer) { pendingDayEdits.delete(rec); return; }
      clearTimeout(rec.timer);
      rec.timer = 0;
      pendingDayEdits.delete(rec);
      try { rec.run(); } catch (e) { /* 저장 실패해도 화면 이동은 계속 */ }
    });
  }

  /* ---------------- 저장소 (IndexedDB) ---------------- */
  const DB_NAME = 'nurungji-diary';
  const DB_VER = 3;
  let dbPromise = null;
  function db() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('days')) d.createObjectStore('days', { keyPath: 'date' });
        if (!d.objectStoreNames.contains('photos')) {
          const st = d.createObjectStore('photos', { keyPath: 'id' });
          st.createIndex('day', 'day', { unique: false });
        }
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'k' });
        if (!d.objectStoreNames.contains('months')) d.createObjectStore('months', { keyPath: 'month' });
        // v1.1.4 — 월별 메모(1월~12월 자유 배치 캔버스)는 months(예전 정산 보관함)와 따로 둔다
        if (!d.objectStoreNames.contains('memos')) d.createObjectStore('memos', { keyPath: 'month' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }
  function tx(store, mode) { return db().then(d => d.transaction(store, mode).objectStore(store)); }
  function reqP(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }

  function emptyDay(date) {
    return {
      date, weather: null, temp: '', shift: null, mood: '', moods: [], memo: '', schedules: [], photos: [],
      meals: { breakfast: '', lunch: '', dinner: '', snack: '' },
      meds: { done: false, time: '', note: '', morning: false, lunch: false, evening: false },
      shopping: [],
      account: { amount: '', profit: '', pension: '', isa: '', note: '', photos: [], index: null },
      evCharge: '',                       // ⚡ 전기차 충전 금액 (숫자만, 원) — v1.2.1
      updatedAt: 0
    };
  }
  function normalizeDay(d) {
    if (!d.meals || typeof d.meals !== 'object') d.meals = { breakfast: '', lunch: '', dinner: '', snack: '' };
    MEAL_KEYS.forEach(k => { if (typeof d.meals[k] !== 'string') d.meals[k] = ''; });
    if (!d.meds || typeof d.meds !== 'object') d.meds = {};
    // 예전(아침·점심·저녁 3버튼) 기록은 '하루 1회 복용'으로 한 번 옮긴다.
    MED_LEGACY_KEYS.forEach(k => { d.meds[k] = !!d.meds[k]; });
    if (typeof d.meds.done !== 'boolean') d.meds.done = MED_LEGACY_KEYS.some(k => d.meds[k]);
    if (typeof d.meds.time !== 'string' || !/^\d{2}:\d{2}$/.test(d.meds.time)) d.meds.time = '';
    if (!d.meds.done) d.meds.time = '';
    if (typeof d.meds.note !== 'string') d.meds.note = '';
    // 기분·상태 이모티콘 — v1.3.6 부터 여러 개. 예전 기록의 day.mood 문자열도 그대로 읽는다
    const moods = Array.isArray(d.moods) ? d.moods.filter(k => MOOD_KEYS.has(k)) : [];
    const legacyMood = (typeof d.mood === 'string' && MOOD_KEYS.has(d.mood)) ? d.mood : '';
    d.moods = (moods.length ? moods : (legacyMood ? [legacyMood] : [])).filter((k, i, a) => a.indexOf(k) === i);
    d.mood = d.moods[0] || '';
    // ⚡ 전기차 충전 금액 — 숫자만 남긴다 (v1.2.1). 예전 기록에는 없으니 빈 값으로 둔다
    d.evCharge = onlyDigits(d.evCharge).slice(0, 12);
    // 장보기(v1.1.7에서 화면에서 뺐다) — 예전 기록·백업은 그대로 보관한다
    if (!Array.isArray(d.shopping)) d.shopping = [];
    if (!Array.isArray(d.schedules)) d.schedules = [];
    if (!Array.isArray(d.photos)) d.photos = [];
    if (!d.account || typeof d.account !== 'object') d.account = { amount: '', profit: '', pension: '', isa: '', note: '', photos: [], index: null };
    ['amount', 'profit', 'pension', 'isa', 'note'].forEach(k => { if (typeof d.account[k] !== 'string') d.account[k] = ''; });
    if (!Array.isArray(d.account.photos)) d.account.photos = [];
    if (d.account.index && typeof d.account.index !== 'object') d.account.index = null;
    return d;
  }
  async function getDay(date) {
    const st = await tx('days', 'readonly');
    const row = await reqP(st.get(date));
    return normalizeDay(row || emptyDay(date));
  }
  async function getDaysRange(startIso, endIso) {
    const st = await tx('days', 'readonly');
    const range = IDBKeyRange.bound(startIso, endIso);
    const rows = await reqP(st.getAll(range));
    const map = {};
    rows.forEach(r => { map[r.date] = normalizeDay(r); });
    return map;
  }
  async function getAllDays() {
    const st = await tx('days', 'readonly');
    return (await reqP(st.getAll())).map(normalizeDay);
  }
  async function putDay(day) {
    day.updatedAt = Date.now();
    evMonthCache.delete(String(day.date || '').slice(0, 7));   // 그 달 전기차 충전 합계를 다시 센다
    const st = await tx('days', 'readwrite');
    await reqP(st.put(day));
  }
  async function deleteDay(date) {
    const st = await tx('days', 'readwrite');
    await reqP(st.delete(date));
    const photos = await photosOfDay(date);
    const pst = await tx('photos', 'readwrite');
    for (const p of photos) await reqP(pst.delete(p.id));
  }
  async function getPhoto(id) {
    const st = await tx('photos', 'readonly');
    return await reqP(st.get(id));
  }
  async function photosOfDay(date) {
    const st = await tx('photos', 'readonly');
    return await reqP(st.index('day').getAll(date));
  }
  async function putPhoto(rec) {
    const st = await tx('photos', 'readwrite');
    await reqP(st.put(rec));
  }
  async function deletePhoto(id) {
    const st = await tx('photos', 'readwrite');
    await reqP(st.delete(id));
  }

  /* -------- 월별 정산 보관함 저장소 -------- */
  const DEFAULT_ARCHIVE_ITEMS = [
    { key: 'maintenance', title: '🏢 관리비 영수증' },
    { key: 'payroll', title: '💵 급여 명세서' },
    { key: 'assets', title: '💰 월말 자산 현황' }
  ];
  function emptyMonth(month) {
    return {
      month: month,
      items: DEFAULT_ARCHIVE_ITEMS.map(function (d) {
        return { id: 'm_' + d.key, key: d.key, title: d.title, custom: false, amount: '', memo: '', photos: [] };
      }),
      updatedAt: 0
    };
  }
  function normalizeMonth(m, month) {
    if (!m || !Array.isArray(m.items)) return emptyMonth(month || (m && m.month) || '');
    m.items.forEach(function (it) {
      if (!it.id) it.id = newId();
      if (typeof it.title !== 'string' || !it.title) it.title = '항목';
      if (typeof it.amount !== 'string') it.amount = '';
      if (typeof it.memo !== 'string') it.memo = '';
      if (!Array.isArray(it.photos)) it.photos = [];
      it.custom = !!it.custom;
    });
    DEFAULT_ARCHIVE_ITEMS.forEach(function (d) {
      if (!m.items.some(function (it) { return it.key === d.key; })) {
        m.items.unshift({ id: 'm_' + d.key, key: d.key, title: d.title, custom: false, amount: '', memo: '', photos: [] });
      }
    });
    return m;
  }
  async function getMonth(month) {
    const st = await tx('months', 'readonly');
    const row = await reqP(st.get(month));
    return normalizeMonth(row, month);
  }
  async function putMonth(m) {
    m.updatedAt = Date.now();
    const st = await tx('months', 'readwrite');
    await reqP(st.put(m));
  }
  async function getAllMonths() {
    const st = await tx('months', 'readonly');
    const rows = await reqP(st.getAll());
    return rows.map(function (m) { return normalizeMonth(m, m.month); });
  }

  /* -------- 월별 메모 — 1월~12월 자유 배치 캔버스 --------
     캔버스는 가로 A4(297:210)와 같은 비율이다. 사진·글상자의 자리는
     캔버스 안 백분율(x, y, w, h)이라 폰 화면에서 놓은 그대로
     1년 PDF의 가로 A4 페이지에 찍힌다. */
  const MEMO_RATIO = 297 / 210;
  const MEMO_MIN_W = 5, MEMO_MIN_H = 3;
  function clampNum(v, lo, hi) { return Math.max(lo, Math.min(hi, Number(v) || 0)); }
  function memoMonthKey(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }
  function memoYearMonth(key) { const [y, m] = String(key).split('-').map(Number); return { year: y, month: m }; }

  /** 예전 ‘월별 정산 · 자료 보관함’ 사진을 캔버스 아이템으로 옮긴다 */
  function memoItemsFromLegacy(legacy) {
    const items = [];
    let i = 0;
    ((legacy && legacy.items) || []).forEach(function (it) {
      (it.photos || []).forEach(function (p) {
        if (!p || !p.id) return;
        const ar = (p.w && p.h) ? (p.w / p.h) : 0.78;
        let h = 34, w = h * ar / MEMO_RATIO;
        if (w > 62) { w = 62; h = w * MEMO_RATIO / ar; }
        const col = i % 3, row = Math.floor(i / 3);
        items.push({
          id: 'lm_' + p.id, type: 'photo', photoId: p.id, ar: ar,
          x: clampNum(5 + col * (w + 4), 0, 100 - w),
          y: clampNum(7 + row * (h + 4), 0, 100 - h),
          w: w, h: h, z: i + 1
        });
        i++;
      });
    });
    return items;
  }

  /** 사진 상자(w·h)를 사진 비율에 꼭 맞춘다 (v1.2.0).
      자르기로 사진 비율이 바뀌어도 상자가 예전 비율로 남아 있으면, object-fit: contain 이
      상자 안에 투명 여백을 만들어 ‘사진이 왼쪽 끝까지 안 간다’처럼 보인다.
      → 폭을 기준으로 높이를 다시 계산하고, 캔버스를 넘치면 높이 100%에 맞춰 폭을 줄인다. */
  function fitMemoPhotoBox(it) {
    const ar = Number(it.ar) || 0.75;
    let h = it.w * MEMO_RATIO / ar;
    if (h > 100) {
      h = 100;
      it.w = clampNum(h * ar / MEMO_RATIO, MEMO_MIN_W, 100);
      h = it.w * MEMO_RATIO / ar;
    }
    it.h = clampNum(h, MEMO_MIN_H, 100);
    return it;
  }

  function normalizeMemo(m, month) {
    if (!m || typeof m !== 'object') m = {};
    m.month = month || m.month || '';
    if (!Array.isArray(m.items)) m.items = [];
    m.items = m.items.filter(function (it) { return it && (it.type === 'note' || (it.type === 'photo' && it.photoId)); });
    const seen = new Set();
    m.items.forEach(function (it) {
      if (!it.id || seen.has(it.id)) it.id = newId();
      seen.add(it.id);
      it.w = clampNum(it.w, MEMO_MIN_W, 100);
      it.z = Number(it.z) || 1;
      if (it.type === 'note') {
        it.h = clampNum(it.h, MEMO_MIN_H, 100);
        if (typeof it.text !== 'string') it.text = '';
      } else {
        it.ar = Number(it.ar) || 0.75;
        fitMemoPhotoBox(it);          // 예전에 자른 사진도 상자 비율을 바로 맞춘다
      }
      it.x = clampNum(it.x, 0, 100 - it.w);
      it.y = clampNum(it.y, 0, 100 - it.h);
    });
    if (typeof m.note !== 'string') m.note = '';
    return m;
  }

  /** 그 달 메모 — 아직 없으면 예전 보관함 사진을 옮겨 첫 캔버스를 만든다 */
  async function getMemo(month) {
    const st = await tx('memos', 'readonly');
    const row = await reqP(st.get(month));
    if (row) return normalizeMemo(row, month);
    const legacy = await getMonth(month);
    const items = memoItemsFromLegacy(legacy);
    const rec = { month: month, items: items, note: '', updatedAt: 0 };
    if (items.length) {
      rec.migratedFrom = 'archive';
      rec.migratedAt = Date.now();
      rec.migratedCount = items.length;
      await putMemo(rec);
    }
    return rec;
  }
  async function putMemo(m) {
    m.updatedAt = Date.now();
    const st = await tx('memos', 'readwrite');
    await reqP(st.put(m));
  }
  async function getAllMemos() {
    const st = await tx('memos', 'readonly');
    const rows = await reqP(st.getAll());
    return rows.map(function (m) { return normalizeMemo(m, m.month); });
  }

  /* ---------------- 설정 ---------------- */
  const SETTINGS_KEY = 'nurungji.settings.v1';
  const settings = Object.assign({
    calClientId: '', driveClientId: '', clientSecret: '',
    googleNative: false, googleEmail: '', googleExpiresAt: 0, googleScopes: [],
    accountMode: 'auto',              // auto | off | always
    lastExportAt: 0, lastBackupAt: 0, lastSyncAt: 0
  }, readJSON(localStorage.getItem(SETTINGS_KEY)) || {});
  function saveSettings() { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }

  /* ---------------- 안드로이드 브리지 ---------------- */
  const Bridge = window.NurungjiBridge || null;
  const hasBridge = !!Bridge;
  let netSeq = 0;
  const pending = new Map();

  function bridgeCall(fn) {
    return new Promise((resolve, reject) => {
      const id = 'c' + (++netSeq);
      pending.set(id, { resolve, reject });
      try { fn(id); } catch (e) { pending.delete(id); reject(e); }
      setTimeout(() => {
        if (pending.has(id)) { pending.delete(id); reject(new Error('응답 시간 초과')); }
      }, 180000);
    });
  }
  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64(bytes) {
    let s = '';
    const CH = 0x8000;
    for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(s);
  }

  /* ---------------- 사진 선택 화질 모드 (v1.2.3) ----------------
     월별 메모 `＋ 사진` 은 원본 해상도·화질 그대로 받아야 하므로 파일을 고르기 전에
     네이티브에 어느 쪽인지 알린다. 일간·계좌 사진은 지금처럼 네이티브가 긴 변 1080px 로 줄여 넘긴다. */
  let photoPickMode = 'daily';
  function setPhotoPickMode(mode) {
    photoPickMode = (mode === 'memo') ? 'memo' : 'daily';
    try {
      if (Bridge && typeof Bridge.setPhotoPickMode === 'function') Bridge.setPhotoPickMode(photoPickMode);
    } catch (e) { /* 브라우저 미리보기에는 네이티브가 없다 */ }
    return photoPickMode;
  }

  /* ---------------- 네트워크 ---------------- */
  const memTokens = {};
  async function netRequest(clientId, method, url, headers, body) {
    if (hasBridge) return await bridgeCall(id => Bridge.http(id, clientId || '', method, url, JSON.stringify(headers || {}), body || ''));
    const h = Object.assign({}, headers);
    if (clientId && memTokens[clientId]) h.Authorization = 'Bearer ' + memTokens[clientId];
    const res = await fetch(url, { method, headers: h, body: body || undefined });
    return { status: res.status, body: await res.text() };
  }
  async function netUpload(clientId, url, headers, bodyText, method) {
    method = method || 'POST';
    if (!hasBridge) {
      const h = Object.assign({}, headers);
      if (clientId && memTokens[clientId]) h.Authorization = 'Bearer ' + memTokens[clientId];
      const res = await fetch(url, { method, headers: h, body: bodyText });
      return { status: res.status, body: await res.text() };
    }
    const bytes = new TextEncoder().encode(bodyText);
    const id = 'u' + (++netSeq);
    const p = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    Bridge.uploadBegin(id, clientId, method, url, JSON.stringify(headers || {}));
    const CHUNK = 280000;
    for (let off = 0; off < bytes.length; off += CHUNK) {
      if (!Bridge.uploadChunk(id, bytesToB64(bytes.subarray(off, off + CHUNK)))) throw new Error('업로드 준비 실패');
    }
    Bridge.uploadEnd(id);
    return await p;
  }
  async function netDownloadText(clientId, url, headers) {
    if (!hasBridge) {
      const h = Object.assign({}, headers);
      if (clientId && memTokens[clientId]) h.Authorization = 'Bearer ' + memTokens[clientId];
      const res = await fetch(url, { headers: h });
      return { status: res.status, body: await res.text() };
    }
    const id = 'd' + (++netSeq);
    const info = await new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    const parts = [];
    let off = 0;
    while (off < info.size) {
      const b64 = Bridge.cacheRead(id, off, 240000);
      if (!b64) break;
      const bytes = b64ToBytes(b64);
      parts.push(bytes);
      off += bytes.length;
    }
    Bridge.cacheClear(id);
    const total = parts.reduce((n, b) => n + b.length, 0);
    const all = new Uint8Array(total);
    let o = 0;
    for (const b of parts) { all.set(b, o); o += b.length; }
    return { status: info.status, body: new TextDecoder().decode(all) };
  }

  /* ---------------- 사진 ---------------- */
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve({ img, url });
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('이미지를 읽을 수 없습니다')); };
      img.src = url;
    });
  }
  function drawTo(canvas, img, maxSide) {
    const sw = img.naturalWidth || img.width || 1, sh = img.naturalHeight || img.height || 1;
    const ratio = Math.min(1, maxSide / Math.max(sw, sh));
    canvas.width = Math.max(1, Math.round(sw * ratio));
    canvas.height = Math.max(1, Math.round(sh * ratio));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  }
  function canvasBlob(canvas, quality) {
    return new Promise(resolve => canvas.toBlob(b => resolve(b), 'image/jpeg', quality));
  }
  /* v1.3.3 — 일간·계좌 사진도 원본 해상도·화질 그대로 보관한다.
     v1.2.3 까지는 일간 사진을 긴 변 1080px · JPEG 0.78 로 줄여 담아 영수증·캡처의 글자가
     알아볼 수 없을 만큼 뭉개졌다(사용자 제보). 이제 사진은 다시 인코딩하지 않고 고른 파일을
     그대로 담아, 크게 보기에서 원본 그대로 읽을 수 있다. */
  const PHOTO_MAX_SIDE = 1080;      // 예전 일간 사진 규격 — 새 사진에는 쓰지 않는다(백업 호환용으로만 남김)
  const PHOTO_QUALITY = 0.95;       // 다시 담아야 할 때(브라우저가 못 읽는 형식)의 화질
  const MEMO_PHOTO_QUALITY = 0.95;  // 월별 메모와 같은 값 — 이름만 옛 호환용
  /** 사진 파일을 원본 해상도·화질 그대로 담는다 (일간·계좌·월별 메모 모두) */
  async function importPhotoFile(file, dayDate, cat) {
    const { img, url } = await loadImage(file);
    try {
      const nw = img.naturalWidth || img.width || 1, nh = img.naturalHeight || img.height || 1;
      // 원본 해상도·화질 그대로 — 다시 인코딩하지 않고 고른 파일을 그대로 담는다.
      // (브라우저가 읽을 수 있는 다른 형식만 원본 픽셀 수 그대로 JPEG 로 담는다)
      let blob = file;
      if (!/^image\/(jpeg|png|webp)$/i.test(file.type || '')) {
        const full = document.createElement('canvas');
        drawTo(full, img, Math.max(nw, nh));      // 해상도 축소 없음
        const made = await canvasBlob(full, PHOTO_QUALITY);
        if (made) blob = made;
      }
      const thumb = document.createElement('canvas');
      drawTo(thumb, img, 240);
      const tBlob = await canvasBlob(thumb, 0.7);
      try { img.src = ''; } catch (e) { /* 무시 */ }
      const rec = {
        id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        day: dayDate, cat: cat || 'day', blob, thumb: tBlob, w: nw, h: nh, ts: Date.now()
      };
      await putPhoto(rec);
      return { id: rec.id, w: rec.w, h: rec.h, ts: rec.ts };
    } finally { URL.revokeObjectURL(url); }
  }
  const urlCache = new Map();
  function revokeAll() { urlCache.forEach(u => URL.revokeObjectURL(u)); urlCache.clear(); }
  async function photoUrl(id, thumb) {
    const key = id + (thumb ? ':t' : '');
    if (urlCache.has(key)) return urlCache.get(key);
    const rec = await getPhoto(id);
    if (!rec) return '';
    const b = thumb ? (rec.thumb || rec.blob) : rec.blob;
    const u = URL.createObjectURL(b);
    urlCache.set(key, u);
    return u;
  }

  /* ---------------- 상태 ---------------- */
  const state = {
    weekStart: startOfWeek(new Date()),
    weekMode: 'diary',          // 'diary' | 'list' — 주간 탭은 다이어리 보기가 기본
    weekZoom: 1,                // 다이어리 보기 확대 배율 (1 = 화면 폭 맞춤)
    photoMode: false,           // 사진 배치 모드 (v1.1.8) — 날짜 칸 사진을 끌어 옮긴다
    photoPrep: false,           // 네이티브가 고른 사진을 줄이는 중 (v1.1.9)
    photoSel: null,             // 고른 사진 { date, pid }
    weekDays: null,             // 지금 그린 주의 날짜별 기록 (사진 배치 저장용)
    pdfMonth: 0,                // 한 달 PDF에서 고른 달 (0 이면 보고 있는 화면의 달)
    diaryPage: 'week',          // 다이어리 보기 지금 장 — 'week' | 'memo'
    diaryMonth: '',             // 메모 장이면 그 달 (YYYY-MM)
    diaryMemo: null,            // 메모 장의 월별 메모 기록 { month, rec } — 사진 배치용 (v1.2.1)

    memoMonth: memoMonthKey(new Date()),
    view: 'week',
    prevView: 'week',
    day: todayStr(),
    dayData: null,
    memo: { rec: null, sel: null, selAt: 0, legacy: null, photoMode: false },
    lightbox: { list: [], idx: 0 }
  };

  /* ---------------- 사진 자르기 (v1.1.8) ----------------
     일간 사진·월별 메모 사진·종이 다이어리 사진 어디서든 [✂️ 자르기]로 열린다.
     자른 결과는 저장된 원본(긴 변 1080px) 그대로의 해상도로 JPEG 에 다시 담고,
     사진 비율(w/h)이 바뀌므로 날짜 칸 사진 배치·메모 상자·PDF 에도 바로 반영된다. */
  const CROP_RATIOS = { free: 0, '1:1': 1, '4:3': 4 / 3, '16:9': 16 / 9, '3:4': 3 / 4 };
  let cropState = null;
  let cropUrl = '';

  function paintCropBox() {
    const box = $('#cropBox');
    if (!box || !cropState) return;
    const b = cropState.box;
    box.style.left = b.x.toFixed(2) + '%';
    box.style.top = b.y.toFixed(2) + '%';
    box.style.width = b.w.toFixed(2) + '%';
    box.style.height = b.h.toFixed(2) + '%';
  }
  function cropSetRatio(name) {
    if (!cropState) return;
    cropState.ratio = name;
    $$('#cropRatios .mini-btn[data-ratio]').forEach(b => b.classList.toggle('on', b.dataset.ratio === name));
    const r = CROP_RATIOS[name] || 0;
    if (!r) return;
    const stage = $('#cropStage');
    const sw = stage.clientWidth, sh = stage.clientHeight;
    if (!sw || !sh) return;
    let w = sw, h = w / r;
    if (h > sh) { h = sh; w = h * r; }
    cropState.box = { x: (sw - w) / 2 / sw * 100, y: (sh - h) / 2 / sh * 100, w: w / sw * 100, h: h / sh * 100 };
    paintCropBox();
  }
  function cropResetBox() {
    if (!cropState) return;
    cropState.ratio = 'free';
    cropState.box = { x: 0, y: 0, w: 100, h: 100 };
    $$('#cropRatios .mini-btn[data-ratio]').forEach(b => b.classList.toggle('on', b.dataset.ratio === 'free'));
    paintCropBox();
  }
  function closeCropModal() {
    $('#cropModal').classList.add('hidden');
    cropState = null;
    if (cropUrl) { URL.revokeObjectURL(cropUrl); cropUrl = ''; }
    const img = $('#cropImg');
    if (img) img.removeAttribute('src');
  }
  /** 사진 한 장을 자르기 창으로 연다 */
  async function openCropModal(pid) {
    const rec = await getPhoto(pid);
    if (!rec || !rec.blob) { toast('사진을 찾지 못했습니다', 2600); return null; }
    if (cropUrl) { URL.revokeObjectURL(cropUrl); cropUrl = ''; }
    cropUrl = URL.createObjectURL(rec.blob);
    $('#cropModal').classList.remove('hidden');
    const img = $('#cropImg'), stage = $('#cropStage');
    img.src = cropUrl;
    await new Promise(res => {
      if (img.complete && img.naturalWidth) return res();
      img.onload = () => res();
      img.onerror = () => res();
    });
    const nw = img.naturalWidth || rec.w || 1, nh = img.naturalHeight || rec.h || 1;
    const sheet = $('#cropModal .crop-sheet');
    const avail = Math.max(180, (sheet ? sheet.clientWidth : 380) - 36);
    const maxH = Math.max(180, Math.round(window.innerHeight * 0.42));
    const scale = Math.min(avail / nw, maxH / nh);
    const w = Math.max(60, Math.round(nw * scale)), h = Math.max(60, Math.round(nh * scale));
    stage.style.width = w + 'px';
    stage.style.height = h + 'px';
    img.style.width = w + 'px';
    img.style.height = h + 'px';
    cropState = { pid, nw, nh, box: { x: 0, y: 0, w: 100, h: 100 }, ratio: 'free' };
    cropResetBox();
    const note = $('#cropNote');
    if (note) note.textContent = `원본 ${nw}×${nh} · 상자를 끌어 옮기고, 모서리를 끌어 자를 범위를 정하세요.`;
    return { w, h, nw, nh };
  }
  /** 자르기 상자 — 끌어서 옮기기, 모서리 네 곳으로 크기 조절 (비율 고정 지원) */
  function bindCropDrag() {
    const box = $('#cropBox');
    if (!box || box.dataset.bound === '1') return;
    box.dataset.bound = '1';
    box.addEventListener('pointerdown', ev => {
      if (!cropState) return;
      if (ev.button !== undefined && ev.button !== 0) return;
      const handle = ev.target.closest ? ev.target.closest('.cb-h') : null;
      ev.preventDefault();
      ev.stopPropagation();
      const stage = $('#cropStage');
      const sw = stage.clientWidth, sh = stage.clientHeight;
      if (!sw || !sh) return;
      const sx = ev.clientX, sy = ev.clientY;
      const st = Object.assign({}, cropState.box);
      const ratio = CROP_RATIOS[cropState.ratio] || 0;
      const applyRatio = b => {
        if (!ratio) return b;
        const wPct = b.w;
        let hPct = (wPct / 100 * sw / ratio) / sh * 100;
        if (handle && handle.dataset.h.indexOf('n') >= 0) {
          const bottom = b.y + b.h;
          b.y = Math.max(0, bottom - hPct);
          hPct = bottom - b.y;
        } else if (handle && handle.dataset.h.indexOf('s') >= 0) {
          hPct = Math.min(hPct, 100 - b.y);
        } else {
          b.y = clampNum(b.y, 0, Math.max(0, 100 - hPct));
          hPct = Math.min(hPct, 100 - b.y);
        }
        b.h = hPct;
        if (b.x + b.w > 100) b.x = Math.max(0, 100 - b.w);
        return b;
      };
      const onMove = e => {
        const dx = (e.clientX - sx) / sw * 100, dy = (e.clientY - sy) / sh * 100;
        const b = Object.assign({}, st);
        if (!handle) {
          b.x = clampNum(st.x + dx, 0, Math.max(0, 100 - st.w));
          b.y = clampNum(st.y + dy, 0, Math.max(0, 100 - st.h));
        } else {
          let x1 = st.x, y1 = st.y, x2 = st.x + st.w, y2 = st.y + st.h;
          const dir = handle.dataset.h;
          if (dir.indexOf('w') >= 0) x1 = clampNum(st.x + dx, 0, x2 - 4);
          if (dir.indexOf('e') >= 0) x2 = clampNum(st.x + st.w + dx, x1 + 4, 100);
          if (dir.indexOf('n') >= 0) y1 = clampNum(st.y + dy, 0, y2 - 4);
          if (dir.indexOf('s') >= 0) y2 = clampNum(st.y + st.h + dy, y1 + 4, 100);
          b.x = x1; b.y = y1; b.w = x2 - x1; b.h = y2 - y1;
        }
        cropState.box = applyRatio(b);
        paintCropBox();
      };
      const up = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
  }
  /** 자른 결과를 사진에 다시 담는다 — 원본 해상도 그대로(일간은 긴 변 1080px 이내) JPEG,
      월별 메모 사진은 자른 영역의 원본 픽셀 그대로를 높은 화질(0.95)로 담는다 (v1.2.3) */
  async function applyCrop() {
    if (!cropState) return null;
    const c = cropState;
    const img = $('#cropImg');
    const sx = Math.max(0, Math.round(c.box.x / 100 * c.nw));
    const sy = Math.max(0, Math.round(c.box.y / 100 * c.nh));
    const cw = Math.max(8, Math.min(Math.round(c.box.w / 100 * c.nw), c.nw - sx));
    const ch = Math.max(8, Math.min(Math.round(c.box.h / 100 * c.nh), c.nh - sy));
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(img, sx, sy, cw, ch, 0, 0, cw, ch);
    const src = await getPhoto(c.pid);
    // 원본 화질 그대로 — 자른 픽셀을 줄이지도, 뭉개지지도 않게 (v1.3.3: 일간 사진도)
    const quality = PHOTO_QUALITY;
    // 썸네일은 자른 캔버스에서 바로 뽑는다 — 저장된 사진을 다시 읽어 디코드하지 않아 빠르다 (v1.2.3)
    const thumbCanvas = document.createElement('canvas');
    drawTo(thumbCanvas, canvas, 240);
    const [blob, thumb] = await Promise.all([canvasBlob(canvas, quality), canvasBlob(thumbCanvas, 0.7)]);
    if (!blob) { toast('자르지 못했습니다', 2600); return null; }
    const rec = src || await getPhoto(c.pid);
    if (!rec) { toast('사진을 찾지 못했습니다', 2600); return null; }
    rec.blob = blob;
    rec.thumb = thumb;
    rec.w = cw;
    rec.h = ch;
    rec.ts = Date.now();
    await putPhoto(rec);
    await syncPhotoDims(c.pid, cw, ch);
    closeCropModal();
    revokeAll();
    toast(`사진을 ${cw}×${ch}로 잘랐습니다`, 3000);
    if (!$('#lightbox').classList.contains('hidden')) await paintLightbox();
    const view = state.view;
    if (view === 'memo') await renderMemo();
    else if (view === 'week') await renderWeek();
    else { state.dayData = await getDay(state.day); await renderDay(); }
    return { w: cw, h: ch };
  }
  /** 사진을 다시 잘라 비율이 바뀌면 그 사진을 쓰는 모든 기록의 크기 정보를 맞춘다 */
  async function syncPhotoDims(pid, w, h) {
    const ar = (w > 0 && h > 0) ? w / h : 0.75;
    try {
      for (const d of await getAllDays()) {
        let hit = false;
        (d.photos || []).forEach(p => {
          if (p.id !== pid) return;
          p.w = w; p.h = h; hit = true;
          // 종이 다이어리 자유 배치 — 상자 높이도 새 비율로 다시 계산한다 (v1.2.0 · v1.3.2)
          if (p.layout) {
            const L = photoLayoutOf(p);
            const ratio = freeLayerRatio(pid);
            if (L && L.u === 'w') {
              p.layout = { x: Number(L.x.toFixed(2)), y: Number(L.y.toFixed(2)),
                w: Number(L.w.toFixed(2)), h: Number((L.w / ar).toFixed(2)), u: 'w' };
            } else if (L && ratio) {
              L.h = clampNum(L.w * ratio / ar, 1, 100);
              L.y = clampNum(L.y, 0, Math.max(0, 100 - L.h));
              p.layout = { x: Number(L.x.toFixed(2)), y: Number(L.y.toFixed(2)),
                w: Number(L.w.toFixed(2)), h: Number(L.h.toFixed(2)) };
            }
          }
        });
        ((d.account && d.account.photos) || []).forEach(p => { if (p.id === pid) { p.w = w; p.h = h; hit = true; } });
        if (hit) await putDay(d);
      }
      for (const m of await getAllMemos()) {
        let hit = false;
        (m.items || []).forEach(it => {
          if (it.photoId !== pid) return;
          it.ar = ar;
          fitMemoPhotoBox(it);              // 월별 메모 상자도 새 비율에 꼭 맞춘다
          it.y = clampNum(it.y, 0, Math.max(0, 100 - it.h));
          hit = true;
        });
        if (hit) await putMemo(m);
      }
      for (const m of await getAllMonths()) {
        let hit = false;
        (m.items || []).forEach(it => (it.photos || []).forEach(p => { if (p.id === pid) { p.w = w; p.h = h; hit = true; } }));
        if (hit) await putMonth(m);
      }
    } catch (e) { /* 크기 정보 갱신 실패는 다음 그리기에서 원래대로 보인다 */ }
  }

  /** 그 사진이 놓인 날짜 칸(레이어)의 가로/세로 비율 — 화면에 있으면 그 값을, 없으면 마지막으로 잰 값을 쓴다 */
  function freeLayerRatio(pid) {
    try {
      const el = document.querySelector(`#wdPage .wd-ph.ph-free[data-pid="${pid}"]`);
      const box = el && el.closest ? el.closest('.wd-phlayer') : null;
      const r = box ? box.getBoundingClientRect() : null;
      if (r && r.width && r.height) {
        state.wdLayerRatio = r.width / r.height;
        return state.wdLayerRatio;
      }
    } catch (e) { /* 무시 */ }
    return state.wdLayerRatio || 0;
  }

  /* ---------------- 화면 전환 ---------------- */
  function updateHeader() {
    const t = $('#viewTitle'), r = $('#viewRange');
    $$('.tab').forEach(b => b.classList.toggle('on', b.dataset.view === state.view));
    if (state.view === 'week' && state.weekMode === 'diary' && state.diaryPage === 'memo') {
      const ym = memoYearMonth(state.diaryMonth || memoMonthKey(new Date()));
      t.textContent = `${ym.year}년 ${ym.month}월 메모`;
      r.textContent = '월별 메모 · 가로 A4 다이어리 장';
      document.title = '누룽지 다이어리 · ' + t.textContent;
      return;
    }
    if (state.view === 'week') {
      t.textContent = weekTitleOf(state.weekStart);
      // 다이어리 보기는 굿노트 주간 장처럼 일~토로 보여 주므로 범위도 일~토로 적는다
      r.textContent = state.weekMode === 'diary'
        ? rangeLabel(addDays(state.weekStart, -1)) + ' (일~토)'
        : rangeLabel(state.weekStart);
    } else if (state.view === 'memo') {
      const ym = memoYearMonth(state.memoMonth);
      t.textContent = `${ym.year}년 ${ym.month}월 메모`;
      r.textContent = `관리비 · 급여 · 자산 캡처 자유 배치`;
    } else {
      const d = parseYmd(state.day);
      t.textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEKDAYS[d.getDay()]}요일`;
      r.textContent = weekTitleOf(startOfWeek(d)) + (state.day === todayStr() ? ' · 오늘' : '');
    }
    document.title = '누룽지 다이어리 · ' + t.textContent;
  }
  function setView(view, opts) {
    opts = opts || {};
    if (state.view !== view && !opts.silent) state.prevView = state.view;
    state.view = view;
    const diary = view === 'week' && state.weekMode === 'diary';
    if (!diary && state.photoMode) setPhotoMode(false);
    if (view !== 'memo' && state.memo.photoMode) setMemoPhotoMode(false);   // 월별 메모를 떠나면 종이 보기로 돌아간다 (v1.2.2)
    $('#weekBar').classList.toggle('hidden', view !== 'week');
    $('#weekView').classList.toggle('hidden', view !== 'week' || diary);
    $('#weekDiary').classList.toggle('hidden', !diary);
    $('#weekZoom').classList.toggle('hidden', !diary);
    $('#weekFoot').classList.toggle('hidden', view !== 'week' || diary);
    $('#memoView').classList.toggle('hidden', view !== 'memo');
    $('#dayView').classList.toggle('hidden', view !== 'day');
    $('#dayView').setAttribute('aria-hidden', view !== 'day' ? 'true' : 'false');
    const views = $('#views');
    if (views) views.scrollTop = 0;
    updateHeader();
    if (view === 'week') return renderWeek();
    if (view === 'memo') return renderMemo();
    return renderDay();
  }

  /* ---------------- 주간 화면 ---------------- */
  async function renderWeek() {
    if (state.weekMode === 'diary') return renderWeekDiary();
    revokeAll();
    const mon = state.weekStart;
    const sun = addDays(mon, 6);
    const days = await getDaysRange(ymd(mon), ymd(sun));
    const host = $('#weekView');
    host.innerHTML = '';
    const tstr = todayStr();
    let recorded = 0, photos = 0, scheds = 0, medsDone = 0;

    for (let i = 0; i < 7; i++) {
      const date = addDays(mon, i);
      const ds = ymd(date);
      const day = days[ds] || emptyDay(ds);
      const hasData = dayHasData(day);
      if (hasData) recorded++;
      photos += (day.photos || []).length;
      scheds += (day.schedules || []).length;
      medsDone += day.meds.done ? 1 : 0;
      host.appendChild(await buildDayCard(day, date, ds === tstr, hasData));
    }

    $('#weekFoot').innerHTML = `${recorded}일 기록 · 일정 ${scheds}개 · 약 복용 ${medsDone}일 · 사진 ${photos}장` +
      (settings.lastBackupAt ? ` · 드라이브 백업 ${fmtAgo(settings.lastBackupAt)}` : '') +
      `<br>카드를 누르면 그날 상세로 들어갑니다.`;
    updateHeader();
  }
  function dayHasData(day) {
    return !!(day.memo || day.schedules.length || day.photos.length || day.weather || day.shift || moodKeysOf(day).length
      || day.meals.breakfast || day.meals.lunch || day.meals.dinner || day.meals.snack
      || day.meds.done || day.meds.note
      || evChargeOf(day) > 0
      || day.account.amount || day.account.pension || day.account.isa || day.account.index || day.account.note || day.account.photos.length);
  }

  async function buildDayCard(day, date, isToday, hasData) {
    const wd = date.getDay();
    const btn = document.createElement('button');
    btn.className = 'day-card' + (isToday ? ' today' : '') + (hasData ? '' : ' empty');
    btn.dataset.date = day.date;

    const wcls = wd === 0 ? ' sun' : (wd === 6 ? ' sat' : '');
    const badge = day.shift && SHIFTS[day.shift] ? `<span class="badge ${SHIFTS[day.shift].cls}">${SHIFTS[day.shift].label}</span>` : '';
    const weatherOpt = WEATHERS.find(w => w.k === day.weather);
    const wIco = weatherOpt ? `<span class="w-ico" title="${weatherOpt.label}">${weatherOpt.e}</span>` : '';
    const temp = day.temp ? `<span class="badge other">${esc(day.temp)}</span>` : '';
    const medLabel = medTakenLabel(day.meds);
    const medBadge = medLabel ? `<span class="badge med">💊 ${medLabel}</span>` : '';
    // 기분 배지 — 여럿이면 앞의 3개까지 이름과 함께, 나머지는 +n (v1.3.6)
    const moods = moodOpts(day);
    const moodBadge = moods.length
      ? moods.slice(0, 3).map(m => `<span class="badge mood" title="${m.label}">${m.e} ${m.label}</span>`).join('') +
        (moods.length > 3 ? `<span class="badge mood" title="${esc(moodTitle(day))}">+${moods.length - 3}</span>` : '')
      : '';
  // ⚡ 전기차 충전 — 그날 금액, 말일이면 그 달 합계
  const evSum = isMonthEnd(day.date) ? await evMonthSum(date.getFullYear(), date.getMonth() + 1) : null;
  const evBadge = evHeadBadge(day, 'dc', evSum);

    let body = '';

    // 스케줄 — 잘리지 않고 그대로 읽히게
    const list = (day.schedules || []).slice().sort((a, b) => (a.time || '').localeCompare(b.time || ''));
    if (list.length) {
      const show = list.slice(0, 5).map(s => `
        <div class="dc-sched-line${s.done ? ' done' : ''}">
          ${s.time ? `<span class="t">${esc(s.time)}</span>` : ''}
          <span class="n">${esc(s.title)}</span>
        </div>`).join('');
      const more = list.length > 5 ? `<div class="dc-sched-line more">+${list.length - 5}개 더</div>` : '';
      body += `<div class="dc-sec">${show}${more}</div>`;
    }

    // 하루 일과 메모 (전문)
    if (day.memo) body += `<div class="dc-memo">${esc(day.memo.trim())}</div>`;

    // 식단 (점심·저녁)
    const mealLines = MEALS.filter(([k]) => day.meals[k])
      .map(([k, l]) => `<div class="dc-meal"><b>${l}</b> ${esc(day.meals[k])}</div>`).join('');
    if (mealLines) body += `<div class="dc-sec">${mealLines}</div>`;

    // 약 메모
    if (day.meds.note) body += `<div class="dc-meal">💊 ${esc(day.meds.note)}</div>`;

    // 사진
    if ((day.photos || []).length) {
      const ids = day.photos.slice(0, 4).map(p => p.id);
      const urls = await Promise.all(ids.map(id => photoUrl(id, true)));
      body += `<div class="dc-photos">` + urls.map((u, idx) => u ? `<img class="dc-photo" src="${u}" data-pid="${esc(ids[idx])}" alt="">` : '').join('') +
        (day.photos.length > 4 ? `<div class="dc-photo-more">+${day.photos.length - 4}</div>` : '') + `</div>`;
    }

    if (!hasData) body += `<div class="dc-nodata">${isToday ? '오늘의 기록을 남겨 보세요' : '기록 없음'}</div>`;

    btn.innerHTML = `
      <div class="dc-date">
        <div class="dc-wd${wcls}">${WEEKDAYS[wd]}</div>
        <div class="dc-num">${date.getDate()}</div>
        ${isToday ? '<div class="dc-today-dot"></div>' : ''}
      </div>
      <div class="dc-main">
        <div class="dc-badges">${badge}${wIco}${moodBadge}${medBadge}${evBadge}${temp}</div>
        ${body}
      </div>`;
    btn.addEventListener('click', () => openDay(day.date));
    return btn;
  }

  function fmtAgo(ts) {
    const d = Math.floor((Date.now() - ts) / 60000);
    if (d < 1) return '방금';
    if (d < 60) return d + '분 전';
    const h = Math.floor(d / 60);
    if (h < 24) return h + '시간 전';
    return Math.floor(h / 24) + '일 전';
  }

  /* ---------------- 주간 다이어리 보기 (굿노트 스타일) ----------------
     백업 PDF의 주간 장과 같은 4열 × 2행이다. 왼쪽 위 MEMO 칸 아래에 그 주의
     자금현황을 모아 두고, 이어서 일~토 7칸을 한눈에 본다. 날짜 칸을 누르면
     그날 [일간] 편집으로 넘어간다. 맨 아래 자금현황(💰 …) 줄까지만 보여 주고
     그 아래에 다른 내용은 두지 않는다. */
  const WEEK_ZOOMS = [1, 1.35, 1.7, 2.1, 2.6];

  /** 주간 다이어리 장의 머리줄 월 탭 (1~12 + memo) — 실제 다이어리 색인처럼 눌러서 넘긴다 */
  function wdMonthTabs(activeMonth, memoPage) {
    let s = '<div class="wd-tabs">';
    for (let m = 1; m <= 12; m++) {
      s += `<button type="button" class="wd-tab${(!memoPage && m === activeMonth) ? ' on' : ''}" data-m="${m}"` +
        ` aria-label="${m}월 주간으로">${m}</button>`;
    }
    s += `<button type="button" class="wd-tab memo${memoPage ? ' on' : ''}" data-m="memo"` +
      ` aria-label="${activeMonth}월 메모로">memo</button></div>`;
    return s;
  }
  /** 일~토 주 — 앱의 주(월요일 시작)에서 일요일로 물러나 굿노트 주간 장과 맞춘다 */
  function diaryWeekOf(start) {
    const year = addDays(start, 4).getFullYear();
    const weeks = weeksOfYear(year);
    const found = weeks.find(w => ymd(w.start) === ymd(start));
    let no = found ? found.no : Math.round((start - weeks[0].start) / 604800000) + 1;
    no = Math.max(1, Math.min(52, no));
    return { year, no, start: new Date(start.getTime()), end: addDays(start, 6) };
  }
  /** 날짜마다 ‘그 전에 마지막으로 남긴 계좌 합계’ — 전날 대비 증감을 칸 안에 같이 적는다 */
  async function prevTotalsFor(dates) {
    const rows = (await getAllDays()).filter(d => accountTotal(d) !== null)
      .sort((a, b) => a.date.localeCompare(b.date));
    const out = {};
    let i = 0, last = null;
    for (const ds of dates) {
      while (i < rows.length && rows[i].date < ds) { last = accountTotal(rows[i]); i++; }
      out[ds] = last;
    }
    return out;
  }
  /** 그날 칸의 머리 — 날짜·요일·근무조·날씨·기분 (+ 말일이면 ⚡ 그달 충전 합계) */
  function wdDayHead(day, d, wd, evSum) {
    const sh = day.shift && SHIFTS[day.shift]
      ? `<span class="wd-sh ${SHIFTS[day.shift].cls}">${SHIFTS[day.shift].short}</span>` : '';
    const we = WEATHERS.find(w => w.k === day.weather);
    const mo = moodEmojis(day, 3);
    // 💊 약 복용은 일정란 대신 머리줄에 작은 배지로 (v1.3.0)
    const med = day.meds && day.meds.done
      ? `<span class="wd-med" title="약 복용${day.meds.time ? ' ' + esc(day.meds.time) : ''}">💊</span>` : '';
    return `<div class="wd-dhead">
        <span class="wd-ddate">${mmd(d)}</span>
        <span class="wd-dwd${wd === 0 ? ' sun' : (wd === 6 ? ' sat' : '')}">${WEEKDAYS[wd]}</span>
        ${sh}${we ? `<span class="wd-w">${we.e}</span>` : ''}${mo ? `<span class="wd-mood" title="${esc(moodTitle(day))}">${mo}</span>` : ''}
        ${med}${evHeadBadge(day, 'wd', evSum)}
      </div>`;
  }
  /** 주간 다이어리 한 장의 HTML — #wdPage 안에 그대로 그린다 */
  async function weekDiaryHtml(year, wk, days, prevMap) {
    const month = weekMonthOf(wk.start);
    const cells = [];
    const tstr = todayStr();
    for (let i = 0; i < 7; i++) {
      const d = addDays(wk.start, i);
      const ds = ymd(d);
      const day = days[ds] || emptyDay(ds);
      const wd = d.getDay();
      // 사진은 날짜 칸 본문(계좌 줄 위)에 백분율 좌표로 놓는다 — PDF와 같은 좌표계
      const photos = await photoLayerHtml(day, 'wd', id => photoUrl(id, true));
      // 말일 칸에는 그 달 ⚡ 전기차 충전 합계를 머리줄에 함께 보여 준다
      const evSum = isMonthEnd(ds) ? await evMonthSum(d.getFullYear(), d.getMonth() + 1) : null;
      cells.push(`<button type="button" class="wd-cell wd-day${ds === tstr ? ' today' : ''}" data-date="${ds}"
          aria-label="${mmd(d)} ${WEEKDAYS[wd]}요일 일간 보기">
          ${wdDayHead(day, d, wd, evSum)}
          <div class="wd-dbody ruled${cellDensityClass(day)}">
            <div class="wd-darea">
              <div class="wd-dinner">
                ${dayCellInner(day, prevMap[ds], { skipAccount: true, prefix: 'wd' })}
              </div>
              ${photos}
            </div>
            ${accountOneLine(day, prevMap[ds], 'wd-acc-line')}
          </div>
        </button>`);
    }
    return `
      ${wdMonthTabs(month, false)}
      <div class="wd-head">
        <span class="wd-mnum">${month}</span>
        <span class="wd-name">WEEKLY</span>
        <span class="wd-year">${year}</span>
        <span class="wd-range">${mmd(wk.start)} – ${mmd(wk.end)} · ${wk.no}번째 주</span>
      </div>
      <div class="wd-grid">
        <div class="wd-cell wd-fill">
          <div class="wd-memo-head">MEMO</div>
          <div class="wd-memo-body"></div>
        </div>
        ${cells[0]}${cells[1]}${cells[2]}
        ${cells[3]}${cells[4]}${cells[5]}${cells[6]}
      </div>`;
  }

  async function renderWeekDiary() {
    const host = $('#wdPage');
    if (!host) return;
    if (state.diaryPage === 'memo') return renderDiaryMemo();
    if (state.photoSel && state.photoSel.kind === 'diaryMemo') state.photoSel = null;   // ○월 메모 사진 선택은 메모 장에서만
    const mon = state.weekStart;
    const start = addDays(mon, -1);            // 일요일
    const end = addDays(start, 6);             // 토요일
    const days = await getDaysRange(ymd(start), ymd(end));
    const dates = [];
    for (let i = 0; i < 7; i++) dates.push(ymd(addDays(start, i)));
    const prevMap = await prevTotalsFor(dates);
    const wk = diaryWeekOf(start);
    revokeAll();
    unwatchPhotoLayers();                // 다시 그리기 전에 예전 칸 관찰을 놓는다
    host.dataset.week = ymd(wk.start);
    host.innerHTML = await weekDiaryHtml(wk.year, wk, days, prevMap);
    state.weekDays = days;
    $$('#wdPage .wd-day').forEach(b => b.addEventListener('click', () => {
      if (state.photoMode) return;          // 사진 배치 중에는 일간으로 넘어가지 않는다
      openDay(b.dataset.date);
    }));
    applyWeekZoom();                       // 칸 폭을 먼저 확정한 뒤에 사진을 앉힌다
    syncPhotoHeights(host);
    watchPhotoLayers(host);
    $$('#wdPage .wd-tab').forEach(b => b.addEventListener('click', () => { goDiaryMonth(b.dataset.m); }));
    paintPhotoMode();
    updateHeader();
  }

  /** 지금 다이어리 장이 가리키는 달 — 주간 장은 그 주의 목요일이 속한 달 */
  function diaryWeekInfo() {
    return diaryWeekOf(addDays(state.weekStart, -1));
  }
  function weeksOfMonth(year, month) {
    return weeksOfYear(year).filter(w => weekMonthOf(w.start) === month);
  }
  /** 그 달 메모 장으로 */
  async function goDiaryMemo(year, month) {
    state.diaryPage = 'memo';
    state.diaryMonth = `${year}-${pad(month)}`;
    state.weekMode = 'diary';            // 목록 보기에서 넘어와도 메모 장이 보이게
    paintWeekMode();
    if (state.photoMode) setPhotoMode(false);
    await setView('week', { silent: true });
  }
  /** 그 달 첫 주간 장으로 */
  async function goDiaryMonthWeeks(year, month) {
    const weeks = weeksOfMonth(year, month);
    if (!weeks.length) return;
    state.diaryPage = 'week';
    state.weekStart = addDays(weeks[0].start, 1);      // 다이어리 주는 일요일 시작 → 월요일로
    await renderWeekDiary();
  }
  /** 머리줄 월 탭(1~12·memo)을 눌렀을 때 */
  async function goDiaryMonth(m) {
    const wk = diaryWeekInfo();
    if (m === 'memo') return goDiaryMemo(wk.year, weekMonthOf(wk.start));
    return goDiaryMonthWeeks(wk.year, Number(m) || 1);
  }
  /** 실제 다이어리처럼 — 그 달 마지막 주 다음은 그 달 메모 장, 그 다음은 다음 달 첫 주 */
  async function diaryGoNext() {
    if (state.diaryPage === 'memo') {
      const ym = memoYearMonth(state.diaryMonth);
      const d = new Date(ym.year, ym.month, 1);
      return goDiaryMonthWeeks(d.getFullYear(), d.getMonth() + 1);
    }
    const wk = diaryWeekInfo();
    const month = weekMonthOf(wk.start);
    const weeks = weeksOfMonth(wk.year, month);
    const idx = weeks.findIndex(w => ymd(w.start) === ymd(wk.start));
    if (idx >= 0 && idx === weeks.length - 1) return goDiaryMemo(wk.year, month);
    state.weekStart = addDays(state.weekStart, 7);
    await renderWeekDiary();
  }
  async function diaryGoPrev() {
    if (state.diaryPage === 'memo') {
      const ym = memoYearMonth(state.diaryMonth);
      const weeks = weeksOfMonth(ym.year, ym.month);
      state.diaryPage = 'week';
      if (weeks.length) state.weekStart = addDays(weeks[weeks.length - 1].start, 1);
      await renderWeekDiary();
      return;
    }
    const wk = diaryWeekInfo();
    const month = weekMonthOf(wk.start);
    const weeks = weeksOfMonth(wk.year, month);
    const idx = weeks.findIndex(w => ymd(w.start) === ymd(wk.start));
    if (idx === 0) {
      const prev = new Date(wk.year, month - 2, 1);
      return goDiaryMemo(prev.getFullYear(), prev.getMonth() + 1);
    }
    state.weekStart = addDays(state.weekStart, -7);
    await renderWeekDiary();
  }

  /** 그 달 ‘○월 메모’ 종이 장 — 1년 PDF 의 결산 장과 같은 비율·같은 자리로 보여 준다 */
  async function renderDiaryMemo() {
    const host = $('#wdPage');
    if (!host) return;
    const wk = diaryWeekInfo();
    const key = state.diaryMonth || `${wk.year}-${pad(weekMonthOf(wk.start))}`;
    const ym = memoYearMonth(key);
    let rec = null;
    try { rec = await getMemo(key); } catch (e) { rec = null; }
    if (!rec) rec = { month: key, items: [], note: '' };
    state.diaryMemo = { month: key, rec };        // 사진 배치(이동·크기)에서 쓸 기록
    if (state.photoSel && state.photoSel.kind !== 'diaryMemo') state.photoSel = null;
    if (state.photoSel && state.photoSel.month !== key) state.photoSel = null;
    const items = ((rec && rec.items) || []).slice().sort((a, b) => (a.z || 1) - (b.z || 1));
    revokeAll();
    const blocks = [];
    for (const it of items) {
      const geom = `left:${Number(it.x).toFixed(2)}%;top:${Number(it.y).toFixed(2)}%;` +
        `width:${Number(it.w).toFixed(2)}%;height:${Number(it.h).toFixed(2)}%;z-index:${it.z || 1}`;
      if (it.type === 'photo') {
        const u = await photoUrl(it.photoId, false);
        if (!u) continue;
        // 사진 배치를 켜면 이 상자를 눌러 선택하고 끌어 옮기거나 모서리로 크기를 바꾼다
        blocks.push(`<span class="wms-item wms-photo" data-id="${it.id}" data-pid="${it.photoId}"` +
          ` data-ar="${(Number(it.ar) || 0.75).toFixed(3)}" style="${geom}">` +
          `<img src="${u}" alt="" draggable="false"><i class="wms-handle" aria-hidden="true"></i></span>`);
      } else {
        blocks.push(`<div class="wms-item wms-note" data-id="${it.id}" style="${geom}">${esc(it.text || '')}</div>`);
      }
    }
    const photos = items.filter(i => i.type === 'photo').length;
    const notes = items.length - photos;
    const sub = items.length
      ? `사진 ${photos}장 · 글상자 ${notes}개`
      : '자유 배치 메모';
    const stage = blocks.length
      ? blocks.join('')
      : `<div class="wms-empty"><b>${ym.month}월 메모</b><span>(비어 있음)</span></div>`;
    host.dataset.page = 'memo';
    // v1.2.2 — ○월 메모 장에는 ⚡ 충전 합계를 넣지 않는다 (자유 배치 공간을 가리지 않게)
    host.innerHTML = `
      ${wdMonthTabs(ym.month, true)}
      <div class="wd-head">
        <span class="wd-mnum">${ym.month}</span>
        <span class="wd-name">MEMO</span>
        <span class="wd-year">${ym.year}</span>
        <span class="wd-range">${ym.month}월 결산 · 가로 A4</span>
      </div>
      <div class="wms-wrap"><div class="wms-stage" id="wmsStage">${stage}</div></div>
      <div class="wms-bar">
        <button type="button" class="mini-btn" id="wmsPrev">‹ ${ym.month}월 마지막 주</button>
        <button type="button" class="mini-btn" id="wmsEdit">✎ 이 달 메모 고치기</button>
        <button type="button" class="mini-btn" id="wmsNext">${ym.month === 12 ? '다음 해 1월' : (ym.month + 1) + '월'} ›</button>
      </div>`;
    // 글상자 글자는 종이 장 높이에 맞춰 키운다 (PDF 와 같은 자리, 읽을 수 있는 크기)
    const stageEl = $('#wmsStage');
    if (stageEl) {
      const h = stageEl.getBoundingClientRect().height || 320;
      const fs = Math.max(9, Math.min(24, h * 0.026));
      $$('#wmsStage .wms-note').forEach(el => { el.style.fontSize = fs.toFixed(1) + 'px'; });
    }
    $$('#wdPage .wd-tab').forEach(b => b.addEventListener('click', () => { goDiaryMonth(b.dataset.m); }));
    $('#wmsPrev').addEventListener('click', () => diaryGoPrev());
    $('#wmsNext').addEventListener('click', () => diaryGoNext());
    $('#wmsEdit').addEventListener('click', async () => {
      state.memoMonth = key;
      await setView('memo');
      toast(`${ym.month}월 메모를 고칩니다 · 끌어서 옮기고 모서리로 크기 조절`, 3200);
    });
    applyWeekZoom();
    paintPhotoMode();          // 사진 배치 중이면 선택 표시·아래 바를 되살린다
    updateHeader();
  }

  /** 확대 배율을 화면에 적용한다.
      v1.3.4 — 종이는 언제나 A4 가로 본문(283×195.5mm) 한 장이고, 화면 폭에 맞춰
      종이 전체를 같은 배율로 zoom 한다. 그래서 칸의 가로:세로·글자 크기 대비 칸 폭·
      줄바꿈이 화면에서도 PDF 주간 장과 똑같다.
      세로 화면에서는 종이가 화면보다 넓어(900px 상당) 좌우로 밀어 보고,
      가로 화면에서는 화면 폭을 꽉 채운 뒤 남는 아래는 세로로 스크롤한다. */
  const MM_PX = 96 / 25.4;                        // CSS 1mm = 3.7795px
  const WD_PAPER_PX_W = 283 * MM_PX;              // PDF 주간 장과 같은 본문 폭 (1069.6px)
  const WD_PAPER_W = 900;                         // 세로 화면에서 종이를 그리는 기준 폭(px)
  /** 종이 메모 칸 한 줄에 들어가는 폭 — 252px(283mm 종이에서 여백·칸 간격을 뺀 본문 폭) ÷
      8.2pt(10.9333px) = 23.05em. 화면 배율(zoom)과 상관없는 고정 비율이라, 일간 메모 칸의
      글자 크기를 이 값으로 나누면 세 곳(일간·주간 화면·PDF)의 줄바꿈 자리가 같아진다. (v1.3.5) */
  const PAPER_MEMO_EM = 23.05;
  const MEMO_FS_MIN = 12.2;                       // 일간 메모가 너무 작아지지 않게
  const MEMO_FS_MAX = 15;                         // 넓은 화면에서도 글자가 커지지 않게
  /** 일간 ‘하루 일과 메모’ 칸의 한 줄 글자 수를 주간·PDF 날짜 칸과 똑같이 맞춘다 (v1.3.5)
      폰 폭(360px)에서 좌우 여백을 뺀 본문 286px ÷ 23.05 = 12.4px — 지금까지의 13.5px 보다
      한 줄에 들어가는 글자 수가 주간 칸과 같아진다. 화면이 넓으면 그만큼 글자도 커진다. */
  function fitMemoInput() {
    const t = $('#memoInput');
    if (!t) return;
    const cs = getComputedStyle(t);
    const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const room = t.clientWidth - pad;              // 글자가 앉는 본문 폭 (clientWidth 는 안쪽 여백 포함, 테두리 제외)
    if (!(room > 60)) return;
    const fs = clampNum(room / PAPER_MEMO_EM, MEMO_FS_MIN, MEMO_FS_MAX);
    const cur = parseFloat(t.style.getPropertyValue('--memo-fs'));
    if (Math.abs(cur - fs) < 0.05) return;
    t.style.setProperty('--memo-fs', fs.toFixed(2) + 'px');
  }
  function isWideLayout() {
    return window.innerWidth >= 680 || window.innerWidth > window.innerHeight;
  }
  function applyWeekZoom() {
    if (state.view === 'week' && state.weekMode === 'diary' && state.diaryPage === 'memo') return applyDiaryMemoSize();
    const z = clampNum(state.weekZoom || 1, 1, 3);
    state.weekZoom = z;
    const page = $('#wdPage');
    const scroll = $('#wdScroll');
    const wide = isWideLayout();
    const room = Math.max(240, (scroll ? scroll.clientWidth : 392) - 12);
    if (page) {
      // 종이 폭(px)은 화면이 정하고, 안쪽 수치(mm·pt)는 PDF 와 같은 그대로 —
      // zoom 이 종이 전체를 같은 배율로 키우므로 비율·줄바꿈이 PDF 와 같다
      const base = wide ? room : Math.max(WD_PAPER_W, room);
      page.style.zoom = String((base / WD_PAPER_PX_W) * z);
      document.body.classList.toggle('wd-paper', !wide);
    }
    const label = $('#wzLabel');
    // 세로 화면은 화면에 맞추는 것이 아니라 종이 폭 그대로 100% 이므로 ‘맞첨’이라 하지 않는다
    if (label) label.textContent = z <= 1.001 ? (wide ? '맞춤' : '100%') : Math.round(z * 100) + '%';
    const out = $('#wzOut');
    if (out) out.disabled = z <= 1.001;
    paintWeekHint();
  }
  /** 지금 화면 폭이 넓은가 — 힌트 문구를 고른다 */
  function paintWeekHint() {
    const hint = $('#wdHint');
    if (!hint) return;
    if (state.diaryPage === 'memo') {
      hint.textContent = state.photoMode
        ? '사진을 눌러 선택한 뒤 끌어 옮기고, 모서리를 끌거나 아래 버튼으로 크기를 바꿉니다 · 이 자리 그대로 PDF 결산 장에 찍힙니다'
        : '‹ › 로 달을 넘기고 월 색인을 눌러 그 달로 갑니다 · 사진을 누르면 크게 보기 · 🖼️ 사진 배치로 사진을 옮기거나 ✎ 이 달 메모 고치기로 글상자를 고칩니다';
      return;
    }
    if (state.photoMode) {
      hint.textContent = '사진을 눌러 선택한 뒤 끌어 옮기고, 모서리를 끌거나 아래 버튼으로 크기를 바꿉니다 · 이 자리 그대로 PDF에 찍힙니다';
      return;
    }
    hint.textContent = isWideLayout()
      ? '날짜 칸을 누르면 그날 일간 기록으로 이동합니다 · 사진을 누르면 크게 보기 · 두 손가락으로 확대'
      : '넓은 종이 다이어리입니다 — 옆으로 밀어 보세요 · 날짜 칸을 누르면 그날 일간 · 사진을 누르면 크게 보기 · 두 손가락으로 확대';
  }

  /* ---------------- 날짜 칸 사진 자유 배치 (v1.1.8 · 좌표계 개편 v1.3.2) ----------------
     사진마다 날짜 칸 본문(계좌 줄 위) 대비 자리 layout { x, y, w, h, u } 를 남긴다.
     자리를 아직 정하지 않은 사진은 칸 아래쪽에 나란히(기본 배치) 놓고,
     사진 배치 모드에서 끌거나 크기를 바꾸면 그 자리부터 layout 이 생긴다.

     v1.3.2 — x·y·w·h 를 모두 ‘칸 폭’ 기준 백분율로 바꿨다(u:'w').
     칸의 가로:세로가 달라져도(세로↔가로 회전·확대·PDF 가로 A4 칸) 사진 상자의 모양과
     자리가 같은 비율로 따라가므로, 예전처럼 세로 화면에서 잡은 자리가 가로 화면에서
     늘어나거나 글자 위로 튀지 않는다. 상자 높이는 늘 사진의 원본 비율(w/h)에서 구한다. */
  const PH_MAX_PHOTOS = 6;          // 칸에 찍는 사진 수 (넘으면 +N)
  const PH_MIN_W = 8;               // 칸 폭 대비 가장 작은 사진 폭 (%)
  const PH_PRESETS = { small: 18, normal: 30, large: 46 };

  function photoAr(p) {
    const w = Number(p && p.w) || 0, h = Number(p && p.h) || 0;
    return (w > 0 && h > 0) ? w / h : 0.75;
  }
  /** 저장된 layout 이 쓸 만한지 — 값을 확인해 돌려준다.
      u:'w' 면 x·y·w·h 가 모두 ‘칸 폭’ 기준(v1.3.2), u:'h' 면 예전처럼 x·w 는 폭,
      y·h 는 칸 높이 기준이다. 예전 값은 화면에 처음 앉힐 때 paintFreePhoto 가 폭 기준으로 옮긴다. */
  function photoLayoutOf(p) {
    const L = p && p.layout;
    if (!L || typeof L !== 'object') return null;
    const x = Number(L.x), y = Number(L.y), w = Number(L.w), h = Number(L.h);
    if (![x, y, w].every(v => Number.isFinite(v))) return null;
    if (!(w > 0.5)) return null;
    const w2 = clampNum(w, PH_MIN_W, 100);
    if (L.u === 'w') {
      return { x: clampNum(x, 0, 100), y: clampNum(y, 0, 300), w: w2,
               h: (Number.isFinite(h) && h > 0) ? h : w2, u: 'w' };
    }
    if (!Number.isFinite(h) || !(h > 0.5)) return null;
    return { x: clampNum(x, 0, Math.max(0, 100 - w2)), y: clampNum(y, 0, 100), w: w2,
             h: clampNum(h, 1, 100), u: 'h' };
  }
  /** 날짜 칸 사진 레이어 HTML — prefix 'wd'(앱 화면) / 'yw'(PDF) */
  async function photoLayerHtml(day, prefix, urlFn) {
    const all = day.photos || [];
    const list = all.slice(0, PH_MAX_PHOTOS);
    if (!list.length) return '';
    const strip = [], free = [];
    for (const p of list) {
      let u = '';
      try { u = await urlFn(p.id); } catch (e) { u = ''; }
      if (!u) continue;
      const ar = photoAr(p).toFixed(3);
      const L = photoLayoutOf(p);
      const common = `data-date="${day.date}" data-pid="${p.id}" data-ar="${ar}"`;
      const img = `<img src="${u}" alt="" draggable="false">`;
      const handle = `<i class="${prefix}-ph-handle" aria-hidden="true"></i>`;
      if (L) {
        // 자리는 data 속성에 담아 두고, 칸에 붙은 뒤 paintFreePhoto 가 실제 크기로 앉힌다
        const pos = `data-lx="${L.x}" data-ly="${L.y}" data-lw="${L.w}" data-lu="${L.u}"` +
          (L.u === 'h' ? ` data-lh="${L.h}"` : '');
        free.push(`<span class="${prefix}-ph ph-free" ${common} ${pos}>${img}${handle}</span>`);
      } else {
        strip.push(`<span class="${prefix}-ph" ${common}>${img}${handle}</span>`);
      }
    }
    if (!strip.length && !free.length) return '';
    const more = all.length > PH_MAX_PHOTOS
      ? `<span class="${prefix}-phmore">+${all.length - PH_MAX_PHOTOS}</span>` : '';
    return `<div class="${prefix}-phlayer">` +
      (strip.length ? `<div class="${prefix}-phstrip">${strip.join('')}</div>` : '') +
      free.join('') + more + '</div>';
  }
  /** 자유 배치 사진 한 장을 지금 칸 크기에 맞춰 앉힌다 (v1.3.2).
      저장값은 모두 ‘칸 폭’ 기준이라 칸의 가로:세로가 달라져도 같은 모양·같은 자리다.
      높이는 저장값이 아니라 사진의 원본 비율(ar)에서 구하므로 절대 찌그러지지 않는다.
      예전(u:'h') 값은 지금 보이는 자리를 그대로 폭 기준으로 옮겨 한 번만 담는다. */
  function paintFreePhoto(el) {
    const layer = el && el.closest ? el.closest('.wd-phlayer, .yw-phlayer') : null;
    if (!layer) return;
    const box = layer.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const ar = Number(el.dataset.ar) || 0.75;
    if (!(ar > 0)) return;
    const k = box.width / box.height;              // 칸 폭 ÷ 칸 높이
    let x = Number(el.dataset.lx), y = Number(el.dataset.ly), w = Number(el.dataset.lw);
    if (![x, y, w].every(v => Number.isFinite(v)) || !(w > 0)) return;
    if (el.dataset.lu !== 'w') {
      // 예전 저장값 — y 는 칸 높이 기준이었다. 저장할 때의 칸 비율은
      // (그때 상자가 사진 비율로 맞았으므로) ar × h ÷ w 로 되살릴 수 있다.
      // 이렇게 옮기면 어느 화면에서 열든 ‘처음 잡은 그 자리’로 돌아간다.
      const hOld = Number(el.dataset.lh) || 0;
      const kRef = (hOld > 0 && w > 0) ? (ar * hOld / w) : k;
      y = y / (kRef > 0 ? kRef : k);
      el.dataset.lx = x.toFixed(3);
      el.dataset.ly = y.toFixed(3);
      el.dataset.lw = w.toFixed(3);
      el.dataset.lu = 'w';
      delete el.dataset.lh;
      if (el.dataset.date && el.dataset.pid) {
        savePhotoLayout(el.dataset.date, el.dataset.pid, { x, y, w, h: w / ar }).catch(() => { /* 다음에 다시 */ });
      }
    }
    let wPct = w;                                  // 가로 (%) — 칸 폭 기준
    let hPct = w / ar * k;                         // 세로 (%) — 사진 비율을 지키는 값
    let topPct = y * k;                            // 위 (%) — 폭 기준 자리를 높이 기준으로
    // 칸보다 커지면 통째로 줄여 넣는다 (비율·자리 관계 그대로)
    if (hPct > 100) { const s = 100 / hPct; wPct *= s; hPct = 100; topPct *= s; }
    if (wPct > 100) { const s = 100 / wPct; wPct = 100; hPct *= s; topPct *= s; }
    const leftPct = Math.min(Math.max(0, x), Math.max(0, 100 - wPct));
    topPct = Math.min(Math.max(0, topPct), Math.max(0, 100 - hPct));
    el.style.left = leftPct.toFixed(2) + '%';
    el.style.top = topPct.toFixed(2) + '%';
    el.style.width = wPct.toFixed(2) + '%';
    el.style.height = hPct.toFixed(2) + '%';
  }
  /** 한 칸(레이어)의 사진을 지금 크기에 다시 앉힌다 — 자유 배치 + 기본 배치(아래 나란히) */
  function repaintPhotoLayer(layer) {
    if (!layer || !layer.querySelectorAll || !layer.isConnected) return;
    layer.querySelectorAll('.ph-free').forEach(el => paintFreePhoto(el));
    const box = layer.getBoundingClientRect();
    if (!box.width || !box.height) return;
    // 자르기로 사진 자유 배치 상자의 높이를 다시 계산할 때 쓰는 기준 비율 (앱 종이 칸만)
    if (layer.classList.contains('wd-phlayer')) state.wdLayerRatio = box.width / box.height;
    // 기본 배치 — 칸 아래에 나란히. 사진 비율 그대로, 칸 높이의 46% 를 넘지 않게
    layer.querySelectorAll('.wd-phstrip, .yw-phstrip').forEach(strip => {
      const items = Array.from(strip.children);
      if (!items.length) return;
      const gap = 0.02 * box.width;
      const availW = box.width * 0.96 - gap * (items.length - 1);
      const maxH = box.height * 0.46;
      let w = availW / items.length;
      const arMin = Math.min.apply(null, items.map(el => Number(el.dataset.ar) || 0.75));
      if (arMin > 0 && w / arMin > maxH) w = maxH * arMin;
      items.forEach(el => {
        const ar = Number(el.dataset.ar) || 0.75;
        el.style.width = (w / box.width * 100).toFixed(2) + '%';
        el.style.height = (Math.min(maxH, w / ar) / box.height * 100).toFixed(2) + '%';
      });
    });
  }
  /** 사진을 칸 안에 다시 앉힌다 — 그리기 직후·회전·확대·글꼴 로딩 뒤에 부른다 */
  function syncPhotoHeights(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('.wd-phlayer, .yw-phlayer').forEach(repaintPhotoLayer);
  }
  /* 칸(레이어) 크기가 바뀌면 그때마다 사진을 다시 앉힌다 — 회전·확대·창 크기·PDF 판이
     바뀌어도 사진 비율과 자리가 흔들리지 않게 하는 안전장치 (v1.3.2) */
  const phLayerResize = (typeof ResizeObserver === 'function')
    ? new ResizeObserver(entries => { for (const e of entries) repaintPhotoLayer(e.target); })
    : null;
  function watchPhotoLayers(root) {
    if (!phLayerResize || !root || !root.querySelectorAll) return;
    root.querySelectorAll('.wd-phlayer, .yw-phlayer').forEach(layer => {
      try { phLayerResize.observe(layer); } catch (e) { /* 무시 */ }
    });
  }
  function unwatchPhotoLayers() {
    if (phLayerResize) { try { phLayerResize.disconnect(); } catch (e) { /* 무시 */ } }
  }

  function photoShortDate(date) {
    const p = String(date || '').split('-');
    return p.length === 3 ? `${Number(p[1])}.${p[2]}` : String(date || '');
  }
  function photoLayerOf(el) {
    const layer = el && el.closest ? el.closest('.wd-phlayer') : null;
    if (!layer) return null;
    const box = layer.getBoundingClientRect();
    if (!box.width || !box.height) return null;
    return { layer, box };
  }
  /** 칸(레이어)에 곱해진 CSS zoom 배율 — #wdPage 의 확대 배율을 위로 거슬러 곱한다 */
  function wdZoomOf(el) {
    let z = 1;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const v = parseFloat((n.style && n.style.zoom) || '');
      if (v > 0 && Math.abs(v - 1) > 0.001) z *= v;
    }
    return z;
  }
  /** 칸(레이어)의 ‘화면 기준’ 크기.
      CSS zoom 이 걸린 요소는 브라우저에 따라 getBoundingClientRect 가 확대된(화면) 크기로
      오기도 하고 확대 전(layout) 크기로 오기도 한다. 포인터 좌표는 화면 기준이므로,
      레이아웃 크기로 오는 경우에는 zoom 배율을 곱해 화면 크기로 맞춘다. (v1.1.9)
      → 확대 135%·170%·210%·260% 어디에서나 손가락 이동량과 사진 이동량이 1:1 로 맞는다. */
  function wdVisualBox(el) {
    const r = el.getBoundingClientRect();
    const lw = el.offsetWidth || r.width, lh = el.offsetHeight || r.height;
    const z = wdZoomOf(el);
    const layoutSized = z > 1.001 && Math.abs(r.width - lw * 1) <= Math.max(1, lw * 0.02)
      && Math.abs(r.height - lh * 1) <= Math.max(1, lh * 0.02);
    if (layoutSized) return { w: r.width * z, h: r.height * z };
    return { w: r.width, h: r.height };
  }
  /** 화면에 놓인 사진의 지금 자리 — 모두 칸 ‘폭’ 기준 백분율 (v1.3.2) */
  function photoLayoutOnScreen(el) {
    const lb = photoLayerOf(el);
    if (!lb) return null;
    const b = el.getBoundingClientRect();
    return {
      x: (b.left - lb.box.left) / lb.box.width * 100,
      y: (b.top - lb.box.top) / lb.box.width * 100,
      w: b.width / lb.box.width * 100,
      h: b.height / lb.box.width * 100
    };
  }
  /** 사진 상자를 폭 기준 자리(L)로 바로 앉힌다 — 자리·크기는 data 속성에 남긴다 */
  function applyPhotoLayout(el, L) {
    if (!el || !L) return;
    const lb = photoLayerOf(el);
    el.classList.add('ph-free');
    if (lb && el.parentElement !== lb.layer) lb.layer.appendChild(el);
    el.dataset.lu = 'w';
    el.dataset.lx = Number(L.x).toFixed(2);
    el.dataset.ly = Number(L.y).toFixed(2);
    el.dataset.lw = Number(L.w).toFixed(2);
    delete el.dataset.lh;
    paintFreePhoto(el);
  }
  /** 사진 배치를 그 날 기록에 저장한다 (layout = null 이면 기본 배치로 되돌림)
      저장은 늘 ‘칸 폭’ 기준 + 사진 비율로 맞춘 높이 — 화면을 돌려도 같은 자리다 (v1.3.2) */
  async function savePhotoLayout(date, pid, layout) {
    if (!date || !pid) return;
    const day = await getDay(date);
    const p = (day.photos || []).find(x => x.id === pid);
    if (!p) return;
    if (layout) {
      const ar = photoAr(p);
      const w = Number(layout.w) || 0;
      const h = Number(layout.h) > 0 ? Number(layout.h) : w / ar;
      p.layout = {
        x: Number(Number(layout.x).toFixed(2)), y: Number(Number(layout.y).toFixed(2)),
        w: Number(w.toFixed(2)), h: Number(h.toFixed(2)), u: 'w'
      };
    } else {
      delete p.layout;
    }
    await putDay(day);
    if (state.weekDays) state.weekDays[date] = day;
  }

  /* ---------------- 다이어리 보기의 ○월 메모 장 — 사진 배치 (v1.2.1) ----------------
     주간 ‘다이어리 보기’에서 ○월 메모 장을 보며 상단 🖼️ 사진 배치를 켜면, 그 장의
     사진을 눌러 선택하고 끌어 옮기거나 오른쪽 아래 모서리로 크기를 바꿀 수 있다.
     미선택 사진은 먼저 선택만 되고 움직이지 않는다. 저장은 월별 메모 기록(memos 저장소)
     그대로라서 1년·한 달 PDF 결산 장에도 꼭 같은 자리로 찍힌다. */
  function diaryMemoRec() {
    const dm = state.diaryMemo;
    return dm && dm.rec ? dm.rec : null;
  }
  function diaryMemoItem(itemId) {
    const rec = diaryMemoRec();
    if (!rec || !itemId) return null;
    return (rec.items || []).find(i => i.id === itemId) || null;
  }
  let diaryMemoSaveTimer = 0;
  function scheduleDiaryMemoSave(delay) {
    const rec = diaryMemoRec();
    if (!rec) return;
    clearTimeout(diaryMemoSaveTimer);
    diaryMemoSaveTimer = setTimeout(() => {
      diaryMemoSaveTimer = 0;
      putMemo(rec).catch(() => { /* 다음 입력에서 다시 저장된다 */ });
    }, delay == null ? 300 : delay);
  }
  function selectDiaryMemoPhoto(itemId, pid) {
    const rec = diaryMemoRec();
    state.photoSel = (rec && itemId)
      ? { kind: 'diaryMemo', month: rec.month, itemId: String(itemId), pid: String(pid || '') }
      : null;
    markPhotoSelection();
    paintPhotoBar();
  }
  /** 메모 장 사진 상자의 자리·크기를 2자리로 다듬고 화면에 바로 앉힌다 */
  function applyDiaryMemoGeom(el, item) {
    item.x = Number(clampNum(item.x, 0, 100).toFixed(2));
    item.y = Number(clampNum(item.y, 0, 100).toFixed(2));
    item.w = Number(clampNum(item.w, MEMO_MIN_W, 100).toFixed(2));
    item.h = Number(clampNum(item.h, MEMO_MIN_H, 100).toFixed(2));
    applyMemoGeom(el, item);
  }
  /** 메모 장 사진 포인터 — 미선택이면 선택만, 선택된 사진이면 이동·크기 조절 */
  function diaryMemoPointerDown(ev, el) {
    if (ev.button !== undefined && ev.button !== 0) return;
    const rec = diaryMemoRec();
    const item = diaryMemoItem(el.dataset.id);
    if (!rec || !item || !$('#wmsStage')) return;
    const onHandle = !!(ev.target.closest && ev.target.closest('.wms-handle'));
    const sel = state.photoSel;
    const wasSel = !!(sel && sel.kind === 'diaryMemo' && sel.itemId === item.id);
    ev.preventDefault();
    ev.stopPropagation();
    if (!wasSel) { selectDiaryMemoPhoto(item.id, item.photoId); return; }   // 먼저 선택만 — 끌어도 움직이지 않는다
    diaryMemoDragStart(ev, el, item, onHandle ? 'resize' : 'move');
  }
  function diaryMemoDragStart(ev, el, item, mode) {
    const stage = $('#wmsStage');
    if (!stage) return;
    const vis = wdVisualBox(stage);            // 확대 배율이 걸려 있어도 손가락 이동량 그대로
    if (!vis.w || !vis.h) return;
    const ar = Number(item.ar) || 0.75;
    const sx = ev.clientX, sy = ev.clientY;
    const st = { x: item.x, y: item.y, w: item.w, h: item.h };
    let moved = false, raf = 0;
    const paint = () => { raf = 0; applyMemoGeom(el, item); };
    const onMove = e => {
      const dxPx = e.clientX - sx, dyPx = e.clientY - sy;
      if (!moved && Math.hypot(dxPx, dyPx) < 3) return;
      moved = true;
      const dx = dxPx / vis.w * 100, dy = dyPx / vis.h * 100;
      if (mode === 'resize') {
        const w = clampNum(st.w + dx, MEMO_MIN_W, Math.max(MEMO_MIN_W, 100 - st.x));
        item.w = w;
        item.h = clampNum(w * MEMO_RATIO / ar, MEMO_MIN_H, Math.max(MEMO_MIN_H, 100 - st.y));
      } else {
        item.x = clampNum(st.x + dx, 0, Math.max(0, 100 - item.w));
        item.y = clampNum(st.y + dy, 0, Math.max(0, 100 - item.h));
      }
      clampMemoItem(item);
      if (!raf) raf = requestAnimationFrame(paint);
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (!moved) return;
      applyDiaryMemoGeom(el, item);
      scheduleDiaryMemoSave(0);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }
  /** 아래 바의 작게/보통/크게/−/＋ 를 메모 장 사진에 적용 (캔버스 폭 대비 %) */
  function scaleDiaryMemoPhoto(cur, kind) {
    const item = cur.item;
    const ar = Number(item.ar) || 0.75;
    let w;
    if (kind === 'plus') w = item.w * 1.18;
    else if (kind === 'minus') w = item.w * 0.85;
    else if (kind === 'large') w = Math.max(PH_PRESETS.large, item.w * 1.2);
    else if (kind === 'small') w = Math.min(PH_PRESETS.small, item.w * 0.8);
    else w = PH_PRESETS[kind] || item.w;
    w = clampNum(w, MEMO_MIN_W, 100);
    let h = w * MEMO_RATIO / ar;
    if (h > 100) { h = 100; w = clampNum(h * ar / MEMO_RATIO, MEMO_MIN_W, 100); }
    const cx = item.x + item.w / 2, cy = item.y + item.h / 2;
    item.w = w; item.h = h;
    item.x = clampNum(cx - w / 2, 0, Math.max(0, 100 - w));
    item.y = clampNum(cy - h / 2, 0, Math.max(0, 100 - h));
    clampMemoItem(item);
    applyDiaryMemoGeom(cur.el, item);
    scheduleDiaryMemoSave(0);
  }
  /** ‘초기화’ — 사진을 올릴 때의 기본 크기로 되돌려 장 가운데에 놓는다 */
  function resetDiaryMemoPhoto(cur) {
    const item = cur.item;
    const ar = Number(item.ar) || 0.75;
    let h = 46, w = h * ar / MEMO_RATIO;
    if (w > 68) { w = 68; h = w * MEMO_RATIO / ar; }
    item.w = clampNum(w, MEMO_MIN_W, 100);
    item.h = clampNum(h, MEMO_MIN_H, 100);
    item.x = clampNum((100 - item.w) / 2, 0, Math.max(0, 100 - item.w));
    item.y = clampNum((100 - item.h) / 2, 0, Math.max(0, 100 - item.h));
    clampMemoItem(item);
    applyDiaryMemoGeom(cur.el, item);
    scheduleDiaryMemoSave(0);
  }
  /** ‘앞으로’ — 메모 장 사진을 맨 위로 (월별 메모 기록의 z) */
  function bringSelectedPhotoFront() {
    const cur = selectedPhoto();
    if (!cur) { toast('먼저 사진을 눌러 선택하세요', 2400); return; }
    if (cur.kind !== 'diaryMemo') { toast('‘앞으로’는 ○월 메모 장 사진에만 씁니다', 2600); return; }
    const rec = diaryMemoRec();
    if (!rec) return;
    cur.item.z = memoNextZ(rec);
    cur.el.style.zIndex = String(cur.item.z);
    scheduleDiaryMemoSave(0);
    toast('맨 앞으로 가져왔습니다', 1600);
  }

  function selectedPhoto() {
    const sel = state.photoSel;
    if (!sel) return null;
    if (sel.kind === 'diaryMemo') {
      const rec = diaryMemoRec();
      const item = diaryMemoItem(sel.itemId);
      const el = $(`#wdPage .wms-item[data-id="${sel.itemId}"]`);
      if (!rec || !item || !el) return null;
      return { kind: 'diaryMemo', el, item, month: rec.month, pid: item.photoId, date: '', day: null, photo: null };
    }
    const el = $(`#wdPage .wd-ph[data-date="${sel.date}"][data-pid="${sel.pid}"]`);
    if (!el) return null;
    const day = state.weekDays ? state.weekDays[sel.date] : null;
    const photo = day ? (day.photos || []).find(x => x.id === sel.pid) : null;
    return { kind: 'day', el, day, photo, date: sel.date, pid: sel.pid };
  }
  function markPhotoSelection() {
    const sel = state.photoSel;
    const memo = !!(sel && sel.kind === 'diaryMemo');
    $$('#wdPage .wd-ph').forEach(el => el.classList.toggle('sel',
      !!sel && !memo && el.dataset.date === sel.date && el.dataset.pid === sel.pid));
    $$('#wdPage .wms-item').forEach(el => el.classList.toggle('sel', memo && el.dataset.id === sel.itemId));
  }
  function selectPhoto(date, pid) {
    state.photoSel = (date && pid) ? { kind: 'day', date: String(date), pid: String(pid) } : null;
    markPhotoSelection();
    paintPhotoBar();
  }
  function paintPhotoBar() {
    const cur = selectedPhoto();
    const bar = $('#wdPhotoBar');
    if (bar) bar.classList.toggle('hidden', !state.photoMode);
    ['#wpbSmall', '#wpbNormal', '#wpbLarge', '#wpbMinus', '#wpbPlus', '#wpbCrop', '#wpbReset'].forEach(id => {
      const b = $(id);
      if (b) b.disabled = !cur;
    });
    // ‘앞으로’는 ○월 메모 장 사진에만 쓴다 (날짜 칸 사진은 칸 순서대로 찍힌다)
    const front = $('#wpbFront');
    if (front) {
      const memo = !!(cur && cur.kind === 'diaryMemo');
      front.hidden = !memo;
      front.disabled = !memo;
    }
    const label = $('#wpbLabel');
    if (label) {
      if (cur && cur.kind === 'diaryMemo') {
        const rec = diaryMemoRec();
        const n = rec ? (rec.items || []).filter(i => i.type === 'photo').length : 0;
        label.textContent = `${memoYearMonth(cur.month).month}월 메모 사진` + (n > 1 ? ` (${n}장 중)` : '');
      } else {
        const n = state.photoSel && state.photoSel.kind === 'day' && state.weekDays && state.weekDays[state.photoSel.date]
          ? (state.weekDays[state.photoSel.date].photos || []).length : 0;
        label.textContent = cur ? `${photoShortDate(cur.date)} 사진` : '사진을 눌러 선택';
        if (cur && n > 1) label.textContent += ` (${n}장 중)`;
      }
    }
  }
  /** 사진 배치 모드 켜고 끄기 */
  function setPhotoMode(on) {
    const next = !!on;
    state.photoMode = next;
    if (!next) state.photoSel = null;
    paintPhotoMode();            // 클래스·단추·플로팅 바를 한 곳에서 맞춘다
    if (next) toast('사진을 눌러 선택한 뒤 끌어 옮기고, 모서리를 끌거나 아래 버튼으로 크기를 바꾸세요', 3800);
  }
  /** 다시 그린 뒤 모드 표시만 되살린다 */
  function paintPhotoMode() {
    const host = $('#weekDiary');
    if (host) host.classList.toggle('photo-mode', !!state.photoMode);
    const btn = $('#wzPhoto');
    if (btn) {
      btn.setAttribute('aria-pressed', state.photoMode ? 'true' : 'false');
      btn.classList.toggle('solid', !!state.photoMode);
      btn.textContent = state.photoMode ? '🖼️ 배치 중' : '🖼️ 사진 배치';
    }
    markPhotoSelection();
    paintPhotoBar();
    paintWeekHint();
  }

  /** 사진을 끌어 옮기기 / 모서리를 끌어 크기 바꾸기 (Pointer Events — 터치·마우스 공통)
      v1.2.1: 선택되지 않은 사진은 먼저 선택만 되고 움직이지 않는다. 손가락을 살짝 끌어도
      미선택 상태에서는 자리가 그대로이고, 선택된 사진을 다시 끌면 그때 이동·크기 조절된다. */
  function photoDragStart(ev, el, mode) {
    if (ev.button !== undefined && ev.button !== 0) return;
    const sel = state.photoSel;
    const wasSel = !!(sel && sel.kind !== 'diaryMemo' && sel.date === el.dataset.date && sel.pid === el.dataset.pid);
    if (!wasSel) {                       // 미선택 → 선택만 (끌어도 움직이지 않는다)
      if (ev.cancelable) ev.preventDefault();
      ev.stopPropagation();
      selectPhoto(el.dataset.date, el.dataset.pid);
      return;
    }
    const lb = photoLayerOf(el);
    if (!lb) return;
    const st = photoLayoutOnScreen(el);
    if (!st) return;
    const ar = Number(el.dataset.ar) || 0.75;
    // 자유 배치가 되면 상자 높이는 사진 비율로 잡는다 → 다시 그려도 같은 자리에 머문다
    st.h = st.w / ar;
    const layerH = lb.box.height / lb.box.width * 100;      // 칸 높이를 ‘폭’ 기준으로
    if (st.y + st.h > layerH) st.y = Math.max(0, layerH - st.h);
    ev.preventDefault();
    ev.stopPropagation();
    selectPhoto(el.dataset.date, el.dataset.pid);
    if (!el.classList.contains('ph-free')) applyPhotoLayout(el, st);   // 스트립에서 한 장만 떼어 낸다
    const sx = ev.clientX, sy = ev.clientY;
    // 끌기 시작한 순간의 자리를 고정해 둔다 — 이동량은 늘 ‘시작점 기준’으로 더한다 (v1.1.9)
    const x0 = st.x, y0 = st.y, w0 = st.w;
    let moved = false, raf = 0;
    const paint = () => {
      raf = 0;
      el.dataset.lu = 'w';
      el.dataset.lx = st.x.toFixed(2);
      el.dataset.ly = st.y.toFixed(2);
      el.dataset.lw = st.w.toFixed(2);
      paintFreePhoto(el);
    };
    const onMove = e => {
      const dxPx = e.clientX - sx, dyPx = e.clientY - sy;
      if (!moved && Math.hypot(dxPx, dyPx) < 3) return;
      moved = true;
      // 확대 배율이 걸려 있어도 손가락이 움직인 화면 거리 그대로 사진이 따라오게 한다
      const vis = wdVisualBox(lb.layer);
      if (!vis.w || !vis.h) return;
      // 세로 이동도 ‘칸 폭’ 기준으로 센다 — 세로 화면에서 잡은 자리가 가로에서도 같게 보이도록
      const dx = dxPx / vis.w * 100, dy = dyPx / vis.w * 100;
      if (mode === 'resize') {
        const w = clampNum(w0 + dx, PH_MIN_W, Math.max(PH_MIN_W, 100 - x0));
        st.w = w;
        st.h = w / ar;
        st.y = clampNum(y0, 0, Math.max(0, layerH - st.h));
      } else {
        st.x = clampNum(x0 + dx, 0, Math.max(0, 100 - w0));
        st.y = clampNum(y0 + dy, 0, Math.max(0, layerH - st.h));
      }
      if (!raf) raf = requestAnimationFrame(paint);
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      paint();
      if (moved) savePhotoLayout(el.dataset.date, el.dataset.pid, st).catch(() => { /* 다음 입력에서 다시 저장 */ });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }

  /** 고른 사진의 크기를 버튼으로 바꾼다 — small/normal/large 또는 plus/minus */
  async function scaleSelectedPhoto(kind) {
    const cur = selectedPhoto();
    if (!cur) return;
    if (cur.kind === 'diaryMemo') { scaleDiaryMemoPhoto(cur, kind); return; }
    const lb = photoLayerOf(cur.el);
    const st = photoLayoutOnScreen(cur.el);
    if (!lb || !st) return;
    const ar = photoAr(cur.photo);
    let w;
    if (kind === 'plus') w = st.w * 1.18;
    else if (kind === 'minus') w = st.w * 0.85;
    else if (kind === 'large') w = Math.max(PH_PRESETS.large, st.w * 1.2);
    else if (kind === 'small') w = Math.min(PH_PRESETS.small, st.w * 0.8);
    else w = PH_PRESETS[kind] || st.w;
    w = clampNum(w, PH_MIN_W, 100);
    const layerH = lb.box.height / lb.box.width * 100;     // 칸 높이 (폭 기준 %)
    let h = w / ar;
    if (h > layerH) { h = layerH; w = clampNum(h * ar, PH_MIN_W, 100); }
    const cx = st.x + st.w / 2, cy = st.y + st.h / 2;
    const L = {
      x: clampNum(cx - w / 2, 0, Math.max(0, 100 - w)),
      y: clampNum(cy - h / 2, 0, Math.max(0, layerH - h)),
      w, h
    };
    applyPhotoLayout(cur.el, L);
    await savePhotoLayout(cur.date, cur.pid, L).catch(() => {});
    paintPhotoBar();
  }

  /** 사진 하나를 기본 자리(칸 아래 나란히)로 되돌린다 */
  async function resetSelectedPhoto() {
    const cur = selectedPhoto();
    if (!cur) return;
    if (cur.kind === 'diaryMemo') {
      resetDiaryMemoPhoto(cur);
      toast('사진을 기본 크기·장 가운데로 되돌렸습니다', 2200);
      return;
    }
    await savePhotoLayout(cur.date, cur.pid, null).catch(() => {});
    await renderWeekDiary();
    selectPhoto(cur.date, cur.pid);
    toast('사진을 기본 자리로 되돌렸습니다', 2200);
  }
  /** ○월 메모 장은 종이 한 장이 화면에 통째로 들어오게 폭을 맞춘다 */
  function applyDiaryMemoSize() {
    const z = clampNum(state.weekZoom || 1, 1, 3);
    const page = $('#wdPage');
    const scroll = $('#wdScroll');
    const room = Math.max(240, (scroll ? scroll.clientWidth : 392) - 12);
    if (page) {
      page.style.width = room + 'px';
      page.style.zoom = String(z);
    }
    document.body.classList.remove('wd-paper');
    const label = $('#wzLabel');
    if (label) label.textContent = z <= 1.001 ? '맞춤' : Math.round(z * 100) + '%';
    const out = $('#wzOut');
    if (out) out.disabled = z <= 1.001;
    paintWeekHint();
  }

  function stepWeekZoom(dir) {
    const zs = WEEK_ZOOMS;
    let idx = zs.findIndex(z => z >= (state.weekZoom || 1) - 0.01);
    if (idx < 0) idx = 0;
    const next = Math.max(0, Math.min(zs.length - 1, idx + dir));
    state.weekZoom = zs[next];
    applyWeekZoom();
  }

  /** 화면을 돌리거나 창 크기가 바뀌면 종이 폭·메모 글자 크기를 다시 맞춘다.
      (세로로 그린 폭이 그대로 남아 가로 화면에서도 세로 화면처럼 보이던 문제 — v1.1.6) */
  let relayoutTimer = 0;
  function relayout() {
    if (state.view === 'week' && state.weekMode === 'diary') applyWeekZoom();
    // 일간 메모 칸은 폭이 바뀌면 글자 크기도 다시 맞춘다 — 한 줄 글자 수를 주간 칸과 똑같이 (v1.3.5)
    if (state.view === 'day') {
      fitMemoInput();
      const m = $('#memoInput');
      if (m) { m.style.height = 'auto'; m.style.height = Math.max(150, m.scrollHeight + 4) + 'px'; }
    }
    // 회전·창 크기 변화 뒤 사진을 지금 칸 크기에 다시 앉힌다 (v1.3.2)
    if (state.view === 'week' && state.weekMode === 'diary') {
      const host = $('#wdPage');
      if (host) syncPhotoHeights(host);
    }
    if (state.view === 'memo' && state.memo.rec) {
      // 글상자 글자는 캔버스 높이에 맞춰 크기를 정하므로 회전 뒤에 다시 계산한다
      $$('#memoCanvas .mm-item').forEach(el => {
        const item = state.memo.rec.items.find(i => i.id === el.dataset.id);
        if (item) applyMemoGeom(el, item);
      });
    }
  }
  function scheduleRelayout() {
    // 회전 직후에는 WebView 폭이 아직 확정되지 않을 수 있어 두 번 맞춘다
    if (relayoutTimer) clearTimeout(relayoutTimer);
    relayoutTimer = setTimeout(() => { relayoutTimer = 0; relayout(); }, 60);
    setTimeout(relayout, 380);
  }
  window.addEventListener('resize', scheduleRelayout);
  window.addEventListener('orientationchange', scheduleRelayout);
  if (window.matchMedia) {
    try {
      const mq = window.matchMedia('(orientation: landscape)');
      if (mq.addEventListener) mq.addEventListener('change', scheduleRelayout);
      else if (mq.addListener) mq.addListener(scheduleRelayout);
    } catch (e) { /* 무시 */ }
  }
  /** 두 손가락으로 벌려 확대 (모바일) */
  function bindWeekPinch() {
    const el = $('#wdScroll');
    if (!el || el.dataset.pinch === '1') return;
    el.dataset.pinch = '1';
    let base = 1, dist0 = 0, active = false;
    const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    el.addEventListener('touchstart', e => {
      if (e.touches.length === 2) { active = true; dist0 = dist(e.touches); base = state.weekZoom || 1; }
    }, { passive: true });
    el.addEventListener('touchmove', e => {
      if (!active || e.touches.length !== 2 || !dist0) return;
      e.preventDefault();
      state.weekZoom = Math.max(1, Math.min(3, base * dist(e.touches) / dist0));
      applyWeekZoom();
    }, { passive: false });
    el.addEventListener('touchend', () => {
      if (!active) return;
      active = false; dist0 = 0;
      state.weekZoom = Math.round((state.weekZoom || 1) * 100) / 100;
      applyWeekZoom();
    });
  }
  /** 주간 보기 방식(다이어리/목록) 단추 상태 */
  function paintWeekMode() {
    $$('#weekModeSeg .seg-btn').forEach(b => {
      const on = b.dataset.weekmode === state.weekMode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  /* ---------------- 월별 메모 (자유 배치 캔버스) ----------------
     굿노트처럼 가로 A4 비율의 캔버스 위에 관리비 영수증 · 급여명세서 ·
     자산현황 캡처를 올려 놓고, 손으로 끌어 자리(x, y)와 크기(w, h)를 바꾼다.
     좌표는 캔버스 대비 백분율이라 1년 PDF의 가로 A4 장에 그대로 찍힌다. */
  let memoLoadSeq = 0;
  let memoSaveTimer = 0;

  function memoNextZ(rec) {
    return rec.items.reduce((mx, it) => Math.max(mx, Number(it.z) || 0), 0) + 1;
  }
  function memoNoteFont(item) {
    const stage = $('#memoStage');
    const h = stage ? stage.getBoundingClientRect().height : 280;
    return Math.max(9, Math.min(22, (item.h / 100) * h * 0.24)) + 'px';
  }
  function applyMemoGeom(el, item) {
    el.style.left = item.x + '%';
    el.style.top = item.y + '%';
    el.style.width = item.w + '%';
    el.style.height = item.h + '%';
    el.style.zIndex = String(item.z || 1);
    if (item.type === 'note') el.style.fontSize = memoNoteFont(item);
  }
  function clampMemoItem(item) {
    item.w = clampNum(item.w, MEMO_MIN_W, 100);
    item.h = clampNum(item.h, MEMO_MIN_H, 100);
    if (item.w > 100) item.w = 100;
    if (item.h > 100) item.h = 100;
    item.x = clampNum(item.x, 0, 100 - item.w);
    item.y = clampNum(item.y, 0, 100 - item.h);
  }

  /** 그 달 화면을 그린다 — 월 버튼 12개 + 캔버스 + 저장된 배치 */
  async function renderMemo() {
    const seq = ++memoLoadSeq;
    const key = state.memoMonth;
    const ym = memoYearMonth(key);
    const pills = $('#memoMonths');
    pills.innerHTML = '';
    for (let m = 1; m <= 12; m++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'memo-pill' + (m === ym.month ? ' on' : '');
      b.dataset.month = String(m);
      b.textContent = `${m}월 메모`;
      b.addEventListener('click', () => {
        if (state.memoMonth === `${ym.year}-${pad(m)}`) return;
        state.memoMonth = `${ym.year}-${pad(m)}`;
        state.memo.sel = null;
        renderMemo();
      });
      pills.appendChild(b);
    }
    $('#memoStageTitle').innerHTML = `<b>${ym.month}</b>월 메모`;
    $('#memoStageYear').textContent = String(ym.year);

    const rec = await getMemo(key);
    if (seq !== memoLoadSeq || state.view !== 'memo' || state.memoMonth !== key) return;   // 그 사이 달을 옮겼다
    if (!state.memo.rec || state.memo.rec.month !== key) state.memo.sel = null;
    state.memo.rec = rec;
    $('#memoLineInput').value = rec.note || '';
    await paintMemo();
    const on = pills.querySelector('.memo-pill.on');
    if (on && on.scrollIntoView) { try { on.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (e) { /* 무시 */ } }
    updateHeader();
  }

  async function paintMemo() {
    const rec = state.memo.rec;
    if (!rec) return;
    const canvas = $('#memoCanvas');
    canvas.innerHTML = '';
    if (!rec.items.length) {
      const e = document.createElement('div');
      e.className = 'memo-empty';
      e.id = 'memoEmpty';
      e.innerHTML = '관리비 영수증 · 급여명세서 · 자산현황 캡처를 올리고<br>손으로 끌어 원하는 곳에 놓아 보세요.';
      canvas.appendChild(e);
    }
    const sorted = rec.items.slice().sort((a, b) => (a.z || 1) - (b.z || 1));
    for (const item of sorted) canvas.appendChild(await buildMemoItem(item));
    if (state.memo.sel && !rec.items.some(i => i.id === state.memo.sel)) state.memo.sel = null;
    paintMemoPhotoMode();          // 사진 배치 중이면 선택 표시·툴바·버튼 글자를 되살린다 (v1.2.2)
    const photos = rec.items.filter(i => i.type === 'photo').length;
    const notes = rec.items.length - photos;
    $('#memoCount').textContent = rec.items.length ? `사진 ${photos}장 · 글상자 ${notes}개` : '아직 비어 있음';
    await paintMemoLegacy();
  }

  async function buildMemoItem(item) {
    const el = document.createElement('div');
    el.className = 'mm-item mm-' + item.type + (state.memo.sel === item.id ? ' sel' : '');
    el.dataset.id = item.id;
    el.dataset.type = item.type;
    applyMemoGeom(el, item);

    if (item.type === 'photo') {
      const u = await photoUrl(item.photoId, false);
      el.innerHTML = `<img src="${u || ''}" alt="첨부 사진" draggable="false"><span class="mm-handle" aria-label="크기 조절"></span>` +
        `<button type="button" class="mm-del" aria-label="사진 삭제" title="삭제">✕</button>`;
      const img = el.querySelector('img');
      img.addEventListener('dragstart', e => e.preventDefault());
      // 사진 실제 비율과 상자 비율이 다르면(예전에 잘라 둔 사진) 그 자리에서 상자를 맞춘다 — 테두리 안 여백 0
      const fitToReal = () => {
        const nw = img.naturalWidth || 0, nh = img.naturalHeight || 0;
        if (!nw || !nh) return;
        const ar = nw / nh;
        if (Math.abs(ar - (Number(item.ar) || 0)) <= ar * 0.005) return;
        item.ar = ar;
        fitMemoPhotoBox(item);
        clampMemoItem(item);
        applyMemoGeom(el, item);
        scheduleMemoSave();
      };
      img.addEventListener('load', fitToReal);
      if (img.complete && img.naturalWidth) fitToReal();
      const del = el.querySelector('.mm-del');
      del.addEventListener('pointerdown', e => e.stopPropagation());
      del.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); deleteMemoPhoto(item); });
    } else {
      // 글상자 — 위쪽 ‘⠿ 옮기기’ 띠 없이 메모 글만 보인다 (v1.2.0).
      // 글자 영역을 5px 넘게 그으면 상자가 옮겨지고, 톡 누르면 글자를 고친다.
      el.innerHTML = `<div class="mm-note-text" contenteditable="true" spellcheck="false"></div>` +
        `<span class="mm-handle" aria-label="크기 조절"></span>`;
      const textEl = el.querySelector('.mm-note-text');
      textEl.textContent = item.text || '';
      // 글자 영역을 살짝 그으면 글자 선택 대신 글상자를 끈다 (톡 = 글자 고치기)
      textEl.addEventListener('pointerdown', e => memoNoteTextDown(e, item, textEl));
      textEl.addEventListener('input', () => {
        item.text = textEl.textContent;
        scheduleMemoSave();
      });
      textEl.addEventListener('focus', () => selectMemoItem(item.id));
    }

    el.addEventListener('pointerdown', ev => {
      if (ev.button !== undefined && ev.button !== 0) return;
      const onHandle = !!(ev.target.closest && ev.target.closest('.mm-handle'));
      const wasSel = state.memo.sel === item.id;
      const already = wasSel && (Date.now() - (state.memo.selAt || 0)) < 700;
      // v1.2.2 — 사진 배치가 꺼져 있으면 캔버스는 종이다: 선택·이동·크기 조절을 받지 않고
      // 손가락은 그대로 스크롤·확대로 흘려보낸다 (preventDefault 도 하지 않는다)
      if (!state.memo.photoMode) return;
      if (!onHandle && ev.target.closest && ev.target.closest('.mm-note-text')) {
        return;                       // 글자 영역은 memoNoteTextDown 이 직접 다룬다
      }
      ev.preventDefault();
      // v1.2.1 — 선택되지 않은 사진·글상자는 먼저 선택만 한다.
      // (건드리기만 해도 바로 끌려가던 문제: 손가락을 살짝 끌어도 미선택이면 움직이지 않는다)
      if (!wasSel) { selectMemoItem(item.id); return; }
      selectMemoItem(item.id);
      memoDragStart(ev, item, onHandle ? 'resize' : 'move', already);
    });
    return el;
  }

  /** 글자 고치기로 들어가기 — 커서를 끝에 두고 바로 입력할 수 있게 */
  function focusNoteText(item, textEl) {
    if (!textEl) textEl = $('#memoCanvas .mm-item[data-id="' + item.id + '"] .mm-note-text');
    if (!textEl) return;
    selectMemoItem(item.id);
    try { textEl.focus({ preventScroll: true }); } catch (e) { textEl.focus(); }
    try {
      const r = document.createRange();
      r.selectNodeContents(textEl);
      r.collapse(false);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
    } catch (e) { /* 선택 실패해도 입력은 된다 */ }
  }

  /** 글자 영역 포인터 — 선택된 상자를 5px 넘게 그으면 옮기고, 톡이면 글자를 고친다 (v1.1.8)
      v1.2.1: 선택되지 않은 상자는 먼저 선택만 하고, 미선택 상태에서는 끌어도 움직이지 않는다. */
  function memoNoteTextDown(ev, item, textEl) {
    if (ev.button !== undefined && ev.button !== 0) return;
    if (!state.memo.photoMode) return;        // 종이 보기에서는 글자 고치기·이동 없음 (v1.2.2)
    const wasSel = state.memo.sel === item.id;
    if (!wasSel) {
      selectMemoItem(item.id);
      if (ev.cancelable) ev.preventDefault();     // 첫 톡은 선택만 (글자 편집·이동은 다시 톡·끌기)
      return;
    }
    const sx = ev.clientX, sy = ev.clientY;
    let dragging = false;
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    const onMove = e => {
      if (dragging) return;
      if (Math.hypot(e.clientX - sx, e.clientY - sy) < 5) return;
      dragging = true;
      cleanup();
      try { textEl.blur(); } catch (err) { /* 무시 */ }
      try { const sel = window.getSelection(); if (sel) sel.removeAllRanges(); } catch (err) { /* 무시 */ }
      selectMemoItem(item.id);
      memoDragStart({ clientX: sx, clientY: sy, button: 0,
        preventDefault() { /* 이미 시작된 포인터다 */ }, stopPropagation() { /* 위임 중지 */ } }, item, 'move', false);
    };
    const onUp = () => { cleanup(); if (!dragging && !wasSel) selectMemoItem(item.id); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  function selectedMemoItem() {
    const rec = state.memo.rec;
    if (!rec || !state.memo.sel) return null;
    return rec.items.find(i => i.id === state.memo.sel) || null;
  }
  function selectMemoItem(id) {
    // v1.2.2 — 사진 배치가 꺼져 있으면(종이처럼 보는 화면) 아무것도 선택되지 않는다
    if (!state.memo.photoMode) {
      state.memo.sel = null;
      markMemoSelection();
      updateMemoTools();
      return;
    }
    state.memo.sel = id || null;
    state.memo.selAt = Date.now();
    markMemoSelection();
    updateMemoTools();
  }
  function markMemoSelection() {
    $$('#memoCanvas .mm-item').forEach(el => el.classList.toggle('sel', el.dataset.id === state.memo.sel));
  }
  function updateMemoTools() {
    const sel = selectedMemoItem();
    const has = !!sel;
    ['#mmSizeDown', '#mmSizeUp', '#mmFront', '#mmDelete'].forEach(id => {
      const b = $(id);
      if (b) b.disabled = !has;
    });
    const cropBtn = $('#mmCrop');
    if (cropBtn) cropBtn.disabled = !(sel && sel.type === 'photo');
    const editBtn = $('#mmEdit');
    if (editBtn) editBtn.disabled = !(sel && sel.type === 'note');
    const label = $('#mmSelLabel');
    if (label) label.textContent = has ? (sel.type === 'photo' ? '사진 선택됨' : '글상자 선택됨') : '사진·글상자를 눌러 선택';
  }
  function refreshMemoItemEl(item) {
    const el = $('#memoCanvas .mm-item[data-id="' + item.id + '"]');
    if (el) applyMemoGeom(el, item);
  }

  /* v1.2.2 — 월별 메모의 ‘사진 배치’ 모드
     꺼짐(기본) = 종이처럼 보는 화면. 사진·글상자는 터치·드래그로 선택·이동·크기 조절이
       전혀 되지 않고, ✕ 삭제·선택 테두리·모서리 손잡이·아래 편집 툴바도 숨긴다.
     켜짐 = v1.2.1 규칙 그대로. 미선택 항목은 첫 터치에 선택만, 선택된 항목만 이동·크기 조절. */
  function setMemoPhotoMode(on) {
    const next = !!on;
    state.memo.photoMode = next;
    if (!next) { state.memo.sel = null; state.memo.selAt = 0; }
    paintMemoPhotoMode();
    if (next) toast('사진·글상자를 눌러 선택한 뒤 끌어 옮기고, 모서리를 끌면 크기가 바뀝니다 · 완료를 누르면 종이 보기로 돌아갑니다', 3800);
  }
  /** 다시 그린 뒤에도 모드 표시(클래스·버튼 글자·안내문)를 맞춘다 */
  function paintMemoPhotoMode() {
    const host = $('#memoView');
    if (host) host.classList.toggle('edit-mode', !!state.memo.photoMode);
    const btn = $('#memoPhotoMode');
    if (btn) {
      btn.setAttribute('aria-pressed', state.memo.photoMode ? 'true' : 'false');
      btn.classList.toggle('solid', !!state.memo.photoMode);
      btn.textContent = state.memo.photoMode ? '🖼️ 배치 중' : '🖼️ 사진 배치';
    }
    const hint = $('#memoHint');
    if (hint) {
      hint.textContent = state.memo.photoMode
        ? '사진·글상자를 눌러 선택한 뒤 끌어 옮기고, 모서리를 끌면 크기 조절 · ✕ 삭제 · 완료로 종이 보기'
        : '종이처럼 보는 화면입니다 · 🖼️ 사진 배치를 켜면 옮기고 크기를 바꿉니다';
    }
    markMemoSelection();
    updateMemoTools();
  }

  /** 손가락·마우스로 끌기 (Pointer Events — 터치와 마우스를 같이 받는다)
      선택된 항목만 옮긴다 — 미선택 항목이면 고르기만 하고 끝낸다 (v1.2.1) */
  function memoDragStart(ev, item, mode, wasSelected) {
    const rec = state.memo.rec;
    const canvas = $('#memoCanvas');
    if (!rec || !canvas) return;
    if (!state.memo.photoMode) return;        // 종이 보기에서는 끌기 자체를 받지 않는다 (v1.2.2)
    if (state.memo.sel !== item.id) { selectMemoItem(item.id); return; }
    const box = canvas.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const sx = ev.clientX, sy = ev.clientY;
    const st = { x: item.x, y: item.y, w: item.w, h: item.h };
    let moved = false;
    let raf = 0;
    const paint = () => { raf = 0; refreshMemoItemEl(item); };
    const onMove = e => {
      const dxPx = e.clientX - sx, dyPx = e.clientY - sy;
      if (!moved && Math.sqrt(dxPx * dxPx + dyPx * dyPx) < 4) return;
      moved = true;
      const dx = dxPx / box.width * 100;
      const dy = dyPx / box.height * 100;
      if (mode === 'move') {
        item.x = st.x + dx;
        item.y = st.y + dy;
      } else {
        const w = clampNum(st.w + dx, MEMO_MIN_W, 100 - item.x);
        item.w = w;
        if (item.type === 'photo') item.h = w * MEMO_RATIO / (item.ar || 0.75);
        else item.h = clampNum(st.h + dy, MEMO_MIN_H, 100 - item.y);
      }
      clampMemoItem(item);
      if (!raf) raf = requestAnimationFrame(paint);
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (moved) {
        refreshMemoItemEl(item);
        scheduleMemoSave(0);
      } else if (wasSelected) {
        openMemoLightbox(item);       // 이미 선택된 사진을 다시 누르면 크게 보기
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }

  function scheduleMemoSave(delay) {
    const rec = state.memo.rec;
    if (!rec) return;
    clearTimeout(memoSaveTimer);
    memoSaveTimer = setTimeout(() => {
      memoSaveTimer = 0;
      putMemo(rec).catch(() => { /* 저장 실패는 다음 입력에서 다시 시도된다 */ });
    }, delay == null ? 350 : delay);
  }

  function scaleSelectedMemoItem(factor) {
    const item = selectedMemoItem();
    if (!item) return;
    const cx = item.x + item.w / 2, cy = item.y + item.h / 2;
    let w = item.w * factor;
    let h;
    if (item.type === 'photo') {
      h = w * MEMO_RATIO / (item.ar || 0.75);
    } else {
      h = item.h * factor;
    }
    if (w > 100) { w = 100; if (item.type === 'photo') h = w * MEMO_RATIO / (item.ar || 0.75); }
    if (h > 100) { h = 100; if (item.type === 'photo') w = h * (item.ar || 0.75) / MEMO_RATIO; }
    item.w = Math.max(MEMO_MIN_W, w);
    item.h = Math.max(MEMO_MIN_H, h);
    item.x = cx - item.w / 2;
    item.y = cy - item.h / 2;
    clampMemoItem(item);
    refreshMemoItemEl(item);
    scheduleMemoSave(0);
  }

  function bringSelectedMemoFront() {
    const rec = state.memo.rec;
    const item = selectedMemoItem();
    if (!rec || !item) return;
    item.z = memoNextZ(rec);
    refreshMemoItemEl(item);
    scheduleMemoSave(0);
    toast('맨 앞으로 가져왔습니다', 1600);
  }

  async function deleteSelectedMemoItem() {
    const rec = state.memo.rec;
    const item = selectedMemoItem();
    if (!rec || !item) return;
    if (item.type === 'photo') { await deleteMemoPhoto(item); return; }   // 사진은 원본까지 지운다
    rec.items = rec.items.filter(i => i.id !== item.id);
    state.memo.sel = null;
    await putMemo(rec);
    await paintMemo();
    updateMemoTools();
    toast('글상자를 지웠습니다');
  }

  async function addMemoPhotos(files) {
    const rec = state.memo.rec;
    const list = Array.from(files || []).filter(f => /^image\//.test(f.type));
    if (!rec || !list.length) return;
    busy(true, `사진 ${list.length}장 저장 중…`);
    let added = 0;
    try {
      for (const f of list) {
        const meta = await importPhotoFile(f, rec.month, 'memo');
        const ar = (meta.w && meta.h) ? meta.w / meta.h : 0.75;
        let h = 46, w = h * ar / MEMO_RATIO;
        if (w > 68) { w = 68; h = w * MEMO_RATIO / ar; }
        if (h > 62) { h = 62; w = h * ar / MEMO_RATIO; }
        const n = rec.items.length;
        rec.items.push({
          id: newId(), type: 'photo', photoId: meta.id, ar: ar,
          x: clampNum(4 + (n % 4) * 16, 0, 100 - w),
          y: clampNum(6 + (n % 3) * 14, 0, 100 - h),
          w: w, h: h, z: memoNextZ(rec)
        });
        added++;
      }
      await putMemo(rec);
      revokeAll();
      // v1.2.2 — 방금 올린 사진을 바로 옮길 수 있도록 사진 배치를 저절로 켜 준다
      if (added) state.memo.photoMode = true;
      await paintMemo();
      updateMemoTools();
      toast(`사진 ${added}장을 올렸습니다 · 배치 중 — 사진을 눌러 선택한 뒤 끌어서 자리를 옮기세요`, 3200);
    } catch (err) {
      toast('사진 저장 실패: ' + err.message, 4000);
    } finally { busy(false); }
  }

  async function addMemoNote() {
    const rec = state.memo.rec;
    if (!rec) return;
    const item = {
      id: newId(), type: 'note', text: '메모', x: 38, y: 56, w: 52, h: 20, z: memoNextZ(rec)
    };
    clampMemoItem(item);
    rec.items.push(item);
    state.memo.photoMode = true;          // 새로 넣은 글상자를 바로 고칠 수 있게 배치 모드로 (v1.2.2)
    state.memo.sel = item.id;
    await putMemo(rec);
    await paintMemo();
    updateMemoTools();
    const el = $('#memoCanvas .mm-item[data-id="' + item.id + '"] .mm-note-text');
    if (el) {
      el.focus();
      try {
        const r = document.createRange();
        r.selectNodeContents(el);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
      } catch (e) { /* 선택 실패해도 편집은 된다 */ }
    }
    toast('글상자를 추가했습니다 · 끌어서 옮기고 글자를 고치세요', 2800);
  }

  function openMemoLightbox(item) {
    const rec = state.memo.rec;
    if (!rec || !item || item.type !== 'photo') return;
    const list = rec.items.filter(i => i.type === 'photo').map(i => ({ id: i.photoId, itemId: i.id }));
    const idx = list.findIndex(x => x.itemId === item.id);
    openLightbox(list, idx < 0 ? 0 : idx, 'memo', { month: rec.month });
  }

  /** ○월 메모 장(다이어리 보기) 사진 — 그 달 메모 사진들로 크게 보기 (v1.3.3) */
  function openDiaryMemoLightbox(rec, item) {
    if (!rec || !item || item.type !== 'photo') return;
    const list = (rec.items || []).filter(i => i.type === 'photo').map(i => ({ id: i.photoId, itemId: i.id }));
    const idx = list.findIndex(x => x.itemId === item.id);
    openLightbox(list, idx < 0 ? 0 : idx, 'diaryMemo', { month: rec.month });
  }
  /** ○월 메모 장 사진을 크게 보기에서 지운다 — 기록·사진을 함께 지우고 [되돌리기]로 살린다 */
  async function deleteDiaryMemoPhoto(item) {
    const rec = diaryMemoRec();
    if (!rec || !item) return;
    const idx = (rec.items || []).findIndex(i => i.id === item.id);
    rec.items = rec.items.filter(i => i.id !== item.id);
    state.photoSel = null;
    await putMemo(rec);
    closeLightbox();
    await removePhotoNow(item.photoId, async () => {
      rec.items.splice(Math.min(Math.max(idx, 0), rec.items.length), 0, item);
      await putMemo(rec);
      await renderDiaryMemo();
    }, () => renderDiaryMemo());
  }

  /** 예전 ‘월별 정산 · 자료 보관함’의 금액·메모는 지우지 않고 아래에 함께 보여 준다 */
  async function paintMemoLegacy() {
    const host = $('#memoLegacy');
    if (!host) return;
    let legacy = null;
    try { legacy = await getMonth(state.memoMonth); } catch (e) { legacy = null; }
    const rows = ((legacy && legacy.items) || []).filter(it => it.amount || it.memo);
    const rec = state.memo.rec;
    const moved = rec && rec.migratedFrom === 'archive' ? (rec.migratedCount || rec.items.length) : 0;
    if (!rows.length && !moved) {
      host.classList.add('hidden');
      host.innerHTML = '';
      return;
    }
    host.classList.remove('hidden');
    host.innerHTML = `<div class="ml-head">🗂️ 예전 ‘월별 정산’ 기록</div>` +
      rows.map(it => `<div class="ml-row"><span class="ml-t">${esc(it.title)}</span>` +
        `<b>${esc(it.amount || '')}</b><span class="ml-m">${esc(it.memo || '')}</span></div>`).join('') +
      (moved ? `<div class="ml-note">예전 보관함 사진 ${moved}장을 이 캔버스로 옮겨 두었습니다.</div>` : '');
  }

  function toggleMemoZoom() {
    const box = $('#memoScroll');
    const on = box.classList.toggle('zoom');
    const btn = $('#memoZoom');
    if (btn) {
      btn.textContent = on ? '축소' : '확대';
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  /* ---------------- 일간 화면 ---------------- */
  async function openDay(dateStr) {
    const seq = ++dayLoad.seq;
    // 옮기기 전에 적던 값은 그 날짜에 마저 저장하고, 포커스·지연 저장을 정리한다
    commitFocusedInput();
    flushDayEdits();
    state.day = dateStr;
    const data = await getDay(dateStr);
    if (seq !== dayLoad.seq) return;          // 그 사이 다른 날짜로 옮겼다 — 늦게 온 옛 결과는 버린다
    state.dayData = data;
    await setView('day', { silent: state.view === 'day' });
    if (seq !== dayLoad.seq) return;
    const sc = $('#dayScroll');
    const views = $('#views');
    if (views) views.scrollTop = 0;
    if (sc) sc.scrollTop = 0;
  }
  async function renderDay() {
    const wantDate = state.day;
    if (!state.dayData || state.dayData.date !== wantDate) {
      const loaded = await getDay(wantDate);
      if (state.day !== wantDate) return;     // 읽는 사이 날짜가 또 바뀌었다
      state.dayData = loaded;
    }
    const day = state.dayData;
    if (!day || day.date !== state.day) return;   // 화면 날짜와 기록이 어긋나면 그리지 않는다

    // 날씨
    const wrow = $('#weatherRow');
    wrow.innerHTML = WEATHERS.map(w =>
      `<button class="w-btn${day.weather === w.k ? ' on' : ''}" data-w="${w.k}"><span class="e">${w.e}</span>${w.label}</button>`
    ).join('');
    $$('.w-btn', wrow).forEach(b => b.addEventListener('click', async () => {
      day.weather = day.weather === b.dataset.w ? null : b.dataset.w;
      await putDay(day);
      renderDay();
    }));
    $('#tempInput').value = day.temp || '';

    // 근무
    const srow = $('#shiftRow');
    // 선택 버튼은 6종 — 다만 예전 기록이 야간·병가면 그 값도 함께 보여 준다(끌 수 있게)
    const shiftKeys = SHIFT_CHOICES.slice();
    if (day.shift && shiftKeys.indexOf(day.shift) < 0 && SHIFTS[day.shift]) shiftKeys.push(day.shift);
    srow.innerHTML = shiftKeys.map(k => {
      const s = SHIFTS[k];
      return `<button class="s-btn ${s.cls}${day.shift === k ? ' on' : ''}" data-s="${k}">${s.label}</button>`;
    }).join('');
    $$('.s-btn', srow).forEach(b => b.addEventListener('click', async () => {
      day.shift = day.shift === b.dataset.s ? null : b.dataset.s;
      await putDay(day);
      renderDay();
    }));

    renderMeds(day);
    renderMeals(day);
    renderMood(day);
    await renderEv(day);
    await renderAccount(day);

    // 스케줄
    const list = (day.schedules || []).slice().sort((a, b) => (a.time || '').localeCompare(b.time || ''));
    const host = $('#scheduleList');
    if (!list.length) {
      host.innerHTML = `<div class="sch-empty">아직 일정이 없습니다. ‘＋ 일정’으로 추가하세요.</div>`;
    } else {
      host.innerHTML = list.map(s => `
        <div class="sch-item${s.done ? ' done' : ''}" data-id="${s.id}">
          <button class="box" data-act="toggle" aria-label="완료">✓</button>
          <span class="sch-time">${esc(s.time || '—')}</span>
          <span class="sch-title">${esc(s.title)}</span>
          ${s.src === 'google' ? '<span class="sch-src">캘린더</span>' : ''}
          <button class="sch-del" data-act="del" aria-label="삭제">✕</button>
        </div>`).join('');
      $$('.sch-item', host).forEach(row => {
        const id = row.dataset.id;
        row.querySelector('[data-act="toggle"]').addEventListener('click', async e => {
          e.stopPropagation();
          const it = day.schedules.find(x => x.id === id);
          if (it) { it.done = !it.done; await putDay(day); renderDay(); }
        });
        row.querySelector('[data-act="del"]').addEventListener('click', async e => {
          e.stopPropagation();
          day.schedules = day.schedules.filter(x => x.id !== id);
          await putDay(day);
          renderDay();
        });
      });
    }

    // 메모
    const memo = $('#memoInput');
    if (document.activeElement !== memo && memo.value !== (day.memo || '')) memo.value = day.memo || '';
    fitMemoInput();                    // 한 줄 글자 수를 주간·PDF 칸과 같게 (v1.3.5)
    memo.style.height = 'auto';
    memo.style.height = Math.max(150, memo.scrollHeight + 4) + 'px';

    await renderPhotoGrid(day);
    $('#memoState').textContent = day.updatedAt ? '자동 저장 · ' + timeAgo(day.updatedAt) : '자동 저장';
    updateHeader();
  }
  /* ---------------- 계좌 현황 ---------------- */
  const PATCH_NAME = '누룽지_다이어리_계좌패치.json';

  function onlyDigits(v) { return String(v == null ? '' : v).replace(/[^\d]/g, ''); }
  function fmtThousands(digits) { return String(digits || '').replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function fmtNum(n, digits) {
    const v = Number(n) || 0;
    try {
      return v.toLocaleString('ko-KR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    } catch (e) { return v.toFixed(digits); }
  }
  function amountNum(v) { const d = onlyDigits(v); return d ? Number(d) : null; }
  function wonText(n) { return fmtThousands(String(Math.abs(Math.round(Number(n) || 0)))) + '원'; }

  /* ---------------- ⚡ 전기차 충전 금액 (v1.2.1) ----------------
     그날 충전한 금액을 원 단위로 적어 두고, 그 달 말일(30일·31일·2월 28/29일) 날짜 칸과
     ○월 메모 장에는 그 달 합계를 작게 모아 보여 준다. 일간 화면에서는 그 달 누적을
     늘 함께 보여 주므로 달이 끝나기 전에도 이번 달에 얼마나 충전했는지 알 수 있다. */
  const evMonthCache = new Map();            // 'YYYY-MM' → { at, days } — 그 달 합계를 다시 세지 않게
  function evChargeOf(day) {
    const d = onlyDigits(day && day.evCharge);
    const v = d ? Number(d) : 0;
    return v > 0 ? v : 0;
  }
  function evWonText(n) { return fmtThousands(String(Math.round(Math.abs(Number(n) || 0)))) + '원'; }
  /** 그 달 마지막 날인가 — 11월 30일 · 12월 31일 · 2월 28/29일 */
  function isMonthEnd(dateStr) {
    const d = parseYmd(String(dateStr || ''));
    if (!d || isNaN(d.getTime())) return false;
    return d.getDate() === new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  }
  function monthEndLabel(year, month) {
    return `${month}월 ${new Date(year, month, 0).getDate()}일`;
  }
  /** 날짜→기록 표에서 그 달 전기차 충전 합계 (금액이 있는 날만 센다) */
  function evSumOf(daysMap, year, month) {
    let sum = 0, n = 0;
    const pre = `${year}-${pad(month)}`;
    Object.keys(daysMap || {}).forEach(ds => {
      if (String(ds).slice(0, 7) !== pre) return;
      const v = evChargeOf(daysMap[ds]);
      if (v > 0) { sum += v; n++; }
    });
    return { year, month, sum, n };
  }
  async function evMonthDays(year, month) {
    const key = `${year}-${pad(month)}`;
    const hit = evMonthCache.get(key);
    if (hit && Date.now() - hit.at < 15000) return hit.days;
    const last = new Date(year, month, 0).getDate();
    const days = await getDaysRange(`${key}-01`, `${key}-${pad(last)}`);
    evMonthCache.set(key, { at: Date.now(), days });
    return days;
  }
  async function evMonthSum(year, month) { return evSumOf(await evMonthDays(year, month), year, month); }
  /** 날짜 칸 머리줄의 ⚡ 배지 — 그날 금액, 말일이면 그 달 합계 (넣은 날에만 보인다) */
  function evHeadBadge(day, prefix, monthSum, opts) {
    if (!day) return '';
    const P = prefix || 'wd';
    const full = !!(opts && opts.full);
    const end = isMonthEnd(day.date);
    if (end && monthSum && monthSum.sum > 0) {
      const word = full ? '충전 합계' : '합계';
      return `<span class="${P}-ev total" title="${monthSum.month}월 전기차 ${word} ${evWonText(monthSum.sum)} (${monthSum.n}회)">` +
        `⚡${monthSum.month}월 ${word} ${evWonText(monthSum.sum)}</span>`;
    }
    const v = evChargeOf(day);
    return v > 0 ? `<span class="${P}-ev" title="전기차 충전">⚡${evWonText(v)}</span>` : '';
  }
  /** 그날의 자금현황 합계 — 퇴직연금 + ISA. 둘 다 없으면 총 자산 칸에 적힌 값. */
  function accountTotal(day) {
    const acc = (day && day.account) || {};
    const p = amountNum(acc.pension);
    const i = amountNum(acc.isa);
    if (p === null && i === null) return amountNum(acc.amount);
    return (p || 0) + (i || 0);
  }
  /** 퇴직연금 + ISA 두 칸이 모두 채워졌는지 */
  function bothFilled(day) {
    const acc = (day && day.account) || {};
    return amountNum(acc.pension) !== null && amountNum(acc.isa) !== null;
  }
  /**
   * 퇴직연금 + ISA 가 둘 다 채워지면 총 자산 칸에 합계를 자동으로 넣는다.
   *  - 사용자가 총 자산을 직접 덮어쓴 뒤에는(opts.force 없이는) 그 값을 건드리지 않는다.
   *  - 퇴직연금·ISA 를 새로 캡처·수정하면 다시 합산한다(force).
   *  - 둘 중 하나가 비면 자동으로 채워 둔 값만 지운다.
   */
  async function applyAutoSum(day, opts) {
    opts = opts || {};
    if (!day || !day.account) return false;
    const acc = day.account;
    if (!bothFilled(day)) {
      if (acc.amountAuto) {
        acc.amountAuto = false;
        acc.amount = '';
        acc.amountManual = false;
        await putDay(day);
      }
      return false;
    }
    if (!opts.force && acc.amountManual && !acc.amountAuto) return false;
    const sum = amountNum(acc.pension) + amountNum(acc.isa);
    const text = fmtThousands(String(sum));
    const changed = acc.amount !== text || !acc.amountAuto;
    acc.amount = text;
    acc.amountAuto = true;
    acc.amountManual = false;
    if (changed) await putDay(day);
    return true;
  }
  /** 총 자산 칸의 <자동 합산됨> 표시 */
  function paintAccAuto(day) {
    const el = $('#accAutoBadge');
    if (!el) return;
    const on = !!(day && day.account && day.account.amountAuto);
    el.classList.toggle('hidden', !on);
    if (on) el.innerHTML = '🧮 <b>자동 합산됨</b> (퇴직연금 + ISA)';
  }
  /** 총 자산과 두 항목 합계가 어긋날 때 — 무엇을 누르면 맞춰지는지 한 줄로 알린다 */
  function paintSumHint(day) {
    const el = $('#accSumHint');
    if (!el) return;
    const acc = (day && day.account) || {};
    const sum = bothFilled(day) ? amountNum(acc.pension) + amountNum(acc.isa) : null;
    const amt = amountNum(acc.amount);
    if (sum === null || (amt !== null && amt === sum)) { el.classList.add('hidden'); el.textContent = ''; return; }
    el.classList.remove('hidden');
    el.innerHTML = `퇴직연금 + ISA 합계 <b>${wonText(sum)}</b> · <b>합산</b>을 누르면 총 자산이 맞춰집니다`;
  }
  /** 계좌 카드에서 합산·금액 변경 뒤 화면을 다시 맞춘다 */
  async function refreshAccountFields(day) {
    if (!day) return;
    const setVal = (sel, v) => { const el = $(sel); if (el && document.activeElement !== el) el.value = v; };
    setVal('#accAmount', day.account.amount || '');
    setVal('#accPension', day.account.pension || '');
    setVal('#accIsa', day.account.isa || '');
    paintAccAuto(day);
    paintSumHint(day);
    await renderAccDelta(day);
  }
  async function prevAccountRecord(date) {
    const all = await getAllDays();
    const rows = all.filter(d => d.date < date && accountTotal(d) !== null)
      .sort((a, b) => b.date.localeCompare(a.date));
    return rows[0] || null;
  }
  function marketWhen(idx) {
    const at = (idx && idx.at) || '';
    const m = at.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    return m ? `${Number(m[2])}/${Number(m[3])} ${m[4]}:${m[5]}` : '';
  }
  function renderIndex(acc) {
    const host = $('#idxTable');
    const note = $('#idxNote');
    const idx = acc && acc.index;
    if (!idx || (!idx.kospi && !idx.kosdaq)) {
      host.innerHTML = '<div class="idx-empty">아직 불러온 지수가 없습니다. <b>지수 불러오기</b>를 누르거나 <b>직접 입력</b>으로 채워 주세요.</div>';
      note.textContent = hasBridge
        ? '네이버 금융 시세를 앱 안에서 바로 가져옵니다 · 휴장일에는 직전 거래일 마감 지수'
        : '브라우저 미리보기에서는 직접 입력으로 채웁니다';
      return;
    }
    host.innerHTML = [['kospi', '코스피'], ['kosdaq', '코스닥']].map(([k, label]) => {
      const it = idx[k];
      if (!it) return '';
      const diff = Number(it.diff) || 0;
      const pct = Number(it.pct) || 0;
      const cls = diff > 0 ? 'up' : (diff < 0 ? 'down' : 'flat');
      const mark = diff > 0 ? '▲ +' : (diff < 0 ? '▼ -' : '– ');
      const pctSign = pct > 0 ? '+' : (pct < 0 ? '-' : '');
      return `<div class="idx-row">
          <span class="idx-name">${label}</span>
          <span class="idx-val">${fmtNum(it.value, 2)}</span>
          <span class="idx-chg ${cls}">${mark}${fmtNum(Math.abs(diff), 2)} (${pctSign}${fmtNum(Math.abs(pct), 2)}%)</span>
        </div>`;
    }).join('');
    const when = marketWhen(idx);
    const src = idx.source === 'drive' ? '드라이브 패치' : (idx.source === 'manual' ? '직접 입력' : (idx.source === 'naver-daily' ? '네이버 일별시세' : '네이버 금융'));
    note.textContent = [when ? when + ' 기준' : '', src, idx.fetchedAt ? timeAgo(idx.fetchedAt) : '']
      .filter(Boolean).join(' · ');
  }
  async function renderAccDelta(day) {
    const el = $('#accDelta');
    const cur = accountTotal(day);
    if (cur === null) {
      el.className = 'acc-delta';
      el.innerHTML = '🏦 퇴직연금 · 💼 ISA 금액을 적으면 <b>전날 대비 증감</b>을 자동으로 계산해 드립니다.';
      return;
    }
    const prev = await prevAccountRecord(day.date);
    if (!prev) {
      el.className = 'acc-delta flat';
      el.innerHTML = `<div class="dl-row"><span class="dl">전날 대비</span> <b>첫 기록</b></div>` +
        `<div class="ds">퇴직연금 + ISA 합계 ${wonText(cur)}</div>`;
      return;
    }
    const before = accountTotal(prev);
    const diff = cur - before;
    const md = prev.date.slice(5).replace('-', '/');
    if (!diff) {
      el.className = 'acc-delta flat';
      el.innerHTML = `<div class="dl-row"><span class="dl">전날 대비</span> <b>변동 없음</b></div>` +
        `<div class="ds">${md} 기록 ${wonText(before)} 기준 · 오늘 합계 ${wonText(cur)}</div>`;
      return;
    }
    const up = diff > 0;
    el.className = 'acc-delta ' + (up ? 'up' : 'down');
    el.innerHTML = `<div class="dl-row"><span class="dl">전날 대비</span> <b>${up ? '▲ +' : '▼ -'}${wonText(diff)}</b></div>` +
      `<div class="ds">${md} 기록 ${wonText(before)} 기준 · 오늘 합계 ${wonText(cur)}</div>`;
  }
  async function renderAccount(day) {
    const card = $('#accountCard');
    const st = marketState(day.date, day);
    const acc = day.account || { amount: '', profit: '', pension: '', isa: '', note: '', photos: [], index: null };
    const hasData = !!(acc.amount || acc.note || acc.photos.length || acc.index || acc.pension || acc.isa);
    const mode = settings.accountMode || 'auto';

    let show = false, note = '';
    if (mode === 'off') show = false;
    else if (mode === 'always') { show = true; note = st.open ? '장 열리는 날' : `${st.reason} · 강제 표시`; }
    else {
      show = st.open || hasData;
      note = st.open ? '장 열리는 날' : `${st.reason} · 기록 있음`;
    }
    card.classList.toggle('hidden', !show);
    $('#accountCard').dataset.state = show ? (st.open ? 'open' : 'closed') : 'off';
    if (!show) return;

    $('#accountState').textContent = note;
    const setVal = (sel, v) => { const el = $(sel); if (document.activeElement !== el && el.value !== v) el.value = v; };
    setVal('#accAmount', acc.amount || '');
    setVal('#accPension', acc.pension || '');
    setVal('#accIsa', acc.isa || '');
    setVal('#accNote', acc.note || '');
    // 두 칸만 있고 총 자산이 비어 있으면 화면을 열 때 합산해 둔다
    if (bothFilled(day) && amountNum(acc.amount) === null && !acc.amountManual) {
      await applyAutoSum(day, { force: true });
      setVal('#accAmount', acc.amount || '');
    }
    paintAccAuto(day);
    paintSumHint(day);
    renderIndex(acc);
    await renderAccDelta(day);
    $('#accHint').textContent = mode === 'always'
      ? '항상 표시 중 · 설정에서 “개장일만”으로 바꿀 수 있어요'
      : '평일 장 열리는 날에만 자동으로 보입니다 · 설정에서 끌 수 있어요';
    await renderAccPhotos(day);
    paintOcrState(day);
  }

  /* ---------------- 종합주가지수 (날짜 엄격 대조) ----------------
     불러온 지수는 **보고 있는 그 날짜의 마감 지수일 때만** 넣는다.
     오늘·미래·휴장일이면 다른 날짜 지수를 대신 넣지 않고 안내만 남긴다. */
  function indexDateOf(at) {
    const m = String(at || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
  }
  /** 네이버 일별시세 응답([["20261120", 시가, 고가, 저가, 종가, ...]])을 날짜·종가로 풀어 낸다 */
  function parseSiseRows(text) {
    const out = [];
    const re = /["']?(\d{8})["']?\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/g;
    let m;
    while ((m = re.exec(String(text || '')))) {
      const d = m[1];
      out.push({ date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, close: Number(m[5]) });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }
  /** 실시간(마지막 체결) 응답에서 그 종목들의 기준 날짜를 찾는다 */
  function realtimeStampOf(payload) {
    const j = typeof payload === 'string' ? readJSON(payload) : payload;
    const list = (j && j.datas) || [];
    const withAt = list.find(d => d && d.localTradedAt);
    return withAt ? indexDateOf(withAt.localTradedAt) : '';
  }
  /** 실시간 응답 → 그 날짜의 지수. 기준 날짜가 다르면 null (다른 날 지수를 넣지 않는다) */
  function pickIndexForDate(dateKey, payload) {
    const j = typeof payload === 'string' ? readJSON(payload) : payload;
    const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(/,/g, '')); return isFinite(n) ? n : 0; };
    const pick = code => {
      const d = ((j && j.datas) || []).find(x => x.itemCode === code);
      if (!d) return null;
      return {
        value: num(d.closePriceRaw || d.closePrice),
        diff: num(d.compareToPreviousClosePriceRaw || d.compareToPreviousClosePrice),
        pct: num(d.fluctuationsRatioRaw || d.fluctuationsRatio),
        status: (d.compareToPreviousPrice && d.compareToPreviousPrice.name) || '',
        at: d.localTradedAt || ''
      };
    };
    const kospi = pick('KOSPI');
    const kosdaq = pick('KOSDAQ');
    if (!kospi && !kosdaq) return null;
    const stamp = indexDateOf((kospi && kospi.at) || (kosdaq && kosdaq.at));
    if (!stamp || stamp !== dateKey) return null;
    return { kospi, kosdaq, at: (kospi && kospi.at) || (kosdaq && kosdaq.at) || '' };
  }
  /** 실시간 응답을 그 날짜 칸에 넣는다 — 기준 날짜가 다르면 안내만 */
  async function applyRealtimeIndex(day, payload) {
    const dateKey = day.date;
    const note = $('#idxNote');
    const idx = pickIndexForDate(dateKey, payload);
    if (!idx) {
      const stamp = realtimeStampOf(payload);
      const reason = stamp ? `시세는 ${stamp} 기준입니다` : '해당 날짜 시세가 없습니다';
      if (note) note.textContent = `${dateKey} 기준 마감 지수가 아직 없습니다 · ${reason}. 다른 날짜 지수를 대신 넣지 않았습니다.`;
      toast(`${dateKey} 기준 마감 지수가 아직 없습니다`, 3600);
      return { ok: false, dateKey, stamp };
    }
    const acc = day.account;
    const old = acc.index || {};
    acc.index = {
      kospi: idx.kospi || old.kospi || null,
      kosdaq: idx.kosdaq || old.kosdaq || null,
      at: idx.at,
      source: 'naver',
      fetchedAt: Date.now()
    };
    await putDay(day);
    if (state.dayData === day) {
      renderIndex(acc);
      if (note) note.textContent = `${dateKey} 마감 지수를 넣었습니다`;
    }
    return { ok: true, dateKey, at: idx.at };
  }
  /** 그 날짜 하루치 종가를 네이버 일별시세에서 찾는다(전일 종가로 등락도 계산) */
  async function fetchDailyIndex(dateKey) {
    const end = dateKey.replace(/-/g, '');
    const start = ymd(addDays(parseYmd(dateKey), -10)).replace(/-/g, '');
    const out = {};
    for (const [code, key] of [['KOSPI', 'kospi'], ['KOSDAQ', 'kosdaq']]) {
      try {
        const url = `https://api.finance.naver.com/siseJson.naver?symbol=${code}&requestType=1&startTime=${start}&endTime=${end}&timeframe=day`;
        const res = await netRequest('', 'GET', url, { Accept: 'text/plain' });
        if (res.status !== 200) continue;
        const rows = parseSiseRows(res.body);
        const i = rows.findIndex(r => r.date === dateKey);
        if (i < 0) continue;
        const row = rows[i];
        const prev = i > 0 ? rows[i - 1] : null;
        const diff = prev ? row.close - prev.close : 0;
        out[key] = {
          value: row.close, diff,
          pct: prev && prev.close ? (diff / prev.close) * 100 : 0,
          at: `${dateKey}T15:30:00+09:00`
        };
      } catch (e) { /* 한 종목 실패해도 다른 종목은 계속 */ }
    }
    return out;
  }
  async function fetchIndexes() {
    const day = dayForEdit();
    if (!day) return;
    const dateKey = day.date;
    const note = $('#idxNote');
    const btn = $('#idxFetch');
    btn.disabled = true;
    note.textContent = `${dateKey} 시세를 확인하는 중…`;
    try {
      let done = null;
      // 1) 오늘·미래 날짜만 실시간 시세를 본다(기준 날짜가 그 날짜와 같을 때만 입력)
      if (dateKey >= todayStr()) {
        const res = await netRequest('', 'GET', 'https://polling.finance.naver.com/api/realtime/domestic/index/KOSPI,KOSDAQ', {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (Linux; Android 14) NurungjiDiary/1.1.3'
        });
        if (res.status === 200) done = await applyRealtimeIndex(day, res.body);
        else note.textContent = `지수를 불러오지 못했습니다(HTTP ${res.status}) · [직접 입력]으로도 채울 수 있습니다.`;
      }
      // 2) 과거 날짜(또는 실시간이 그 날짜가 아닐 때) → 그 날짜 하루치 종가
      if (!done || !done.ok) {
        const daily = dateKey < todayStr() ? await fetchDailyIndex(dateKey) : null;
        if (daily && (daily.kospi || daily.kosdaq)) {
          const acc = day.account;
          acc.index = {
            kospi: daily.kospi || null,
            kosdaq: daily.kosdaq || null,
            at: `${dateKey}T15:30:00+09:00`,
            source: 'naver-daily',
            fetchedAt: Date.now()
          };
          await putDay(day);
          if (state.dayData === day) {
            renderIndex(acc);
            note.textContent = `${dateKey} 마감 지수를 넣었습니다 · 휴장일은 직전 거래일이 아니라 그 날짜만 봅니다`;
          }
          done = { ok: true, dateKey };
        } else if (!done) {
          note.textContent = `${dateKey} 기준 마감 지수가 아직 없습니다 · 휴장일이거나 장 마감 전입니다. 다른 날짜 지수를 대신 넣지 않았습니다. [직접 입력]으로 채울 수 있습니다.`;
          toast(`${dateKey} 기준 마감 지수가 없습니다`, 3200);
        }
      }
      if (done && done.ok) toast(`${dateKey} 마감 지수를 넣었습니다`, 2600);
    } catch (e) {
      note.textContent = '지수를 불러오지 못했습니다(' + e.message + ') · [직접 입력]으로도 채울 수 있습니다.';
    } finally { btn.disabled = false; }
  }
  function openIndexEditor() {
    const idx = (state.dayData && state.dayData.account && state.dayData.account.index) || {};
    const diffText = it => {
      const d = Number(it && it.diff) || 0;
      return it && it.value ? (d > 0 ? '+' : (d < 0 ? '-' : '')) + fmtNum(Math.abs(d), 2) : '';
    };
    $('#idxKospiVal').value = idx.kospi ? fmtNum(idx.kospi.value, 2) : '';
    $('#idxKospiDiff').value = diffText(idx.kospi);
    $('#idxKosdaqVal').value = idx.kosdaq ? fmtNum(idx.kosdaq.value, 2) : '';
    $('#idxKosdaqDiff').value = diffText(idx.kosdaq);
    $('#idxEdit').classList.remove('hidden');
    $('#idxKospiVal').focus();
  }
  async function saveManualIndex() {
    const day = dayForEdit();
    if (!day) return;
    const num = sel => {
      const raw = String($(sel).value).replace(/[^\d.\-]/g, '');
      if (!raw) return null;
      const n = parseFloat(raw);
      return isFinite(n) ? n : null;
    };
    const build = (vSel, dSel) => {
      const v = num(vSel), d = num(dSel);
      if (v === null && d === null) return null;
      const value = v || 0, diff = d || 0;
      const base = value - diff;
      return { value, diff, pct: base ? (diff / base) * 100 : 0 };
    };
    const kospi = build('#idxKospiVal', '#idxKospiDiff');
    const kosdaq = build('#idxKosdaqVal', '#idxKosdaqDiff');
    if (!kospi && !kosdaq) { toast('코스피나 코스닥 지수를 적어 주세요'); return; }
    day.account.index = { kospi, kosdaq, at: '', source: 'manual', fetchedAt: Date.now() };
    await putDay(day);
    $('#idxEdit').classList.add('hidden');
    renderIndex(day.account);
    toast('지수를 저장했습니다');
  }

  /* 구글 드라이브의 일자별 지수·계좌 패치 가져오기 */
  async function pullAccountPatch() {
    const key = driveKey();
    if (!key) { openSettings(); toast('구글 계정을 먼저 연결해 주세요', 3200); return; }
    if (!(await ensureGoogle(key, SCOPE_DRIVE, '구글 드라이브'))) return;
    busy(true, '드라이브에서 계좌 패치를 찾는 중…');
    try {
      const q = encodeURIComponent(`name = '${PATCH_NAME}' and trashed = false`);
      const listUrl = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime,size)&pageSize=5&orderBy=modifiedTime desc`;
      const lr = await netRequest(key, 'GET', listUrl, {});
      if (lr.status !== 200) throw new Error('목록 조회 HTTP ' + lr.status);
      const files = (readJSON(lr.body) || {}).files || [];
      if (!files.length) {
        busy(false);
        const make = await confirmDialog('드라이브에 패치 파일이 없습니다',
          `‘${PATCH_NAME}’ 빈 틀을 드라이브에 만들어 둘까요?\n` +
          '한 번 만들어 두면 이후 피클(백엔드)이 같은 파일을 채워 넣을 때 앱에서 바로 읽을 수 있습니다.');
        if (!make) { toast('패치 파일을 찾지 못했습니다'); return; }
        busy(true, '빈 패치 파일을 만드는 중…');
        await createPatchTemplate(key);
        toast('드라이브에 빈 패치 파일을 만들었습니다', 4000);
        return;
      }
      busy(true, '패치를 내려받는 중…');
      const res = await netDownloadText(key, `https://www.googleapis.com/drive/v3/files/${files[0].id}?alt=media`, {});
      if (res.status !== 200) throw new Error('다운로드 HTTP ' + res.status);
      const patch = readJSON(res.body);
      if (!patch || !Array.isArray(patch.days)) throw new Error('패치 파일 형식이 아닙니다');
      const r = await applyAccountPatch(patch);
      toast(r.days ? `지수·계좌 ${r.days}일치를 반영했습니다` : '반영할 새 내용이 없습니다', 4000);
      if (r.days) {
        state.dayData = await getDay(state.day);
        await renderDay();
        await refreshCurrentView();
      }
    } catch (e) {
      toast('패치 실패: ' + e.message, 4500);
    } finally { busy(false); }
  }
  /* drive.file 스코프 대응: 앱이 직접 만든 파일만 보이므로 빈 틀을 한 번 만들어 둔다 */
  async function createPatchTemplate(clientId) {
    const boundary = 'nurungji' + Date.now().toString(36);
    const json = JSON.stringify({ app: 'nurungji-diary-account-patch', version: 1, days: [] });
    const bodyText = multipart(boundary, { name: PATCH_NAME, mimeType: 'application/json' }, json, 'application/json');
    const url = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime';
    const res = await netUpload(clientId, url, { 'Content-Type': 'multipart/related; boundary=' + boundary }, bodyText);
    if (res.status !== 200 && res.status !== 201) throw new Error('업로드 HTTP ' + res.status);
  }
  async function applyAccountPatch(patch) {
    let days = 0;
    for (let row of patch.days) {
      if (!row || !/^\d{4}-\d{2}-\d{2}$/.test(row.date || '')) continue;
      const day = await getDay(row.date);
      let touched = false;
      if (row.index && typeof row.index === 'object') {
        // 패치에 찍힌 기준 날짜가 그 항목의 날짜와 다르면 지수는 건너뛴다(다른 날 지수를 섞지 않는다)
        const patchDate = indexDateOf(row.index.at);
        if (patchDate && patchDate !== row.date) row = Object.assign({}, row, { index: null });
      }
      if (row.index && typeof row.index === 'object') {
        const idx = Object.assign({}, day.account.index || {});
        let idxTouched = false;
        for (const k of ['kospi', 'kosdaq']) {
          const src = row.index[k];
          if (!src || typeof src !== 'object') continue;
          idx[k] = {
            value: Number(src.value) || 0,
            diff: Number(src.diff) || 0,
            pct: Number(src.pct) || 0,
            at: src.at || (idx[k] && idx[k].at) || ''
          };
          idxTouched = true;
        }
        if (idxTouched) {
          idx.source = 'drive';
          idx.at = row.index.at || idx.at || '';
          idx.fetchedAt = Date.now();
          day.account.index = idx;
          touched = true;
        }
      }
      if (row.account && typeof row.account === 'object') {
        for (const k of ['amount', 'pension', 'isa', 'note']) {
          if (typeof row.account[k] === 'string' && row.account[k]) { day.account[k] = row.account[k]; touched = true; }
        }
      }
      if (touched) { await putDay(day); days++; }
    }
    return { days };
  }
  async function renderAccPhotos(day) {
    const host = $('#accPhotoGrid');
    const list = (day.account && day.account.photos) || [];
    host.innerHTML = '';
    for (const p of list) {
      const u = await photoUrl(p.id, true);
      const el = document.createElement('div');
      el.className = 'photo-thumb';
      el.setAttribute('role', 'button');
      el.tabIndex = 0;
      el.innerHTML = u ? `<img src="${u}" data-pid="${esc(p.id)}" alt="">` : '';
      if (p.aim && AIM_LABEL[p.aim]) el.insertAdjacentHTML('beforeend', `<span class="thumb-tag">${AIM_LABEL[p.aim]}</span>`);
      el.appendChild(makeThumbDelete(() => deleteAccPhoto(p.id)));
      el.addEventListener('click', () => openLightbox(list, list.findIndex(x => x.id === p.id), 'account'));
      el.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openLightbox(list, list.findIndex(x => x.id === p.id), 'account'); }
      });
      host.appendChild(el);
    }
    if (!list.length) {
      const d = document.createElement('div');
      d.className = 'photo-empty';
      d.textContent = '계좌 캡처 없음 · ‘＋ 계좌 캡처 첨부’로 추가하세요 (원본 화질 그대로 담김)';
      host.appendChild(d);
    }
  }

  /* ---------------- 계좌 캡처 한국어 OCR (앱 전용) ---------------- */
  /** 네이티브 ML Kit 브리지가 있는지 (브라우저 미리보기에는 없음) */
  const OCR_READY = !!(Bridge && Bridge.ocrBegin);

  /** 사진 Blob 을 청크로 넘겨 네이티브 ML Kit 한국어 OCR 로 글자·금액을 읽는다. */
  function ocrCall(blob) {
    return new Promise((resolve, reject) => {
      if (!OCR_READY) { reject(new Error('이 기기에서는 자동 인식을 쓸 수 없습니다')); return; }
      const id = 'o' + (++netSeq);
      pending.set(id, { resolve, reject });
      (async () => {
        if (!Bridge.ocrBegin(id)) throw new Error('OCR 을 준비할 수 없습니다');
        const CH = 96000;
        for (let off = 0; off < blob.size; off += CH) {
          const buf = await blob.slice(off, off + CH).arrayBuffer();
          if (!Bridge.ocrChunk(id, bytesToB64(new Uint8Array(buf)))) throw new Error('이미지를 넘기지 못했습니다');
        }
        Bridge.ocrEnd(id);
      })().catch(e => {
        pending.delete(id);
        try { Bridge.ocrCancel(id); } catch (err) { /* 무시 */ }
        reject(e);
      });
      setTimeout(() => {
        if (pending.has(id)) { pending.delete(id); reject(new Error('글자 읽기 시간 초과')); }
      }, 90000);
    });
  }

  /** 사진 한 장을 읽어 금액 후보를 돌려준다. */
  async function ocrPhoto(meta) {
    const rec = await getPhoto(meta.id);
    if (!rec || !rec.blob) return null;
    return await ocrCall(rec.blob);
  }

  /**
   * 인식 결과를 계좌 칸에 채운다. 사용자가 이미 적은 칸은 절대 덮어쓰지 않는다.
   * 금액이 들어가면 ‘전날 대비’도 바로 다시 계산한다.
   */
  const AIM_LABEL = { pension: '퇴직연금', isa: 'ISA', total: '총액' };
  /** 캡처에서 대표 금액 하나 — 후보 중 가장 큰 금액(보통 잔액), 없으면 점수 1등 */
  /**
   * 캡처 대표 금액 — v1.3.6: 앱이 글자 크기·부호·퍼센트까지 보고 고른 `total` 을 먼저 쓴다.
   * (예전에는 후보 중 값이 가장 큰 숫자를 썼다. 그래서 총액이 잘못 읽히면 아래 수익금 줄이 대표가 됐다.)
   */
  function pickMainAmount(res) {
    if (!res) return null;
    if (res.total && res.total.value) return res.total;
    const list = ((res.candidates || []).filter(h => h && h.value)) || [];
    if (list.length) {
      const good = list.filter(h => !h.flagged && (h.score === undefined || h.score >= 0));
      const max = (good.length ? good : list).reduce((a, b) => (b.value > a.value ? b : a), (good.length ? good : list)[0]);
      return max.value >= 10000 ? max : (good[0] || list[0]);
    }
    return res.pension || res.isa || null;
  }
  function amountText(hit, withWon) {
    return withWon ? fmtNum(hit.value) + '원' : fmtThousands(String(hit.value));
  }

  /**
   * 인식 결과를 계좌 칸에 채운다.
   *  - opts.aim 이 있으면(퇴직연금·ISA 전용 캡처) 그 칸에 대표 금액을 그대로 넣는다.
   *  - 일반 첨부는 라벨이 명확한 항목만 채우고, 어느 항목인지 모를 금액은
   *    총액으로 밀어 넣지 않고 사용자가 고를 수 있게 남긴다(acc.ocr.pending).
   */
  async function applyOcrResult(day, res, opts) {
    opts = opts || {};
    if (!day || !res || !res.ok) return { filled: [], error: (res && res.error) || '금액을 읽지 못했습니다' };
    const acc = day.account;
    const filled = [];
    let totalFromLabel = false;      // 이번 캡처에 ‘총 평가금액’이 글자로 적혀 있었는지
    const put = (key, label, hit, withWon, force) => {
      if (!hit || !hit.value) return false;
      if (acc[key] && !force) return false;
      const text = amountText(hit, withWon);
      acc[key] = text;
      filled.push(label + ' ' + text);
      return true;
    };
    const base = {
      at: Date.now(),
      total: res.total ? { value: res.total.value, label: res.total.label || '' } : null,
      pension: res.pension ? { value: res.pension.value, label: res.pension.label || '' } : null,
      isa: res.isa ? { value: res.isa.value, label: res.isa.label || '' } : null,
      filled: [],
      pending: null
    };

    if (opts.aim) {
      // 전용 📷 버튼으로 올린 캡처 — 읽은 대표 금액을 그 항목에 바로 넣는다(이미 적힌 값도 바꾼다)
      const main = pickMainAmount(res);
      if (main) {
        const key = opts.aim === 'total' ? 'amount' : opts.aim;
        put(key, AIM_LABEL[opts.aim], main, opts.aim === 'total', true);
        if (opts.aim === 'total') { acc.amountAuto = false; acc.amountManual = true; }   // 캡처에 적힌 총액을 그대로 둔다
      }
    } else {
      const hasPension = !!(res.pension && res.pension.value);
      const hasIsa = !!(res.isa && res.isa.value);
      const hasTotalLabel = !!(res.total && res.total.value && res.total.label);
      if (hasPension) put('pension', '퇴직연금', res.pension, false);
      if (hasIsa) put('isa', 'ISA', res.isa, false);
      // ‘총 평가금액’처럼 항목이 글자로 확인된 경우에만 총액 칸을 채운다
      if (hasTotalLabel && put('amount', '총 평가금액', res.total, true)) {
        // 명세서에 적힌 총액은 그대로 둔다(퇴직연금 + ISA 로 덮어쓰지 않음)
        totalFromLabel = true;
        acc.amountAuto = false;
        acc.amountManual = true;
      }
      if (!hasPension && !hasIsa && !hasTotalLabel) {
        const main = pickMainAmount(res);
        if (main) base.pending = { value: main.value, raw: main.raw || fmtNum(main.value) + '원' };
      }
    }

    base.filled = filled.slice();
    if (filled.length || base.pending || !acc.ocr) acc.ocr = base;
    // 퇴직연금·ISA 두 칸이 차면 총 자산에 바로 합산 (명세서에 총액이 적혀 있으면 그 값을 그대로 둔다)
    await applyAutoSum(day, { force: !totalFromLabel });
    await putDay(day);
    const onScreen = !!(state.dayData && state.dayData.date === day.date && state.view === 'day');
    if (onScreen) {
      const setVal = (sel, v) => { const el = $(sel); if (el && document.activeElement !== el) el.value = v; };
      setVal('#accAmount', acc.amount || '');
      setVal('#accPension', acc.pension || '');
      setVal('#accIsa', acc.isa || '');
      paintAccAuto(day);
      await renderAccDelta(day);
      paintOcrState(day);
    }
    return { filled, pending: base.pending };
  }

  /** 새로 붙인 캡처들을 차례로 읽어 칸을 채운다. 캡처별 목표(aim)가 있으면 그 칸에 넣는다. */
  async function readAmountsFromCaptures(list, dayArg) {
    const target = dayArg || dayForEdit();
    if (!OCR_READY || !target) return false;
    let filledAll = [];
    let pendingAny = null;
    busy(true, '캡처에서 금액을 읽는 중…');
    try {
      for (const meta of list) {
        try {
          const res = await ocrPhoto(meta);
          if (res && res.ok) {
            const r = await applyOcrResult(target, res, meta && meta.aim ? { aim: meta.aim } : null);
            filledAll = filledAll.concat(r.filled || []);
            if (r.pending) pendingAny = r.pending;
          }
        } catch (e) { /* 한 장 실패해도 나머지는 계속 */ }
      }
    } finally { busy(false); }
    if (filledAll.length) toast('금액을 채웠습니다 · ' + filledAll.join(', '), 4200);
    else if (pendingAny) toast(`인식된 금액 ${fmtNum(pendingAny.value)}원 · 어느 칸에 넣을지 골라 주세요`, 4600);
    else if (state.dayData === target) paintOcrState(target);
    return filledAll.length > 0;
  }

  /** ‘인식된 금액’을 사용자가 고른 칸에 넣는다(전날 대비도 다시 계산). */
  async function assignPendingOcr(aim) {
    const day = dayForEdit();
    if (!day) return;
    const acc = day.account;
    const pending = acc.ocr && acc.ocr.pending;
    if (!pending || !pending.value) return;
    const key = aim === 'pension' ? 'pension' : (aim === 'isa' ? 'isa' : 'amount');
    const text = aim === 'total' ? fmtNum(pending.value) + '원' : fmtThousands(String(pending.value));
    acc[key] = text;
    acc.ocr.pending = null;
    acc.ocr.filled = (acc.ocr.filled || []).concat([AIM_LABEL[aim] + ' ' + text]);
    await applyAutoSum(day, { force: true });      // 두 칸이 채워지면 총 자산에 바로 합산
    await putDay(day);
    const setVal = (sel, v) => { const el = $(sel); if (el) el.value = v; };
    setVal('#accAmount', acc.amount || '');
    setVal('#accPension', acc.pension || '');
    setVal('#accIsa', acc.isa || '');
    paintAccAuto(day);
    await renderAccDelta(day);
    paintOcrState(day);
    toast(`${AIM_LABEL[aim]} 칸에 ${text} 을 넣었습니다`, 3400);
  }

  /** 계좌 카드의 ‘캡처에서 금액 읽기’ 줄과, 항목을 못 정한 금액의 선택 버튼을 그린다. */
  function paintOcrState(day) {
    const el = $('#accOcrState');
    if (!el) return;
    const pick = $('#accOcrPick');
    if (pick) { pick.innerHTML = ''; pick.classList.add('hidden'); }
    el.classList.remove('ok');
    const ocr = day && day.account && day.account.ocr;
    if (!ocr) {
      el.textContent = OCR_READY
        ? '계좌 캡처를 올리면 앱이 글자를 읽어 빈 칸을 채워 줍니다. 퇴직연금·ISA 칸의 📷 로 올리면 그 칸에 바로 들어갑니다.'
        : '금액 자동 인식은 앱(APK)에서 동작합니다. 지금은 직접 입력해 주세요.';
      return;
    }
    const bits = [];
    if (ocr.total && ocr.total.value) bits.push('총액 ' + fmtNum(ocr.total.value) + '원');
    if (ocr.pension && ocr.pension.value) bits.push('퇴직연금 ' + fmtNum(ocr.pension.value) + '원');
    if (ocr.isa && ocr.isa.value) bits.push('ISA ' + fmtNum(ocr.isa.value) + '원');
    const pending = ocr.pending && ocr.pending.value ? ocr.pending : null;
    if (bits.length) {
      el.classList.add('ok');
      const kept = (ocr.filled && ocr.filled.length) ? '' : ' · 칸에 이미 값이 있어 그대로 둠';
      el.innerHTML = '🔍 캡처에서 읽은 금액 · <b>' + bits.join(' · ') + '</b>' + kept + ' · ' + timeAgo(ocr.at);
    } else if (pending) {
      el.innerHTML = `🔍 캡처에서 읽은 금액 <b>${fmtNum(pending.value)}원</b>` +
        (pending.raw && fmtNum(pending.value) + '원' !== pending.raw ? ` <span class="ocr-raw">(${esc(pending.raw)})</span>` : '') +
        ' · 항목을 못 알아봤습니다. 어느 칸에 넣을까요?';
    } else {
      el.textContent = '캡처에서 금액을 찾지 못했습니다. 직접 입력해 주세요.';
      return;
    }
    if (pending && pick) {
      pick.classList.remove('hidden');
      pick.innerHTML = `<div class="ocr-pick-btns">
          <button class="mini-btn solid" data-ocr-aim="pension">퇴직연금에 넣기</button>
          <button class="mini-btn solid" data-ocr-aim="isa">ISA에 넣기</button>
          <button class="mini-btn" data-ocr-aim="total">총액에 넣기</button>
          <button class="mini-btn ghost" data-ocr-skip="1">그냥 두기</button>
        </div>`;
      $$('[data-ocr-aim]', pick).forEach(b => b.addEventListener('click', () => assignPendingOcr(b.dataset.ocrAim)));
      const skip = $('[data-ocr-skip]', pick);
      if (skip) skip.addEventListener('click', async () => {
        const cur = dayForEdit();
        if (!cur || !cur.account.ocr) return;
        cur.account.ocr.pending = null;
        await putDay(cur);
        paintOcrState(cur);
      });
    }
  }

  function timeAgo(ts) {
    const s = Math.floor((Date.now() - ts) / 1000);
    if (s < 10) return '방금';
    if (s < 60) return s + '초 전';
    const m = Math.floor(s / 60);
    if (m < 60) return m + '분 전';
    return Math.floor(m / 60) + '시간 전';
  }
  /* 하루 1회 복용 체크 + 체크한 시각(HH:MM) 기록 */
  function nowHM() {
    const d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  /* '859' · '8:59' · '08:59' → '08:59', 범위를 벗어나면 null */
  function normalizeHM(v) {
    const d = String(v == null ? '' : v).replace(/[^\d]/g, '');
    if (!d) return '';
    let h, mm;
    if (d.length <= 2) { h = Number(d); mm = 0; }
    else { h = Number(d.slice(0, d.length - 2)); mm = Number(d.slice(-2)); }
    if (h > 23 || mm > 59) return null;
    return String(h).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
  }
  function medTakenLabel(meds) {
    if (!meds || !meds.done) return '';
    return meds.time || '복용';
  }
  function renderMeds(day) {
    const m = day.meds;
    const on = !!m.done;
    $('#medToggle').classList.toggle('on', on);
    $('#medTick').textContent = on ? '완료 ✓' : '미복용';
    $('#medState').textContent = on ? `복용 완료${m.time ? ' · ' + m.time : ''}` : '아직 미복용';
    const t = $('#medTime');
    // 날짜를 옮기면 이전 날짜의 시각이 칸에 남지 않도록 항상 그 날짜 값으로 맞춘다
    if (!on) {
      if (document.activeElement === t) t.blur();
      t.value = '';
    } else if (document.activeElement !== t) {
      t.value = m.time || '';
    }
    t.classList.toggle('hidden', !on);
    t.disabled = !on;
    $('#medPrint').textContent = on ? `💊 오늘 처방약 복용 · ${m.time || '시간 미기록'}` : '💊 오늘 처방약 미복용';
    const note = $('#medNote');
    if (document.activeElement !== note && note.value !== (day.meds.note || '')) note.value = day.meds.note || '';
  }
  function renderMeals(day) {
    const host = $('#mealList');
    host.innerHTML = MEALS.map(([k, l, c]) =>
      `<div class="meal-row ${c}">
         <span class="meal-tag">${l}</span>
         <input type="text" data-meal="${k}" maxlength="80" placeholder="${l} 메뉴" value="${esc(day.meals[k] || '')}">
       </div>`).join('');
    $$('input[data-meal]', host).forEach(inp => {
      let t = null;
      inp.addEventListener('input', () => {
        cancelDayEdit(t);
        t = deferDayEdit(async () => {
          day.meals[inp.dataset.meal] = inp.value.trim();
          await putDay(day);
        }, 450);
      });
    });
  }
  /* 기분·상태 이모티콘 — 탭 한 번으로 고르고, 같은 것을 다시 누르면 지운다 */
  /* ---------------- ⚡ 전기차 충전 금액 (일간) ---------------- */
  async function renderEv(day) {
    const input = $('#evCharge');
    if (!input) return;
    const v = evChargeOf(day);
    const val = v > 0 ? fmtThousands(String(v)) : '';
    if (document.activeElement !== input && input.value !== val) input.value = val;
    await paintEvMonth(day);
  }
  /** 그 달 누적·말일 합계 안내 — 입력하는 즉시 다시 센다 */
  async function paintEvMonth(day) {
    const head = $('#evMonthState'), line = $('#evMonthLine');
    if (!head || !day) return;
    const d = parseYmd(day.date);
    const year = d.getFullYear(), month = d.getMonth() + 1;
    const map = await evMonthDays(year, month);
    map[day.date] = day;                      // 지금 입력 중인 값도 바로 반영
    const s = evSumOf(map, year, month);
    const end = isMonthEnd(day.date);
    head.textContent = s.sum > 0
      ? `${month}월 ${end ? '합계' : '누적'} ${evWonText(s.sum)} · ${s.n}회`
      : '이번 달 기록 없음';
    if (line) {
      if (!(s.sum > 0)) line.textContent = '';
      else if (end) line.textContent = `오늘이 말일 — ${month}월 충전 합계 ${evWonText(s.sum)}로 결산됩니다`;
      else line.textContent = `${month}월 말일(${monthEndLabel(year, month)})에 이번 달 합계로 모아 보여 줍니다`;
    }
  }

  function renderMood(day) {
    const host = $('#moodRow');
    if (!host) return;
    const picked = moodKeysOf(day);
    host.innerHTML = MOODS.map(m => {
      const on = m.k === '' ? picked.length === 0 : picked.includes(m.k);
      return `<button type="button" class="mood-btn${m.k === '' ? ' none' : ''}${on ? ' on' : ''}" data-mood="${m.k}"
         aria-pressed="${on ? 'true' : 'false'}" title="${m.label}">
         <span class="e">${m.e}</span><span class="l">${m.label}</span>
       </button>`;
    }).join('');
    $$('.mood-btn', host).forEach(b => b.addEventListener('click', async () => {
      const cur = dayForEdit();
      if (!cur) return;
      const key = b.dataset.mood;
      const now = moodKeysOf(cur);
      // v1.3.6 — 여러 개를 켜고 끈다. ‘없음’을 누르면 모두 지운다
      let next;
      if (!key) next = [];
      else if (now.includes(key)) next = now.filter(k => k !== key);
      else next = now.concat([key]);
      setMoods(cur, next);
      await putDay(cur);
      if (state.dayData === cur) {
        renderMood(cur);
        paintMoodState(cur);
      }
    }));
    paintMoodState(day);
  }
  function paintMoodState(day) {
    const el = $('#moodState');
    if (!el) return;
    const list = moodOpts(day);
    el.textContent = list.length
      ? list.map(m => `${m.e} ${m.label}`).join(' · ') + (list.length > 1 ? ` (${list.length}개)` : '')
      : '터치해서 선택 · 여러 개 고를 수 있어요';
  }
  async function renderPhotoGrid(day) {
    const host = $('#photoGrid');
    const list = day.photos || [];
    if (!list.length) {
      host.innerHTML = `<div class="photo-empty">사진 없음 · ‘＋ 사진’으로 추가</div>`;
      return;
    }
    host.innerHTML = '';
    for (const p of list) {
      const u = await photoUrl(p.id, true);
      const el = document.createElement('div');
      el.className = 'photo-thumb';
      el.setAttribute('role', 'button');
      el.tabIndex = 0;
      el.innerHTML = u ? `<img src="${u}" data-pid="${esc(p.id)}" alt="">` : '';
      el.appendChild(makeThumbDelete(() => deleteDayPhoto(p.id)));
      el.addEventListener('click', () => openLightbox(list, list.findIndex(x => x.id === p.id), 'day'));
      el.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openLightbox(list, list.findIndex(x => x.id === p.id), 'day'); }
      });
      host.appendChild(el);
    }
  }
  async function openLightbox(list, idx, cat, ctx) {
    if (!list || !list.length) return;
    state.lightbox.list = list;
    state.lightbox.cat = cat || 'day';
    state.lightbox.ctx = ctx || null;
    state.lightbox.idx = Math.max(0, Math.min(idx, list.length - 1));
    $('#lightbox').classList.remove('hidden');
    lbReset();
    await paintLightbox();
  }
  async function paintLightbox() {
    const { list, idx } = state.lightbox;
    $('#lbCount').textContent = `${idx + 1} / ${list.length}`;
    const img = $('#lbImg');
    lb.s = 1; lb.x = 0; lb.y = 0;      // 사진을 바꾸면 늘 ’화면에 맞춤’부터
    lbTap = { t: 0, x: 0, y: 0 };
    lbMovedAt = 0;
    img.style.width = ''; img.style.height = '';    // 새 사진은 원래 크기로 두고 다시 잰다
    const u = await photoUrl(list[idx].id, false);
    img.src = u || '';
    await new Promise(res => {
      if (img.complete && img.naturalWidth) return res();
      img.onload = () => res();
      img.onerror = () => res();
    });
    lbMeasure();
    lbReset();
  }
  function closeLightbox() {
    $('#lightbox').classList.add('hidden');
    const img = $('#lbImg');
    lbReset();
    img.style.transform = '';
    img.src = '';
  }

  /* ---------------- 사진 크게 보기 — 두 손가락·더블탭·버튼 확대 (v1.3.3) ----------------
     사진을 누르면 화면 가득 열리고, 작은 글씨까지 읽도록 확대한다.
       · 두 손가락으로 벌리기/오므리기 (그 손가락 가운데를 기준으로 확대)
       · 두 번 톡 (더블탭) — 그 자리를 기준으로 2배 ↔ 화면 맞춤
       · 아래 [－] [＋] [1:1] [맞춤] 버튼, PC 에서는 마우스 휠
       · 확대한 뒤 한 손가락으로 끌어 옮긴다 (사진 밖으로는 나가지 않는다)
       · 배경을 누르거나 ✕ 로 닫는다
     사진의 폭·높이를 배율만큼 직접 키우고(다시 그리므로 원본 픽셀로 선명하다) 이동은 translate 로만 한다. */
  const lb = { s: 1, x: 0, y: 0, fitW: 0, fitH: 0, natW: 0, natH: 0, viewW: 0, viewH: 0, one: 1 };
  const LB_MAX_SIDE = 14;               // 확대 상한 (원본 1:1 의 몇 배까지)
  let lbTap = { t: 0, x: 0, y: 0 };
  let lbMovedAt = 0;                    // 방금 끌었/벌렸는가 — 그 뒤 생기는 click 으로 창이 닫히지 않게

  function lbTouched() { lbMovedAt = Date.now(); }
  /** 끌거나 벌린 직후의 click 은 무시한다 — 확대해 옮기다가 창이 닫히지 않도록 */
  function lbMovedRecently() { return Date.now() - lbMovedAt < 450; }
  /** 누른 지점이 지금 보이는 사진 위인가 — 사진을 톡한 것을 ’배경 탭’으로 오해하지 않게 */
  function lbHitImage(e) {
    const img = $('#lbImg');
    if (!img || typeof img.getBoundingClientRect !== 'function') return false;
    const r = img.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  }

  function lbReset() {
    lb.s = 1; lb.x = 0; lb.y = 0;
    lbTap = { t: 0, x: 0, y: 0 };
    lbMovedAt = 0;
    const img = $('#lbImg');
    if (img && lb.fitW > 0 && lb.fitH > 0) {
      img.style.width = lb.fitW.toFixed(2) + 'px';
      img.style.height = lb.fitH.toFixed(2) + 'px';
    }
    lbApply();
  }
  /** 지금 보이는 사진·판의 크기를 잰다 — 화면 맞춤(1배)·원본 1:1 배율의 기준이 된다 */
  function lbMeasure() {
    const img = $('#lbImg'), view = $('#lbView');
    if (!img || !view) return;
    lb.natW = img.naturalWidth || 0;
    lb.natH = img.naturalHeight || 0;
    lb.viewW = view.clientWidth || 0;
    lb.viewH = view.clientHeight || 0;
    if (!lb.natW || !lb.natH || !lb.viewW || !lb.viewH) {
      lb.fitW = lb.natW; lb.fitH = lb.natH; lb.one = 1;
      return;
    }
    // 화면에 꼭 맞는 크기(1배) — 이 크기에 배율을 곱해 사진의 폭·높이를 직접 바꿔 그린다
    const k = Math.min(lb.viewW / lb.natW, lb.viewH / lb.natH);
    lb.fitW = lb.natW * k;
    lb.fitH = lb.natH * k;
    const dpr = window.devicePixelRatio || 1;
    // 원본 1픽셀이 화면 1픽셀(device pixel)이 되는 배율 — 이게 [1:1]
    lb.one = 1 / (k * dpr);
    if (!(lb.one > 1)) lb.one = 1;
  }
  /** 확대 상한 — 원본 1:1 보다 조금 더, 최소 2배 */
  function lbMaxScale() {
    return Math.max(2, Math.min(LB_MAX_SIDE, lb.one * 1.6, lb.one + 4));
  }
  /** 지금 배율을 사진에 입힌다 — 판 밖으로 밀려나지 않게 자리를 잡아 준다.
      transform: scale 대신 **폭·높이를 직접 키운다.** 브라우저가 그 크기로 다시 그리면
      확대한 만큼 원본 픽셀로 선명하게 나온다(scale 은 처음 그린 작은 그림을 늘려 흐려질 수 있다). */
  function lbApply() {
    const img = $('#lbImg'), val = $('#lbZoomVal');
    if (!img) return;
    const maxX = Math.max(0, (lb.fitW * lb.s - lb.viewW) / 2);
    const maxY = Math.max(0, (lb.fitH * lb.s - lb.viewH) / 2);
    lb.x = Math.min(maxX, Math.max(-maxX, lb.x));
    lb.y = Math.min(maxY, Math.max(-maxY, lb.y));
    if (lb.s <= 1.001) { lb.x = 0; lb.y = 0; }
    if (lb.fitW > 0 && lb.fitH > 0) {
      img.style.width = (lb.fitW * lb.s).toFixed(2) + 'px';
      img.style.height = (lb.fitH * lb.s).toFixed(2) + 'px';
    }
    img.style.transform = `translate(calc(-50% + ${lb.x.toFixed(1)}px), calc(-50% + ${lb.y.toFixed(1)}px))`;
    if (val) {
      const nearOne = Math.abs(lb.s - lb.one) <= Math.max(0.02, lb.one * 0.02);
      val.textContent = lb.s <= 1.001 ? '맞춤' : (nearOne ? '1:1' : Math.round(lb.s * 100) + '%');
    }
    const bar = $('#lbZoomBar');
    if (bar) bar.classList.toggle('zoomed', lb.s > 1.001);
  }
  /** [x,y] 지점을 기준으로 [s] 배까지 확대·축소 — 그 지점의 내용이 제자리에 머문다 */
  function lbZoomTo(s, clientX, clientY) {
    const view = $('#lbView');
    if (!view) return;
    const r = view.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const px = (typeof clientX === 'number') ? clientX : cx;
    const py = (typeof clientY === 'number') ? clientY : cy;
    const before = lb.s || 1;
    const next = Math.min(lbMaxScale(), Math.max(1, s));
    if (Math.abs(next - before) < 0.001) return;
    lb.x = px - cx - (px - cx - lb.x) * (next / before);
    lb.y = py - cy - (py - cy - lb.y) * (next / before);
    lb.s = next;
    lbApply();
  }
  /** 두 번 톡 — 화면 맞춤 ↔ 2배(원본이 작으면 1:1) */
  function lbTapAt(ev) {
    const now = Date.now();
    const dbl = (now - lbTap.t < 420) && Math.hypot(ev.clientX - lbTap.x, ev.clientY - lbTap.y) < 44;
    if (!dbl) { lbTap = { t: now, x: ev.clientX, y: ev.clientY }; return; }
    lbTap = { t: 0, x: 0, y: 0 };
    if (lb.s > 1.05) { lb.s = 1; lb.x = 0; lb.y = 0; lbApply(); }
    else lbZoomTo(Math.max(2, lb.one), ev.clientX, ev.clientY);
  }
  /** 사진 판의 손가락·마우스 — 끌어 옮기기 · 두 손가락 확대 · 더블탭 · 휠 */
  function bindLightboxZoom() {
    const view = $('#lbView');
    if (!view) return;
    const pts = new Map();
    let g = null;                    // 진행 중인 동작 { kind:'pan'|'pinch', … }
    const midOf = () => {
      const a = [...pts.values()];
      if (a.length < 2) return { x: a[0] ? a[0].x : 0, y: a[0] ? a[0].y : 0 };
      return { x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2 };
    };
    const distOf = () => {
      const a = [...pts.values()];
      return (a.length < 2) ? 0 : Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
    };
    view.addEventListener('pointerdown', ev => {
      if (ev.target && ev.target.closest && ev.target.closest('button')) return;
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      try { view.setPointerCapture(ev.pointerId); } catch (e) { /* 무시 */ }
      lbMeasure();                      // 회전·창 크기가 바뀌었을 수 있다
      if (pts.size === 1) {
        g = { kind: 'pan', sx: ev.clientX, sy: ev.clientY, x0: lb.x, y0: lb.y, moved: false };
      } else if (pts.size === 2) {
        const m = midOf();
        g = { kind: 'pinch', d0: distOf(), s0: lb.s, m0: m, x0: lb.x, y0: lb.y };
        lbTouched();
      }
    });
    view.addEventListener('pointermove', ev => {
      if (!pts.has(ev.pointerId) || !g) return;
      pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (g.kind === 'pan' && pts.size === 1) {
        const dx = ev.clientX - g.sx, dy = ev.clientY - g.sy;
        if (!g.moved && Math.hypot(dx, dy) < 4) return;
        g.moved = true;
        lbTouched();
        lb.x = g.x0 + dx; lb.y = g.y0 + dy;
        lbApply();
      } else if (g.kind === 'pinch' && pts.size >= 2) {
        const d = distOf();
        const m = midOf();
        const r = view.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const next = Math.min(lbMaxScale(), Math.max(1, g.s0 * (d / (g.d0 || 1))));
        lb.x = m.x - cx - (g.m0.x - cx - g.x0) * (next / g.s0);
        lb.y = m.y - cy - (g.m0.y - cy - g.y0) * (next / g.s0);
        lb.s = next;
        g.moved = true;
        lbTouched();
        lbApply();
      }
    });
    const end = ev => {
      if (!pts.has(ev.pointerId)) return;
      const was = g;
      const single = pts.size === 1;
      pts.delete(ev.pointerId);
      if (pts.size === 1) {             // 두 손가락 중 하나를 떼면 남은 손가락으로 이어서 옮긴다
        const a = [...pts.values()][0];
        g = { kind: 'pan', sx: a.x, sy: a.y, x0: lb.x, y0: lb.y, moved: true };
        return;
      }
      if (pts.size === 0) {
        g = null;
        if (single && was && was.kind === 'pan' && !was.moved && ev.type === 'pointerup') lbTapAt(ev);
      }
    };
    view.addEventListener('pointerup', end);
    view.addEventListener('pointercancel', end);
    // PC — 마우스 휠로 확대·축소
    view.addEventListener('wheel', ev => {
      ev.preventDefault();
      lbZoomTo(lb.s * (ev.deltaY < 0 ? 1.18 : 1 / 1.18), ev.clientX, ev.clientY);
    }, { passive: false });
  }

  /* ---------------- 사진 삭제 (한 번 누르면 바로) ----------------
     썸네일 우측 위 ✕, 전체화면의 🗑, 월별 메모 사진의 ✕ 모두 확인 창 없이
     바로 지우고 화면을 다시 그린다. 잠깐 뜨는 [되돌리기]로 살릴 수 있다. */
  function makeThumbDelete(onDelete) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'thumb-del';
    b.setAttribute('aria-label', '이 사진 삭제');
    b.title = '삭제';
    b.textContent = '✕';
    b.addEventListener('pointerdown', e => e.stopPropagation());
    b.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      onDelete();
    });
    return b;
  }
  function toastUndo(msg, onUndo, ms) {
    const el = $('#toast');
    el.innerHTML = `<span>${esc(msg)}</span><button type="button" class="toast-undo">되돌리기</button>`;
    el.classList.remove('hidden');
    clearTimeout(toast._t);
    let done = false;
    const close = () => { if (done) return; done = true; el.classList.add('hidden'); el.innerHTML = ''; };
    const btn = $('.toast-undo', el);
    if (btn) btn.addEventListener('click', async e => {
      e.stopPropagation();
      if (done) return;
      done = true;
      el.classList.add('hidden');
      el.innerHTML = '';
      try { await onUndo(); toast('되돌렸습니다', 1800); } catch (err) { toast('되돌리지 못했습니다', 2600); }
    });
    toast._t = setTimeout(close, ms || 6000);
  }
  /** 사진 한 장을 지우고 다시 그린다. restore 는 [되돌리기] 때 할 일. */
  async function removePhotoNow(id, restore, rerender) {
    const rec = await getPhoto(id);
    await deletePhoto(id);
    revokeAll();
    if (rerender) { try { await rerender(); } catch (e) { /* 화면 갱신 실패는 다음 그리기에서 바로잡힌다 */ } }
    toastUndo('사진을 삭제했습니다', async () => {
      if (rec) await putPhoto(rec);
      revokeAll();
      if (restore) await restore();
    });
  }
  async function deleteDayPhoto(id) {
    const day = state.dayData;
    if (!day) return;
    const list = day.photos || [];
    const idx = list.findIndex(p => p.id === id);
    const meta = idx >= 0 ? list[idx] : null;
    day.photos = list.filter(p => p.id !== id);
    await putDay(day);
    closeLightbox();
    await removePhotoNow(id, async () => {
      if (meta) day.photos.splice(Math.min(Math.max(idx, 0), day.photos.length), 0, meta);
      await putDay(day);
      await renderPhotoGrid(day);
    }, () => renderPhotoGrid(day));
  }
  async function deleteAccPhoto(id) {
    const day = state.dayData;
    if (!day) return;
    const list = (day.account && day.account.photos) || [];
    const idx = list.findIndex(p => p.id === id);
    const meta = idx >= 0 ? list[idx] : null;
    day.account.photos = list.filter(p => p.id !== id);
    await putDay(day);
    closeLightbox();
    await removePhotoNow(id, async () => {
      if (meta) day.account.photos.splice(Math.min(Math.max(idx, 0), day.account.photos.length), 0, meta);
      await putDay(day);
      await renderAccPhotos(day);
    }, () => renderAccPhotos(day));
  }
  async function deleteMemoPhoto(item) {
    const rec = state.memo.rec;
    if (!rec || !item) return;
    const idx = rec.items.findIndex(i => i.id === item.id);
    rec.items = rec.items.filter(i => i.id !== item.id);
    state.memo.sel = null;
    await putMemo(rec);
    closeLightbox();
    await removePhotoNow(item.photoId, async () => {
      rec.items.splice(Math.min(Math.max(idx, 0), rec.items.length), 0, item);
      await putMemo(rec);
      await paintMemo();
      updateMemoTools();
    }, async () => { await paintMemo(); updateMemoTools(); });
  }

  /* ---------------- 이동 ---------------- */
  function navPrev() {
    if (state.view === 'week') {
      if (state.weekMode === 'diary') { diaryGoPrev(); return; }
      state.weekStart = addDays(state.weekStart, -7);
      renderWeek();
    } else if (state.view === 'memo') {
      const ym = memoYearMonth(state.memoMonth);
      const d = new Date(ym.year, ym.month - 2, 1);
      state.memoMonth = memoMonthKey(d);
      state.memo.sel = null;
      renderMemo();
    } else {
      openDay(ymd(addDays(parseYmd(state.day), -1)));
    }
  }
  function navNext() {
    if (state.view === 'week') {
      if (state.weekMode === 'diary') { diaryGoNext(); return; }
      state.weekStart = addDays(state.weekStart, 7);
      renderWeek();
    } else if (state.view === 'memo') {
      const ym = memoYearMonth(state.memoMonth);
      const d = new Date(ym.year, ym.month, 1);
      state.memoMonth = memoMonthKey(d);
      state.memo.sel = null;
      renderMemo();
    } else {
      openDay(ymd(addDays(parseYmd(state.day), 1)));
    }
  }
  function goToday() {
    const now = new Date();
    state.weekStart = startOfWeek(now);
    state.memoMonth = memoMonthKey(now);
    state.diaryPage = 'week';
    state.diaryMonth = '';
    if (state.view === 'day') return openDay(todayStr());
    if (state.view === 'memo') return renderMemo();
    return renderWeek();
  }

  /* ---------------- 🔍 내용 검색 (v1.3.1) ----------------
     전체 날짜의 일간 기록(일정·할일·메모·식단·근무현황·날씨/기온·⚡충전·약·기분·계좌 메모)과
     월별 메모(한 줄 메모·글상자)를 한 번에 찾는다. 대소문자 구분 없이 한글·영문·숫자 모두.
     결과는 날짜·달별로 묶어 최신(가까운) 순으로 보여 주고, 누르면 그 날짜/그 달로 이동한다. */
  const SEARCH_MAX_ROWS = 300;
  const SEARCH_META_DEFAULT = '검색어를 입력하면 전체 날짜의 일간 기록과 1~12월 메모에서 한 번에 찾습니다.';
  const searchState = { q: '', scope: 'all', year: '', seq: 0 };

  /** 지금 보고 있는 화면의 해 — 검색을 열면 이 해가 기본으로 골라진다 */
  function viewYear() {
    try {
      if (state.view === 'memo') return memoYearMonth(state.memoMonth).year;
      if (state.view === 'week') {
        if (state.weekMode === 'diary' && state.diaryPage === 'memo' && state.diaryMonth) {
          return memoYearMonth(state.diaryMonth).year;
        }
        return state.weekStart.getFullYear();
      }
      return parseYmd(state.day || todayStr()).getFullYear();
    } catch (e) { return new Date().getFullYear(); }
  }
  /** 연도 목록 — 기록이 있는 해 + 지금 보는 해 + 올해 (최근 해부터) */
  async function fillSearchYears(days, memos) {
    const sel = $('#searchYear');
    if (!sel) return;
    const years = new Set();
    (days || []).forEach(d => { const y = String(d.date || '').slice(0, 4); if (/^\d{4}$/.test(y)) years.add(y); });
    (memos || []).forEach(m => { const y = String(m.month || '').slice(0, 4); if (/^\d{4}$/.test(y)) years.add(y); });
    years.add(String(viewYear()));
    years.add(String(new Date().getFullYear()));
    const list = Array.from(years).sort().reverse();
    if (!list.includes(searchState.year)) searchState.year = String(viewYear());
    const sig = list.join(',');
    if (sel.dataset.sig !== sig) {
      sel.innerHTML = list.map(y => `<option value="${y}">${y}년</option>`).join('');
      sel.dataset.sig = sig;
    }
    sel.value = searchState.year;
  }

  function searchTerms(q) {
    return String(q == null ? '' : q).toLowerCase().replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  }
  function searchEscRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function searchHas(text, terms) {
    if (!text) return false;
    const t = String(text).toLowerCase();
    return terms.every(term => t.indexOf(term) >= 0);
  }
  /** 일치한 곳이 보이도록 앞뒤를 잘라 내고, 찾은 글자를 <mark> 로 강조한다 */
  function searchSnippet(text, terms, width) {
    const src = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    if (!src) return '';
    if (!terms.length) return esc(src.length > (width || 72) ? src.slice(0, width || 72) + '…' : src);
    const low = src.toLowerCase();
    let at = -1;
    terms.forEach(term => { const i = low.indexOf(term); if (i >= 0 && (at < 0 || i < at)) at = i; });
    const W = width || 72;
    let start = 0, end = src.length;
    if (src.length > W) {
      start = Math.max(0, (at < 0 ? 0 : at) - Math.floor(W / 3));
      end = Math.min(src.length, start + W);
      if (end === src.length) start = Math.max(0, end - W);
    }
    const piece = src.slice(start, end);
    const re = new RegExp('(' + terms.map(searchEscRe).join('|') + ')', 'gi');
    let html = '';
    piece.split(re).forEach((p, i) => { html += (i % 2) ? '<mark>' + esc(p) + '</mark>' : esc(p); });
    return (start > 0 ? '…' : '') + html + (end < src.length ? '…' : '');
  }

  const SEARCH_MEAL_LABEL = { breakfast: '식단·아침', lunch: '식단·점심', dinner: '식단·저녁', snack: '식단·간식' };

  /** 하루 기록에서 찾은 곳 — kind 는 이동할 때 어느 칸을 짚어 줄지 정한다 */
  function daySearchHits(day, terms) {
    const hits = [];
    const add = (kind, label, match, opt) => {
      if (!searchHas(match, terms)) return;
      const o = opt || {};
      hits.push({
        kind: kind, label: label,
        snippet: o.snippet || searchSnippet(o.show != null ? o.show : match, terms),
        schedId: o.schedId || ''
      });
    };
    (day.schedules || []).forEach(s => {
      const title = String(s.title || '');
      if (!title) return;
      add(s.done ? 'todo' : 'sched', s.done ? '할일' : '일정',
        (s.time ? s.time + ' ' : '') + title, { schedId: s.id || '' });
    });
    add('memo', '메모', day.memo);
    MEAL_KEYS.forEach(k => {
      if (day.meals && day.meals[k]) add('meal', SEARCH_MEAL_LABEL[k] || '식단', day.meals[k]);
    });
    if (day.shift && SHIFTS[day.shift]) add('shift', '근무현황', SHIFTS[day.shift].label);
    const w = day.weather ? WEATHERS.find(x => x.k === day.weather) : null;
    if (w) add('weather', '날씨', w.label);
    add('temp', '기온 메모', day.temp);
    const evN = evChargeOf(day);
    if (evN > 0) {
      const won = evWonText(evN);
      if (searchHas(won + ' ' + String(evN), terms)) {
        hits.push({ kind: 'ev', label: '⚡ 충전', snippet: '<mark>' + esc(won) + '</mark>', schedId: '' });
      }
    }
    if (day.meds && day.meds.done) add('med', '약 복용', '복용 ' + (day.meds.time || ''));
    if (day.meds && day.meds.note) add('mednote', '약 메모', day.meds.note);
    const moodLabels = moodOpts(day).map(m => m.label);
    if (moodLabels.length) add('mood', '기분', moodLabels.join(' · '));
    if (day.account && day.account.note) add('accnote', '계좌 메모', day.account.note);
    return hits;
  }

  /** 월별 메모에서 찾은 곳 — 글상자는 itemId 로 그 상자를 짚어 준다 */
  function memoSearchHits(rec, terms) {
    const hits = [];
    if (searchHas(rec.note, terms)) {
      hits.push({ kind: 'memonote', label: '한 줄 메모', itemId: '', snippet: searchSnippet(rec.note, terms) });
    }
    (rec.items || []).forEach(it => {
      if (it.type !== 'note' || !it.text) return;
      if (!searchHas(it.text, terms)) return;
      hits.push({ kind: 'memobox', label: '글상자', itemId: it.id, snippet: searchSnippet(it.text, terms) });
    });
    return hits;
  }

  function searchDayLabel(dateStr) {
    const d = parseYmd(dateStr);
    return `${dateStr} (${WEEKDAYS[d.getDay()]})`;
  }
  function searchMonthLabel(month) {
    const ym = memoYearMonth(month);
    const nowYear = new Date().getFullYear();
    return (ym.year === nowYear ? '' : ym.year + '년 ') + ym.month + '월 메모';
  }

  async function runSearch(explicit) {
    if (typeof explicit === 'string') {
      searchState.q = explicit;
      const si = $('#searchInput');
      if (si) si.value = explicit;
      syncSearchClear();
    }
    const seq = ++searchState.seq;
    const terms = searchTerms(searchState.q);
    const meta = $('#searchMeta'), host = $('#searchResults');
    if (!meta || !host) return;
    let days = [], memos = [];
    try {
      // 연도 경계를 알려면 전체를 한 번 읽어야 한다 — 목록이 작아(수백~수천 줄) 금방이다
      days = await getAllDays();
      memos = await getAllMemos();
      await fillSearchYears(days, memos);
    } catch (e) {
      meta.textContent = '기록을 읽지 못했습니다: ' + (e && e.message ? e.message : e);
      return;
    }
    if (seq !== searchState.seq) return;
    if (!terms.length) {
      host.innerHTML = '';
      meta.textContent = `${searchState.year || viewYear()}년 기록 ${days.filter(d => String(d.date).slice(0, 4) === String(searchState.year || viewYear())).length}일에서 찾습니다 · ` + SEARCH_META_DEFAULT;
      return;
    }
    meta.textContent = '찾는 중…';
    const year = String(searchState.year || viewYear());
    const inYear = s => String(s || '').slice(0, 4) === year;
    const allDays = days.filter(d => inYear(d.date));
    const allMemos = memos.filter(m => inYear(m.month));
    days = searchState.scope === 'memo' ? [] : allDays;
    memos = searchState.scope === 'day' ? [] : allMemos;

    const groups = [];
    days.forEach(day => {
      const hits = daySearchHits(day, terms);
      if (hits.length) groups.push({ type: 'day', date: day.date, month: '', key: day.date, hits: hits });
    });
    memos.forEach(rec => {
      const hits = memoSearchHits(rec, terms);
      if (hits.length) groups.push({ type: 'memo', date: '', month: rec.month, key: rec.month + '-31', hits: hits });
    });
    groups.sort((a, b) => (a.key < b.key ? 1 : (a.key > b.key ? -1 : 0)));

    let total = 0;
    groups.forEach(g => { total += g.hits.length; });
    if (!total) {
      host.innerHTML = `<div class="sr-empty">${year}년에는 ‘${esc(String(searchState.q).trim())}’ 와 맞는 기록이 없습니다.<br>` +
        `연도를 바꾸면 다른 해의 기록에서도 찾아봅니다.</div>`;
      meta.textContent = `${year}년 · 0곳 · 다른 낱말이나 다른 연도로 찾아보세요`;
      return;
    }
    const html = [];
    let rows = 0;
    for (const g of groups) {
      if (rows >= SEARCH_MAX_ROWS) break;
      const head = g.type === 'day' ? searchDayLabel(g.date) : searchMonthLabel(g.month);
      html.push(`<div class="sr-group"><button type="button" class="sr-head" data-type="${g.type}"` +
        ` data-date="${g.date}" data-month="${g.month}">${esc(head)}<span class="sr-go">›</span></button>`);
      for (const h of g.hits) {
        if (rows >= SEARCH_MAX_ROWS) break;
        rows++;
        html.push(`<button type="button" class="sr-row" data-type="${g.type}" data-date="${g.date}"` +
          ` data-month="${g.month}" data-kind="${h.kind}" data-sched="${esc(h.schedId)}"` +
          ` data-item="${esc(h.itemId || '')}">` +
          `<span class="sr-field f-${h.kind}">${esc(h.label)}</span>` +
          `<span class="sr-text">${h.snippet}</span></button>`);
      }
      html.push('</div>');
    }
    host.innerHTML = html.join('');
    meta.textContent = `${year}년 · ${total}곳에서 찾았습니다` +
      (total > rows ? ` · 최근 ${rows}곳만 보여 줍니다` : '') +
      ' · 누르면 그 날짜로 이동';
    $$('#searchResults .sr-row, #searchResults .sr-head').forEach(b => {
      b.addEventListener('click', () => { jumpFromSearch(b.dataset); });
    });
  }

  function syncSearchClear() {
    const c = $('#searchClear');
    if (!c) return;
    c.classList.toggle('hidden', !($('#searchInput') || {}).value);
  }
  function openSearch() {
    $('#searchModal').classList.remove('hidden');
    searchState.year = String(viewYear());     // 보던 화면의 해가 기본
    const inp = $('#searchInput');
    if (inp) {
      inp.value = searchState.q || '';
      syncSearchClear();
      setTimeout(() => { try { inp.focus(); } catch (e) { /* 무시 */ } }, 80);
    }
    runSearch();
  }
  function closeSearch() { $('#searchModal').classList.add('hidden'); }

  function flashEl(el) {
    if (!el) return;
    try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    catch (e) { try { el.scrollIntoView(); } catch (e2) { /* 무시 */ } }
    el.classList.remove('sr-flash');
    void el.offsetWidth;              // 같은 칸을 다시 눌러도 애니메이션이 다시 돈다
    el.classList.add('sr-flash');
    setTimeout(() => el.classList.remove('sr-flash'), 2100);
  }
  const DAY_FIELD_SEL = {
    sched: '#scheduleList', todo: '#scheduleList', memo: '#memoInput',
    meal: '#mealList', shift: '#shiftRow', weather: '#weatherRow', temp: '#tempInput',
    ev: '#evCharge', med: '#medOnce', mednote: '#medNote', mood: '#moodRow', accnote: '#accNote'
  };
  async function jumpFromSearch(ds) {
    if (!ds) return;
    closeSearch();
    if (ds.type === 'memo' && ds.month) {
      state.memoMonth = ds.month;
      state.memo.sel = null;
      await setView('memo', { silent: state.view === 'memo' });
      if (ds.item) {
        const el = $('#memoCanvas .mm-item[data-id="' + ds.item + '"]');
        flashEl(el);
      } else {
        flashEl($('#memoLineInput'));
      }
      return;
    }
    if (!ds.date) return;
    await openDay(ds.date);
    let el = null;
    if (ds.sched && ds.kind !== 'memo') {
      el = $('#scheduleList .sch-item[data-id="' + ds.sched + '"]');
    }
    if (!el && DAY_FIELD_SEL[ds.kind]) el = $(DAY_FIELD_SEL[ds.kind]);
    flashEl(el);
  }

  /* ---------------- PDF 저장 ---------------- */
  function currentDocTitle() {
    if (state.view === 'week') return '누룽지 다이어리 ' + weekTitleOf(state.weekStart);
    if (state.view === 'memo') {
      const ym = memoYearMonth(state.memoMonth);
      return `누룽지 다이어리 ${ym.year}년 ${ym.month}월 메모`;
    }
    const d = parseYmd(state.day);
    return `누룽지 다이어리 ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  const PDF_SCREEN_PHOTO_MAX = 2000;
  const PDF_MONTH_PHOTO_MAX = 2000;
  const PDF_YEAR_PHOTO_MAX = 1400;

  async function pdfPhotoBlob(rec, maxSide) {
    if (!rec) return null;
    const srcBlob = rec.blob || rec.thumb;
    if (!srcBlob) return null;
    if (!maxSide || (rec.w && rec.h && Math.max(rec.w, rec.h) <= maxSide)) return srcBlob;
    const { img, url } = await loadImage(srcBlob);
    try {
      const nw = img.naturalWidth || img.width || 1, nh = img.naturalHeight || img.height || 1;
      if (Math.max(nw, nh) <= maxSide) return srcBlob;
      const c = document.createElement('canvas');
      drawTo(c, img, maxSide);
      const made = await canvasBlob(c, PHOTO_QUALITY);
      c.width = 0; c.height = 0;
      return made || srcBlob;
    } finally {
      try { img.src = ''; } catch (e) { /* 무시 */ }
      URL.revokeObjectURL(url);
    }
  }

  let screenPdfUrls = [];
  let screenPdfRestore = [];
  let screenPdfTimer = null;
  function restoreScreenPdfPhotos() {
    if (screenPdfTimer) { clearTimeout(screenPdfTimer); screenPdfTimer = null; }
    for (const item of screenPdfRestore) {
      try { if (item.img && item.img.isConnected) item.img.src = item.prevSrc; } catch (e) { /* 무시 */ }
    }
    screenPdfRestore = [];
    screenPdfUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (e) { /* 무시 */ } });
    screenPdfUrls = [];
  }
  window.addEventListener('afterprint', () => {
    if (screenPdfRestore.length || screenPdfUrls.length) restoreScreenPdfPhotos();
  });

  async function upgradeScreenPhotosForPdf(maxSide) {
    restoreScreenPdfPhotos();
    const imgs = Array.from(document.querySelectorAll('#weekDiary img, #weekView img, #dayView img'));
    const tasks = imgs.map(async img => {
      const holder = img.closest('[data-pid]');
      const pid = img.dataset.pid || (holder && holder.dataset.pid);
      if (!pid) return;
      const rec = await getPhoto(pid);
      const blob = await pdfPhotoBlob(rec, maxSide);
      if (!blob) return;
      const u = URL.createObjectURL(blob);
      screenPdfUrls.push(u);
      screenPdfRestore.push({ img, prevSrc: img.src });
      img.src = u;
      if (typeof img.decode === 'function') {
        try { await img.decode(); } catch (e) { /* 무시 */ }
      }
    });
    await Promise.all(tasks);
  }

  async function savePdf() {
    // 1년 PDF를 만든 직후라면 그 인쇄용 페이지를 먼저 치운다(현재 화면이 가려지지 않게)
    if (document.body.classList.contains('year-mode')) clearYearPrint();
    const title = currentDocTitle();
    try { await upgradeScreenPhotosForPdf(PDF_SCREEN_PHOTO_MAX); } catch (e) { /* 원본 교체 실패 시 기존 화면 그대로 진행 */ }
    if (hasBridge && typeof Bridge.saveAsPdf === 'function') {
      try {
        Bridge.saveAsPdf(title);
        toast('PDF로 저장 창을 엽니다', 2500);
        screenPdfTimer = setTimeout(restoreScreenPdfPhotos, 600000);
      } catch (e) {
        restoreScreenPdfPhotos();
        toast('PDF 저장 실패: ' + e.message, 3500);
      }
      return;
    }
    toast('인쇄 창에서 “PDF로 저장”을 고르세요', 2600);
    setTimeout(() => {
      window.print();
      screenPdfTimer = setTimeout(restoreScreenPdfPhotos, 600000);
    }, 350);
  }

  /* ---------------- 1년 다이어리 PDF (월 12장 + 주 52/53장, 가로 A4) ----------------
     굿노트에 올려 쓰는 종이 다이어리처럼, 한 해 전체를 가로형 A4 벡터 텍스트로 찍는다.
     화면 조작 요소는 인쇄에서 숨기고 #yearPrint 안의 페이지만 인쇄한다.
     한 달 PDF는 최대 2000px, 1년 PDF는 메모리를 고려해 최대 1400px 원본 리사이즈 사진을 쓴다. */
  const MONTH_EN = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
    'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
  const WD_EN = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  let yearObjUrls = [];
  function clearYearPrint() {
    yearObjUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (e) { /* 무시 */ } });
    yearObjUrls = [];
    const host = $('#yearPrint');
    if (host) { host.innerHTML = ''; host.removeAttribute('style'); }
    document.body.classList.remove('year-mode');
    const rule = $('#pageRule');
    if (rule) rule.textContent = '';
  }
  async function yearPhotoUrl(id, maxSide) {
    const rec = await getPhoto(id);
    const blob = await pdfPhotoBlob(rec, maxSide);
    if (!blob) return '';
    const u = URL.createObjectURL(blob);
    yearObjUrls.push(u);
    return u;
  }
  /** 월별 메모 사진 — 영수증 글자가 읽히도록 저장된 원본(긴 변 1080px)을 그대로 쒴다 */
  function yearMemoPhotoUrl(id) {
    return getPhoto(id).then(rec => {
      if (!rec) return '';
      const u = URL.createObjectURL(rec.blob || rec.thumb);
      yearObjUrls.push(u);
      return u;
    });
  }
  function mmd(d) { return `${d.getMonth() + 1}.${pad(d.getDate())}`; }
  /** 1년을 정확히 52장으로 — 12월 31일까지 들어오도록 일요일 시작 주를 맞춘다.
      (1월 1일이 주 중간이면 그 앞 며칠은 1월 달력 페이지에 자세히 들어간다) */
  function weeksOfYear(year) {
    const jan1 = new Date(year, 0, 1);
    const dec31 = new Date(year, 11, 31);
    let start = addDays(jan1, -jan1.getDay());
    while (addDays(start, 51 * 7 + 6) < dec31) start = addDays(start, 7);
    const out = [];
    for (let i = 0; i < 52; i++) {
      const s = addDays(start, i * 7);
      out.push({ no: i + 1, start: s, end: addDays(s, 6) });
    }
    return out;
  }
  /** 그 주를 대표하는 달 — 목요일이 속한 달 (굿노트 주간 페이지처럼 달마다 색인을 맞춘다) */
  function weekMonthOf(start) { return addDays(start, 4).getMonth() + 1; }
  function yearTabs(activeMonth, memoPage) {
    let s = '<div class="yp-tabs">';
    for (let m = 1; m <= 12; m++) s += `<span class="yp-tab${m === activeMonth && !memoPage ? ' on' : ''}">${m}</span>`;
    s += `<span class="yp-tab memo${memoPage ? ' on' : ''}">memo</span></div>`;
    return s;
  }
  function yearHead(day, evSum) {
    if (!day) return '';
    const sh = day.shift && SHIFTS[day.shift]
      ? `<span class="yw-sh ${SHIFTS[day.shift].cls}">${SHIFTS[day.shift].label}</span>` : '';
    const we = WEATHERS.find(w => w.k === day.weather);
    const mo = moodEmojis(day, 3);
    const med = day.meds && day.meds.done ? `<span class="yw-med" title="약 복용">💊</span>` : '';
    return sh + (we ? `<span class="yw-w">${we.e}</span>` : '') +
      (mo ? `<span class="yw-mood" title="${esc(moodTitle(day))}">${mo}</span>` : '') +
      med + evHeadBadge(day, 'yw', evSum);
  }
  function shortWon(n) {
    const v = Math.round(Number(n) || 0);
    return fmtNum(v);
  }

  /** 금액을 억/만 단위로 짧게 — 48,300,000 → 4,830만 */
  function compactWon(n) {
    const v = Math.round(Math.abs(Number(n) || 0));
    if (!v) return '0';
    const eok = Math.floor(v / 100000000);
    const man = Math.round((v % 100000000) / 10000);
    if (eok && man) return `${eok}억 ${fmtNum(man)}만`;
    if (eok) return `${eok}억`;
    return `${fmtNum(man)}만`;
  }
  /** 계좌는 한 줄로 — 💰 총 5,695만 · 퇴직 4,830만 · ISA 865만 (+25만) */
  function accountOneLine(day, prevTotal, cls) {
    const total = accountTotal(day);
    if (total === null) return '';
    const bits = ['총 ' + compactWon(total)];
    const p = amountNum(day.account.pension);
    const i = amountNum(day.account.isa);
    if (p !== null) bits.push('퇴직 ' + compactWon(p));
    if (i !== null) bits.push('ISA ' + compactWon(i));
    let delta = '';
    if (prevTotal !== null && prevTotal !== undefined && prevTotal !== total) {
      const d = total - prevTotal;
      delta = ` (${d > 0 ? '+' : '-'}${compactWon(d)})`;
    }
    return `<div class="${cls || 'yw-acc-line'}">💰 ${bits.join(' · ')}${delta}</div>`;
  }
  /** 날짜칸 안쪽 — 입력한 것만, 짧게. (전날 대비를 위해 prevTotal 을 받는다)
      opts.prefix 로 클래스 앞머리를 바꿔 PDF(yw-)와 앱 안 다이어리(wd-)에 같이 쓴다. */
  function dayCellInner(day, prevTotal, opts) {
    opts = opts || {};
    const P = opts.prefix || 'yw';
    let out = '';
    const list = (day.schedules || []).slice().sort((a, b) => (a.time || '').localeCompare(b.time || ''));
    for (const s of list) {
      out += `<div class="${P}-line">${s.time ? `<b>${esc(s.time)}</b> ` : ''}${esc(s.title)}${s.done ? ' <span class="${P}-done">✓</span>' : ''}</div>`;
    }
    const meals = [['점심', day.meals.lunch], ['저녁', day.meals.dinner]]
      .filter(([, v]) => v).map(([l, v]) => `${l} ${esc(v)}`);
    if (meals.length) out += `<div class="${P}-meal">${meals.join(' · ')}</div>`;
    if (day.meds.note) out += `<div class="${P}-note">${esc(day.meds.note)}</div>`;
    const memo = (day.memo || '').trim();
    if (memo) out += `<div class="${P}-memo">${esc(opts.short ? memo.split('\n')[0].slice(0, 44) : memo)}</div>`;
    if (!opts.skipAccount) out += accountOneLine(day, prevTotal);
    return out;
  }

  /** 월별 메모 1장 — 그 달 캔버스에 놓은 사진·글상자를 놓은 자리 그대로 가로 A4에 찍는다.
      아무것도 놓지 않은 달도 ‘○월 메모 (비어 있음)’ 한 장으로 자리를 지켜 12장을 꼭 맞춘다. */
  async function buildYearMemoPage(year, month, memoRec, legacyRec) {
    const page = document.createElement('div');
    page.className = 'year-page yp-memo';
    page.dataset.page = `memo-${pad(month)}`;
    const rec = memoRec ? normalizeMemo(memoRec, `${year}-${pad(month)}`) : { month: '', items: [], note: '' };
    const items = rec.items.slice().sort((a, b) => (a.z || 1) - (b.z || 1));
    const blocks = [];
    for (const it of items) {
      const geom = `left:${it.x.toFixed(2)}%;top:${it.y.toFixed(2)}%;width:${it.w.toFixed(2)}%;height:${it.h.toFixed(2)}%;z-index:${it.z || 1}`;
      if (it.type === 'photo') {
        const u = await yearMemoPhotoUrl(it.photoId);
        if (u) blocks.push(`<img class="yq-item yq-photo" src="${u}" alt="" style="${geom}">`);
      } else {
        blocks.push(`<div class="yq-item yq-note" style="${geom}">${esc(it.text || '')}</div>`);
      }
    }
    const photos = items.filter(i => i.type === 'photo').length;
    const stage = blocks.length
      ? blocks.join('')
      : `<div class="yq-empty"><b>${month}월 메모</b><span>(비어 있음)</span></div>`;
    const legacyItems = ((legacyRec && legacyRec.items) || []).filter(it => it.amount || it.memo);
    const legacy = legacyItems.length
      ? `<div class="yq-legacy">` + legacyItems.map(it =>
        `<b>${esc(it.title)}</b> ${esc(it.amount || '')}${it.memo ? ' ' + esc(it.memo) : ''}`).join(' · ') + `</div>`
      : '';
    page.innerHTML = `
      ${yearTabs(month, true)}
      <div class="yp-head">
        <span class="yp-brand">${year} 누룽지 다이어리</span>
        <span class="yp-title"><b>${month}</b>월 <em>MEMO</em></span>
        <span class="yp-sub">${rec.note ? esc(rec.note) : (photos ? `사진 ${photos}장` : '자유 배치 메모')}</span>
      </div>
      ${legacy}
      <div class="yq-wrap"><div class="yq-stage">${stage}</div></div>`;
    return page;
  }

  /** 주간 1장 — 왼쪽 위 MEMO + 일~토 7칸 (4열 × 2행) */
  async function buildYearWeekPage(year, week, days, prevMap, photoMaxSide) {
    const page = document.createElement('div');
    page.className = 'year-page yp-week';
    page.dataset.page = `week-${pad(week.no)}`;
    const mon = weekMonthOf(week.start);
    const cells = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(week.start, i);
      const ds = ymd(d);
      const day = days[ds] || emptyDay(ds);
      const isOut = d.getFullYear() !== year;
      const wd = d.getDay();
      // 앱에서 맞춰 둔 사진 자리·크기를 그대로 (같은 백분율 좌표)
      const photos = await photoLayerHtml(day, 'yw', id => yearPhotoUrl(id, photoMaxSide));
      // 말일 칸에는 그 달 ⚡ 전기차 충전 합계를 머리줄에 함께 적는다
      const evSum = isMonthEnd(ds) ? evSumOf(days, d.getFullYear(), d.getMonth() + 1) : null;
      cells.push(`<div class="yw-cell yw-day${isOut ? ' out' : ''}" data-date="${ds}">
          <div class="yw-dhead">
            <span class="yw-ddate">${mmd(d)}</span>
            <span class="yw-dwd${wd === 0 ? ' sun' : (wd === 6 ? ' sat' : '')}">${WD_EN[wd]}</span>
            ${yearHead(day, evSum)}
          </div>
          <div class="yw-dbody yw-ruled${cellDensityClass(day)}">
            <div class="yw-darea">
              <div class="yw-dinner">
                ${dayCellInner(day, prevMap[ds], { skipAccount: true })}
              </div>
              ${photos}
            </div>
            ${accountOneLine(day, prevMap[ds], 'yw-acc-line')}
          </div>
        </div>`);
    }
    page.innerHTML = `
      ${yearTabs(mon)}
      <div class="yw-head">
        <span class="yw-mnum">${mon}</span>
        <span class="yw-name">WEEKLY</span>
        <span class="yw-year">${year}</span>
        <span class="yw-range">${mmd(week.start)} – ${mmd(week.end)} · ${week.no}번째 주</span>
      </div>
      <div class="yw-grid">
        <div class="yw-cell yw-fill">
          <div class="yw-memo-head">MEMO</div>
          <div class="yw-ruled yw-memo-body"></div>
        </div>
        ${cells[0]}${cells[1]}${cells[2]}
        ${cells[3]}${cells[4]}${cells[5]}${cells[6]}
      </div>`;
    return page;
  }

  /** 1년치 인쇄용 페이지를 만든다. 만들어진 장수를 돌려준다.
      순서는 실제 다이어리처럼 달마다 그 달의 주간 장들이 먼저 나오고,
      그 달을 결산하는 ‘○월 메모’ 장이 마지막 장으로 붙는다
      (1월 주간 → 1월 메모 → 2월 주간 → 2월 메모 → … → 12월 주간 → 12월 메모). */
  async function buildYearPrint(year, opts) {
    opts = opts || {};
    const host = $('#yearPrint');
    if (!host) throw new Error('인쇄 영역을 찾지 못했습니다');
    const month = Number(opts.month) || 0;            // 0 이면 1년 전체, 1~12 면 그 달만
    clearYearPrint();
    document.body.classList.add('year-mode');
    host.classList.remove('hidden');
    // 인쇄용 장은 화면에서 숨겨져 있어(getBoundingClientRect = 0) 사진 자리를 잴 수 없다.
    // 만드는 동안만 화면 밖에 펼쳐 두어 실제 칸 크기를 재고, 끝나면 원래대로 돌린다 (v1.3.2)
    const prevStyle = host.getAttribute('style') || '';
    host.style.cssText = 'display:block;position:absolute;left:-20000px;top:0;width:auto;';
    // 한 달만 찍을 때도 그 달 주간 장이 앞뒤 달로 걸치므로 일주일씩 넉넉히 읽는다
    const days = month
      ? await getDaysRange(ymd(addDays(new Date(year, month - 1, 1), -7)),
                           ymd(addDays(new Date(year, month, 0), 7)))
      : await getDaysRange(`${year}-01-01`, `${year}-12-31`);
    const legacyRecs = {};
    (await getAllMonths()).forEach(m => { legacyRecs[m.month] = m; });
    // 전날 대비를 한 줄에 넣기 위해 날짜별 직전 계좌 합계를 미리 계산해 둔다
    const prevMap = {};
    {
      const keys = Object.keys(days).filter(k => accountTotal(days[k]) !== null).sort();
      let last = null;
      for (const k of keys) { prevMap[k] = last; last = accountTotal(days[k]); }
    }
    const weeks = weeksOfYear(year);
    const weeksByMonth = {};
    weeks.forEach(w => {
      const m = weekMonthOf(w.start);
      (weeksByMonth[m] = weeksByMonth[m] || []).push(w);
    });
    const photoMaxSide = month ? PDF_MONTH_PHOTO_MAX : PDF_YEAR_PHOTO_MAX;
    const months = month ? [month] : Array.from({ length: 12 }, (_, i) => i + 1);
    const order = [];
    let weekCount = 0;
    for (const m of months) {
      // 그 달의 주간 장들을 먼저 놓고, 맨 마지막 장에 그 달을 결산하는 ‘○월 메모’를 둔다
      for (const w of (weeksByMonth[m] || [])) {
        const page = await buildYearWeekPage(year, w, days, prevMap, photoMaxSide);
        host.appendChild(page);
        syncPhotoHeights(page);          // 사진을 사진 비율에 맞춰 칸 안에 다시 앉힌다
        watchPhotoLayers(page);
        order.push(`week-${pad(w.no)}`);
        weekCount++;
      }
      const key = `${year}-${pad(m)}`;
      const memoRec = await getMemo(key);          // 없으면 예전 보관함 사진에서 한 번 옮긴다
      host.appendChild(await buildYearMemoPage(year, m, memoRec, legacyRecs[key]));
      order.push(`memo-${pad(m)}`);
    }
    const rule = $('#pageRule');
    if (rule) rule.textContent = '@page{size:A4 landscape;margin:7mm}';  // 가로 인쇄
    host.setAttribute('style', prevStyle);          // 화면 밖 임시 배치를 되돌린다
    return {
      months: months.length, weeks: weekCount, pages: host.children.length,
      order: order, month: month || null
    };
  }

  /** 그 달만 — 주간 장 + ○월 메모 한 장 */
  function buildMonthPrint(year, month) {
    return buildYearPrint(year, { month: Number(month) });
  }

  function setYearPdfNote(year) {
    const note = $('#pdfYearNote');
    if (!note) return;
    const weeks = weeksOfYear(year);
    note.textContent = `${year}년은 주 ${weeks.length}장 + 월별 메모 12장 = ${12 + weeks.length}장입니다 · 가로 A4 · ` +
      `달마다 그 달 주간 장들이 끝난 뒤 마지막 장에 ‘○월 메모’ 결산이 들어갑니다 · 확대해도 글자가 깨지지 않는 벡터 텍스트`;
  }

  async function printYearDiary(year) {
    year = Number(year) || new Date().getFullYear();
    busy(true, `${year}년 다이어리 PDF를 만드는 중…`);
    try {
      closeSettings();
      const r = await buildYearPrint(year);
      busy(true, `${r.pages}장을 인쇄 창으로 넘기는 중…`);
      await new Promise(res => setTimeout(res, 150));   // 레이아웃·사진 디코딩 여유
      const title = `${year}년 누룽지 다이어리 (${r.pages}장)`;
      if (hasBridge && typeof Bridge.saveAsPdfLandscape === 'function') {
        Bridge.saveAsPdfLandscape(title);
      } else if (hasBridge && typeof Bridge.saveAsPdf === 'function') {
        Bridge.saveAsPdf(title);
      } else {
        toast(`${r.pages}장 · 인쇄 창에서 ‘PDF로 저장’을 고르세요`, 3200);
        setTimeout(() => window.print(), 400);
      }
      toast(`${r.pages}장 다이어리 · PDF로 저장 창을 엽니다`, 3400);
      // 인쇄가 끝난 뒤 정리한다(안드로이드는 인쇄가 비동기로 렌더된다)
      setTimeout(clearYearPrint, 600000);
      return r;
    } catch (e) {
      clearYearPrint();
      toast('1년 PDF를 만들지 못했습니다: ' + e.message, 4200);
      return null;
    } finally { busy(false); }
  }

  /** 한 달 다이어리 PDF — 고른 달의 주간 장 + 그 달 ○월 메모 한 장 */
  async function printMonthDiary(year, month) {
    year = Number(year) || new Date().getFullYear();
    month = Math.max(1, Math.min(12, Number(month) || new Date().getMonth() + 1));
    busy(true, `${year}년 ${month}월 다이어리 PDF를 만드는 중…`);
    try {
      closeSettings();
      const r = await buildMonthPrint(year, month);
      busy(true, `${r.pages}장을 인쇄 창으로 넘기는 중…`);
      await new Promise(res => setTimeout(res, 150));
      const title = `${year}년 ${month}월 누룽지 다이어리 (${r.pages}장)`;
      if (hasBridge && typeof Bridge.saveAsPdfLandscape === 'function') {
        Bridge.saveAsPdfLandscape(title);
      } else if (hasBridge && typeof Bridge.saveAsPdf === 'function') {
        Bridge.saveAsPdf(title);
      } else {
        toast(`${r.pages}장 · 인쇄 창에서 ‘PDF로 저장’을 고르세요`, 3200);
        setTimeout(() => window.print(), 400);
      }
      toast(`${year}년 ${month}월 ${r.pages}장 · PDF로 저장 창을 엽니다`, 3400);
      setTimeout(clearYearPrint, 600000);
      return r;
    } catch (e) {
      clearYearPrint();
      toast('한 달 PDF를 만들지 못했습니다: ' + e.message, 4200);
      return null;
    } finally { busy(false); }
  }

  /* ---------------- 백업(JSON) ---------------- */
  async function buildBackup() {
    const days = await getAllDays();
    const out = [];
    for (const d of days) {
      const photos = [];
      for (const p of (d.photos || [])) {
        const rec = await getPhoto(p.id);
        if (!rec) continue;
        photos.push({
          id: rec.id, w: rec.w, h: rec.h, ts: rec.ts, dataUrl: await blobToDataUrlSafe(rec.blob),
          layout: photoLayoutOf(p)          // 날짜 칸 사진 자리·크기 (v1.1.8)
        });
      }
      out.push({
        date: d.date, weather: d.weather || null, temp: d.temp || '', shift: d.shift || null,
        mood: d.mood || '', moods: moodKeysOf(d),          // v1.3.6 — 여러 개(예전 mood 도 함께 담는다)
        memo: d.memo || '', schedules: d.schedules || [], photos,
        evCharge: d.evCharge || '',          // ⚡ 전기차 충전 금액 (v1.2.1)
        meals: d.meals || { breakfast: '', lunch: '', dinner: '', snack: '' },
        meds: d.meds || { done: false, time: '', note: '', morning: false, lunch: false, evening: false },
        shopping: d.shopping || [],
        account: await exportAccount(d),
        updatedAt: d.updatedAt || 0
      });
    }
    return {
      app: 'nurungji-weekly-diary', version: 3, appVersion: APP_VERSION,
      exportedAt: new Date().toISOString(), days: out, months: await exportMonths(), memos: await exportMemos()
    };
  }
  async function exportMonths() {
    const out = [];
    for (const m of await getAllMonths()) {
      const items = [];
      for (const it of m.items) {
        const photos = [];
        for (const p of it.photos) {
          const rec = await getPhoto(p.id);
          if (!rec) continue;
          photos.push({ id: rec.id, w: rec.w, h: rec.h, ts: rec.ts, dataUrl: await blobToDataUrlSafe(rec.blob) });
        }
        items.push({
          id: it.id, key: it.key, title: it.title, custom: !!it.custom,
          amount: it.amount || '', memo: it.memo || '', photos
        });
      }
      out.push({ month: m.month, items, updatedAt: m.updatedAt || 0 });
    }
    return out;
  }
  /** 월별 메모 — 배치(x, y, w, h)와 사진을 함께 내보낸다 */
  async function exportMemos() {
    const out = [];
    for (const m of await getAllMemos()) {
      const items = [];
      for (const it of m.items) {
        const row = { id: it.id, type: it.type, x: it.x, y: it.y, w: it.w, h: it.h, z: it.z || 1 };
        if (it.type === 'note') {
          row.text = it.text || '';
        } else {
          row.ar = it.ar || 0.75;
          row.photoId = it.photoId;
          const p = await getPhoto(it.photoId);
          if (p) {
            row.photo = { id: p.id, w: p.w || 0, h: p.h || 0, ts: p.ts || 0, dataUrl: await blobToDataUrlSafe(p.blob || p.thumb) };
          }
        }
        items.push(row);
      }
      out.push({ month: m.month, note: m.note || '', items, updatedAt: m.updatedAt || 0 });
    }
    return out;
  }
  async function exportAccount(d) {
    const acc = d.account || {};
    const photos = [];
    for (const p of (acc.photos || [])) {
      const rec = await getPhoto(p.id);
      if (!rec) continue;
      photos.push({ id: rec.id, w: rec.w, h: rec.h, ts: rec.ts, dataUrl: await blobToDataUrlSafe(rec.blob) });
    }
    return {
      amount: acc.amount || '', profit: acc.profit || '', pension: acc.pension || '', isa: acc.isa || '',
      amountAuto: !!acc.amountAuto, amountManual: !!acc.amountManual,
      note: acc.note || '', index: acc.index || null, photos
    };
  }
  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }
  /** 사진 한 장을 dataURL 로 — 읽지 못하는 사진(원본 파일이 사라진 경우 등)은 null 로 넘겨
      백업·PDF 전체가 멈추지 않게 한다 (v1.3.4) */
  async function blobToDataUrlSafe(blob) {
    try { return await blobToDataUrl(blob); }
    catch (e) { console.warn('사진을 읽지 못해 건너뜁니다', e && e.message); return null; }
  }
  function dataUrlToBlob(dataUrl) {
    const [head, b64] = dataUrl.split(',');
    const mime = (head.match(/:(.*?);/) || [])[1] || 'image/jpeg';
    return new Blob([b64ToBytes(b64)], { type: mime });
  }
  async function applyBackup(obj, mode) {
    if (!obj || !Array.isArray(obj.days)) throw new Error('백업 파일 형식이 아닙니다');
    let n = 0, photoCount = 0;
    for (const d of obj.days) {
      if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d.date)) continue;
      const merged = mode === 'merge' ? await getDay(d.date) : emptyDay(d.date);
      if (d.weather !== undefined && d.weather !== null) merged.weather = d.weather;
      if (d.temp) merged.temp = d.temp;
      if (d.shift) merged.shift = d.shift;
      if (Array.isArray(d.moods)) {
        const list = d.moods.filter(k => MOOD_KEYS.has(k));
        if (list.length) setMoods(merged, list);
      } else if (typeof d.mood === 'string' && MOOD_KEYS.has(d.mood)) {
        setMoods(merged, [d.mood]);
      }
      if (d.memo) merged.memo = d.memo;
      if (d.evCharge !== undefined && d.evCharge !== null) merged.evCharge = onlyDigits(d.evCharge);   // ⚡ 전기차 충전
      if (d.meals && typeof d.meals === 'object') {
        ['breakfast', 'lunch', 'dinner', 'snack'].forEach(k => { if (d.meals[k]) merged.meals[k] = d.meals[k]; });
      }
      if (d.meds && typeof d.meds === 'object') {
        // 새 형식(done + time)과 예전 형식(아침·점심·저녁) 둘 다 받아들인다.
        const legacy = MED_LEGACY_KEYS.some(k => d.meds[k]);
        if (d.meds.done === true || legacy) {
          merged.meds.done = true;
          if (/^\d{2}:\d{2}$/.test(d.meds.time || '')) merged.meds.time = d.meds.time;
        } else if (d.meds.done === false) {
          merged.meds.done = false;
          merged.meds.time = '';
        }
        if (d.meds.note) merged.meds.note = d.meds.note;
      }
      if (Array.isArray(d.shopping)) {
        const shopSeen = new Set((merged.shopping || []).map(i => i.text));
        merged.shopping = merged.shopping || [];
        for (const it of d.shopping) {
          if (!it || !it.text || shopSeen.has(it.text)) continue;
          shopSeen.add(it.text);
          merged.shopping.push({ id: it.id || newId(), text: it.text, done: !!it.done });
        }
      }
      if (d.account && typeof d.account === 'object') {
        ['amount', 'profit', 'pension', 'isa', 'note'].forEach(k => { if (d.account[k]) merged.account[k] = d.account[k]; });
        ['amountAuto', 'amountManual'].forEach(k => { if (typeof d.account[k] === 'boolean') merged.account[k] = d.account[k]; });
        if (d.account.index && typeof d.account.index === 'object') merged.account.index = d.account.index;
        const accIds = new Set((merged.account.photos || []).map(p => p.id));
        merged.account.photos = merged.account.photos || [];
        for (const p of (d.account.photos || [])) {
          if (!p || !p.dataUrl || accIds.has(p.id)) continue;
          const blob = dataUrlToBlob(p.dataUrl);
          const rec = {
            id: p.id || newId(), day: d.date, cat: 'account', blob, thumb: await makeThumb(blob),
            w: p.w || 0, h: p.h || 0, ts: p.ts || Date.now()
          };
          await putPhoto(rec);
          merged.account.photos.push({ id: rec.id, w: rec.w, h: rec.h, ts: rec.ts });
          accIds.add(rec.id);
          photoCount++;
        }
      }
      const seen = new Set((merged.schedules || []).map(s => (s.time || '') + '|' + s.title));
      merged.schedules = merged.schedules || [];
      for (const s of (d.schedules || [])) {
        const key = (s.time || '') + '|' + s.title;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.schedules.push({ id: s.id || newId(), time: s.time || '', title: s.title || '', done: !!s.done, src: s.src });
      }
      merged.photos = (mode === 'merge' ? (merged.photos || []) : []);
      const haveIds = new Set(merged.photos.map(p => p.id));
      for (const p of (d.photos || [])) {
        const L = photoLayoutOf(p);                       // 백업에 담긴 사진 자리·크기
        const exist = merged.photos.find(x => x.id === p.id);
        if (exist) { if (L && !exist.layout) exist.layout = L; continue; }
        if (!p.dataUrl) continue;
        const blob = dataUrlToBlob(p.dataUrl);
        const rec = {
          id: p.id || newId(), day: d.date, blob, thumb: await makeThumb(blob),
          w: p.w || 0, h: p.h || 0, ts: p.ts || Date.now()
        };
        await putPhoto(rec);
        const row = { id: rec.id, w: rec.w, h: rec.h, ts: rec.ts };
        if (L) row.layout = L;
        merged.photos.push(row);
        haveIds.add(rec.id);
        photoCount++;
      }
      await putDay(merged);
      n++;
    }
    let monthCount = 0;
    for (const m of (obj.months || [])) {
      if (!m || !/^\d{4}-\d{2}$/.test(m.month || '')) continue;
      const cur = await getMonth(m.month);
      for (const it of (m.items || [])) {
        if (!it) continue;
        let dst = cur.items.find(x => it.key && x.key === it.key)
          || cur.items.find(x => it.id && x.id === it.id)
          || cur.items.find(x => x.title === it.title);
        if (!dst) {
          dst = {
            id: it.id || newId(), key: it.key || 'custom', title: it.title || '항목',
            custom: !!it.custom, amount: '', memo: '', photos: []
          };
          cur.items.push(dst);
        }
        if (it.amount) dst.amount = it.amount;
        if (it.memo) dst.memo = it.memo;
        if (it.title && dst.custom) dst.title = it.title;
        const have = new Set(dst.photos.map(p => p.id));
        for (const p of (it.photos || [])) {
          if (!p || !p.dataUrl || have.has(p.id)) continue;
          const blob = dataUrlToBlob(p.dataUrl);
          const rec = {
            id: p.id || newId(), day: m.month, cat: 'month', blob, thumb: await makeThumb(blob),
            w: p.w || 0, h: p.h || 0, ts: p.ts || Date.now()
          };
          await putPhoto(rec);
          dst.photos.push({ id: rec.id, w: rec.w, h: rec.h, ts: rec.ts });
          have.add(rec.id);
          photoCount++;
        }
      }
      await putMonth(cur);
      monthCount++;
    }
    // 월별 메모 캔버스 — 같은 달은 아이디 기준으로 합쳐 두 번 가져와도 겹치지 않는다
    let memoCount = 0;
    for (const m of (obj.memos || [])) {
      if (!m || !/^\d{4}-\d{2}$/.test(m.month || '')) continue;
      const cur = await getMemo(m.month);
      if (typeof m.note === 'string' && m.note) cur.note = m.note;
      for (const it of (m.items || [])) {
        if (!it || (it.type !== 'photo' && it.type !== 'note')) continue;
        if (cur.items.some(x => x.id === it.id)) continue;
        if (it.type === 'note') {
          cur.items.push({
            id: it.id, type: 'note', text: typeof it.text === 'string' ? it.text : '',
            x: it.x, y: it.y, w: it.w, h: it.h, z: it.z || 1
          });
          continue;
        }
        let photoId = it.photoId || '';
        if (it.photo && it.photo.dataUrl) {
          const pid = it.photo.id || it.id;
          if (!(await getPhoto(pid))) {
            const blob = dataUrlToBlob(it.photo.dataUrl);
            await putPhoto({
              id: pid, day: m.month, cat: 'memo', blob, thumb: await makeThumb(blob),
              w: it.photo.w || 0, h: it.photo.h || 0, ts: it.photo.ts || Date.now()
            });
            photoCount++;
          }
          photoId = pid;
        }
        if (!photoId) continue;
        cur.items.push({
          id: it.id, type: 'photo', photoId: photoId, ar: it.ar || 0.75,
          x: it.x, y: it.y, w: it.w, h: it.h, z: it.z || 1
        });
      }
      await putMemo(cur);
      memoCount++;
    }
    return { days: n, photos: photoCount, months: monthCount, memos: memoCount };
  }
  async function makeThumb(blob) {
    try {
      const file = new File([blob], 'x.jpg', { type: blob.type || 'image/jpeg' });
      const { img, url } = await loadImage(file);
      const c = document.createElement('canvas');
      drawTo(c, img, 240);
      URL.revokeObjectURL(url);
      return await canvasBlob(c, 0.7);
    } catch (e) { return blob; }
  }

  async function exportJson() {
    busy(true, '백업 파일을 만드는 중…');
    try {
      const data = await buildBackup();
      const text = JSON.stringify(data);
      const name = `누룽지_위클리다이어리_${todayStr()}.json`;
      if (hasBridge) await saveTextNative(name, text);
      else {
        const blob = new Blob([text], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      }
      settings.lastExportAt = Date.now();
      saveSettings();
      $('#exportInfo').textContent = `내보냄 · ${data.days.length}일 · ${(text.length / 1048576).toFixed(1)}MB · ${new Date().toLocaleString('ko-KR')}`;
      toast('백업 파일을 저장했습니다');
    } catch (e) {
      toast('내보내기 실패: ' + e.message, 4000);
    } finally { busy(false); }
  }
  async function saveTextNative(name, text) {
    const id = 's' + (++netSeq);
    const p = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    Bridge.saveBegin(id, name, 'application/json');
    const bytes = new TextEncoder().encode(text);
    const CHUNK = 280000;
    for (let off = 0; off < bytes.length; off += CHUNK) Bridge.saveChunk(id, bytesToB64(bytes.subarray(off, off + CHUNK)));
    Bridge.saveEnd(id);
    return await p;
  }
  async function importJsonFile() {
    const text = hasBridge ? await pickTextNative('application/json,.json') : await pickTextBrowser('application/json,.json');
    if (text == null) return;
    const obj = readJSON(text);
    if (!obj || !obj.days) { toast('백업 파일을 읽을 수 없습니다', 3500); return; }
    const ok = await confirmDialog('백업 가져오기', `${obj.days.length}일치 기록을 가져옵니다. 같은 날짜의 기록은 합쳐집니다(사진·일정 중복 제외).`);
    if (!ok) return;
    busy(true, '가져오는 중…');
    try {
      const r = await applyBackup(obj, 'merge');
      toast(`${r.days}일 · 사진 ${r.photos}장 · 월별 메모 ${r.memos || 0}달을 가져왔습니다`, 3800);
      await refreshCurrentView();
    } catch (e) { toast('가져오기 실패: ' + e.message, 4000); }
    finally { busy(false); }
  }
  function pickTextBrowser(accept) {
    return new Promise(resolve => {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = accept;
      inp.onchange = () => {
        const f = inp.files && inp.files[0];
        if (!f) return resolve(null);
        const fr = new FileReader();
        fr.onload = () => resolve(fr.result);
        fr.onerror = () => resolve(null);
        fr.readAsText(f);
      };
      inp.click();
    });
  }
  async function pickTextNative(mime) {
    const id = 'p' + (++netSeq);
    const info = await new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    Bridge.pickFile(id, mime);
    const i2 = await info;
    if (!i2.ok) return null;
    const parts = [];
    let off = 0;
    while (off < i2.size) {
      const b64 = Bridge.pickCacheRead(id, off, 240000);
      if (!b64) break;
      const bytes = b64ToBytes(b64);
      parts.push(bytes);
      off += bytes.length;
    }
    Bridge.pickCacheClear(id);
    const total = parts.reduce((n, b) => n + b.length, 0);
    const all = new Uint8Array(total);
    let o = 0;
    for (const b of parts) { all.set(b, o); o += b.length; }
    return new TextDecoder().decode(all);
  }
  async function refreshCurrentView() {
    if (state.view === 'week') return renderWeek();
    if (state.view === 'memo') return renderMemo();
    state.dayData = await getDay(state.day);
    return renderDay();
  }

  /* ---------------- 구글 인증 (원터치 + 예전 방식) ---------------- */
  /** 캘린더 요청에 쓸 키 — 원터치로 연결했으면 네이티브 계정, 아니면 예전 클라이언트 ID */
  function calKey() { return settings.googleNative ? NATIVE_KEY : (settings.calClientId || ''); }
  /** 드라이브 요청에 쓸 키 */
  function driveKey() { return settings.googleNative ? NATIVE_KEY : (settings.driveClientId || ''); }

  function shortScopes(list) {
    const names = {
      openid: '계정 확인',
      [SCOPE_EMAIL]: '이메일',
      [SCOPE_CAL]: '캘린더 읽기',
      [SCOPE_DRIVE]: '드라이브 파일',
      [SCOPE_DRIVE_READ]: '드라이브 읽기'
    };
    return (list || []).map(s => names[s] || String(s).split('/').pop()).join(' · ');
  }

  /** 설정 화면의 구글 연결 카드·버튼 상태를 다시 그린다. */
  function paintGoogle() {
    const card = $('#googleCard');
    if (!card) return;
    const on = !!settings.googleNative;
    card.classList.toggle('on', on);
    $('#googleState').textContent = on ? '연결됨' : '연결 안 됨';
    $('#googleEmail').textContent = on
      ? (settings.googleEmail || '연결된 구글 계정')
      : (hasBridge ? '폰에 로그인된 구글 계정을 골라 승인만 하면 됩니다.' : '앱(APK)에서만 연결할 수 있습니다 · 지금은 미리보기');
    const btn = $('#googleConnect');
    if (btn) btn.textContent = on ? '계정 변경' : '연결';
    const sc = $('#googleScopes');
    if (sc) sc.textContent = '허용 권한 · ' + (on ? (shortScopes(settings.googleScopes) || '캘린더 읽기 · 드라이브 파일') : '캘린더 읽기 · 드라이브 파일(백업)');
    const off = $('#googleDisconnect');
    if (off) off.disabled = !on && !settings.calClientId && !settings.driveClientId;
  }

  /** 네이티브 저장소의 연결 상태를 읽어 화면에 반영한다. */
  async function refreshGoogleState() {
    if (hasBridge && Bridge.googleState) {
      let st = null;
      try { st = readJSON(Bridge.googleState()); } catch (e) { st = null; }
      if (st && typeof st === 'object') {
        settings.googleNative = !!st.connected;
        settings.googleEmail = st.email || '';
        settings.googleExpiresAt = st.expiresAt || 0;
        settings.googleScopes = st.scopes || [];
        saveSettings();
      }
    }
    paintGoogle();
  }

  /** 원터치 연결 — 폰에 로그인된 계정을 고르고 권한만 승인하면 끝. */
  async function googleConnectNative() {
    if (!hasBridge || !Bridge.googleSignIn) {
      toast('구글 연결은 앱(APK)에서만 동작합니다. 미리보기에서는 .ics·파일 백업을 쓰세요.', 4200);
      return false;
    }
    let ok = false;
    busy(true, '구글 계정을 고르는 중…');
    try {
      const res = await bridgeCall(id => Bridge.googleSignIn(id, NATIVE_SCOPES.join(' ')));
      if (res && res.ok) {
        settings.googleNative = true;
        settings.googleEmail = res.email || '';
        settings.googleExpiresAt = res.expiresAt || 0;
        settings.googleScopes = res.scopes || [];
        saveSettings();
        paintGoogle();
        updateSyncLabels();
        toast('구글 연결 완료' + (res.email ? ' · ' + res.email : ''), 3500);
        ok = true;
      } else {
        toast('연결 실패: ' + ((res && res.error) || '알 수 없는 오류'), 5200);
      }
    } catch (e) {
      toast('연결 실패: ' + e.message, 4500);
    } finally { busy(false); }
    // 연결 직후 이번 주 캘린더를 바로 가져온다
    if (ok) { try { await syncCalendar(1); } catch (e) { /* 동기화 실패는 toast 로 이미 안내됨 */ } }
    return ok;
  }

  async function googleDisconnectAll() {
    const ok = await confirmDialog('구글 연결 해제', '앱에 저장된 구글 토큰을 지웁니다. 기록·사진·일정은 그대로 남습니다.');
    if (!ok) return;
    try {
      if (hasBridge && Bridge.googleSignOut) Bridge.googleSignOut();
      if (hasBridge && Bridge.googleDisconnect) {
        if (settings.driveClientId) Bridge.googleDisconnect(settings.driveClientId);
        if (settings.calClientId) Bridge.googleDisconnect(settings.calClientId);
      }
    } catch (e) { /* 무시 */ }
    settings.googleNative = false;
    settings.googleEmail = '';
    settings.googleExpiresAt = 0;
    settings.googleScopes = [];
    saveSettings();
    paintGoogle();
    updateSyncLabels();
    toast('구글 연결을 해제했습니다');
  }

  /** 요청 전에 토큰이 살아 있는지 확인한다(만료됐으면 조용히 다시 받아 온다). */
  async function ensureGoogle(key, scope, label) {
    if (!key) {
      openSettings();
      toast('먼저 구글 계정을 연결해 주세요', 3200);
      return false;
    }
    if (key === NATIVE_KEY) {
      if (!hasBridge) return false;
      if ((settings.googleExpiresAt || 0) - Date.now() > 120000) return true;
      try {
        const res = await bridgeCall(id => Bridge.googleToken(id));
        if (res && res.ok) {
          settings.googleExpiresAt = res.expiresAt || 0;
          settings.googleEmail = res.email || settings.googleEmail;
          saveSettings();
          paintGoogle();
          return true;
        }
        toast('구글 연결을 다시 확인해 주세요: ' + ((res && res.error) || ''), 4200);
        return false;
      } catch (e) {
        toast('구글 연결 확인 실패: ' + e.message, 4000);
        return false;
      }
    }
    if (!(await googleConnected(key))) return await googleConnect(key, scope, label);
    return true;
  }

  async function googleConnect(clientId, scope, label) {
    if (!clientId) { toast('클라이언트 ID를 먼저 입력하세요'); return false; }
    if (!hasBridge) {
      toast('구글 연결은 앱(APK)에서만 동작합니다. 미리보기에서는 .ics·파일 백업을 이용하세요.', 4200);
      return false;
    }
    busy(true, '구글 로그인 창을 여는 중…');
    try {
      const res = await bridgeCall(id => Bridge.googleConnect(id, clientId, settings.clientSecret || '', scope));
      if (res && res.ok) { toast(label + ' 연결 완료'); return true; }
      toast('연결 실패: ' + ((res && res.error) || '알 수 없는 오류'), 4500);
      return false;
    } catch (e) {
      toast('연결 실패: ' + e.message, 4500);
      return false;
    } finally { busy(false); }
  }
  async function googleConnected(clientId) {
    if (clientId === NATIVE_KEY) return !!settings.googleNative;
    if (!clientId) return false;
    if (!hasBridge) return !!memTokens[clientId];
    try { return !!(await Promise.resolve(Bridge.googleConnected(clientId))); } catch (e) { return false; }
  }

  /* ---------------- 구글 캘린더 ---------------- */
  /** 일정·메모가 많은 날 — 주간 칸 안 간격·줄 간격·글자를 자동으로 살짝 좁힌다 (v1.2.3)
      일정 3개 이상이거나 적은 줄 수가 6줄을 넘으면 dense1, 5개·9줄을 넘으면 dense2. */
  function cellDensityClass(day) {
    if (!day) return '';
    const sched = (day.schedules || []).length;
    const memo = String(day.memo || '').trim();
    const memoTxt = memo.replace(/\n/g, '');
    const memoLines = memo ? Math.max(memo.split('\n').length, Math.ceil(memoTxt.length / 20)) : 0;
    const extras = ((day.meds && day.meds.note) ? 1 : 0)
      + ((day.meals && (day.meals.lunch || day.meals.dinner)) ? 1 : 0);
    const lines = sched + memoLines + extras;
    // v1.3.0 — 일정 4개 이상이거나 8줄을 넘을 때만 그 칸만 살짝 좁힌다
    if (sched >= 6 || lines >= 12) return ' dense2';
    if (sched >= 4 || lines >= 8) return ' dense1';
    return '';
  }

  function shiftFromTitle(title) {
    const t = String(title || '');
    if (/휴일\s*근무|공휴일\s*근무|holiday\s*work/i.test(t)) return 'holiday';   // v1.2.3 먼저 본다
    if (/오후\s*반차|반차\s*\(?\s*오후/.test(t)) return 'halfpm';
    if (/휴무|비번|쉬는날|휴일|\bOFF\b/i.test(t)) return 'off';
    if (/병가|조퇴/.test(t)) return 'sick';                  // 예전 기록 호환
    if (/휴가|연차|반차|월차|vacation/i.test(t)) return 'vacation';
    if (/야간|나이트|심야|night/i.test(t)) return 'night';   // 예전 기록 호환
    if (/오전|아침|주간|데이|morning|\bAM\b/i.test(t)) return 'morning';
    if (/오후|저녁|이브닝|evening|\bPM\b/i.test(t)) return 'afternoon';
    return null;
  }
  function newId() { return 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  async function syncCalendar(rangeWeeks) {
    const key = calKey();
    if (!(await ensureGoogle(key, SCOPE_CAL, '구글 캘린더'))) return;
    busy(true, '캘린더에서 일정을 가져오는 중…');
    try {
      const from = addDays(state.weekStart, -7);
      const to = addDays(state.weekStart, 7 * (rangeWeeks || 1) + 7);
      const url = 'https://www.googleapis.com/calendar/v3/calendars/primary/events' +
        '?singleEvents=true&orderBy=startTime&maxResults=250' +
        '&timeMin=' + encodeURIComponent(new Date(from.getFullYear(), from.getMonth(), from.getDate(), 0, 0, 0).toISOString()) +
        '&timeMax=' + encodeURIComponent(new Date(to.getFullYear(), to.getMonth(), to.getDate(), 23, 59, 59).toISOString());
      const res = await netRequest(key, 'GET', url, {});
      if (res.status !== 200) throw new Error('HTTP ' + res.status + ' ' + (res.body || '').slice(0, 160));
      const data = readJSON(res.body) || {};
      const items = data.items || [];
      const byDate = {};
      for (const ev of items) {
        if (ev.status === 'cancelled') continue;
        const st = ev.start || {};
        const title = ev.summary || '(제목 없음)';
        let dateStr, time = '';
        if (st.date) dateStr = st.date;
        else if (st.dateTime) {
          const dt = new Date(st.dateTime);
          dateStr = ymd(dt);
          time = pad(dt.getHours()) + ':' + pad(dt.getMinutes());
        } else continue;
        (byDate[dateStr] = byDate[dateStr] || []).push({ gid: ev.id, title, time });
      }
      let added = 0, shiftSet = 0;
      for (const dateStr of Object.keys(byDate)) {
        const day = await getDay(dateStr);
        const seen = new Set(day.schedules.map(s => (s.time || '') + '|' + s.title));
        const gseen = new Set(day.schedules.filter(s => s.gid).map(s => s.gid));
        for (const ev of byDate[dateStr]) {
          if (gseen.has(ev.gid)) continue;
          const key = ev.time + '|' + ev.title;
          if (seen.has(key)) continue;
          seen.add(key); gseen.add(ev.gid);
          day.schedules.push({ id: newId(), time: ev.time, title: ev.title, done: false, src: 'google', gid: ev.gid });
          added++;
        }
        if (!day.shift) {
          for (const ev of byDate[dateStr]) {
            const s = shiftFromTitle(ev.title);
            if (s) { day.shift = s; shiftSet++; break; }
          }
        }
        if (added || shiftSet) await putDay(day);
      }
      settings.lastSyncAt = Date.now();
      saveSettings();
      updateSyncLabels();
      toast(`캘린더 동기화 완료 · 일정 ${added}개 추가, 근무조 ${shiftSet}일 반영`, 4000);
      await refreshCurrentView();
    } catch (e) {
      toast('동기화 실패: ' + e.message, 4500);
    } finally { busy(false); }
  }

  /* ---------------- .ics 가져오기 ---------------- */
  function unfoldICS(text) {
    const raw = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const out = [];
    for (const line of raw) {
      if (/^[ \t]/.test(line) && out.length) out[out.length - 1] += line.slice(1);
      else out.push(line);
    }
    return out;
  }
  function decodeICSText(v) {
    return v
      .replace(/\\n/gi, ' ').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\')
      .replace(/=\?UTF-8\?B\?([^?]+)\?=/gi, (m, b64) => {
        try { return new TextDecoder().decode(b64ToBytes(b64)); } catch (e) { return m; }
      });
  }
  function icsDateTime(raw) {
    const m = String(raw).match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
    if (!m) return null;
    const [, y, mo, d, hh, mi, ss, z] = m;
    if (hh === undefined) return { date: `${y}-${mo}-${d}`, time: '' };
    if (z) {
      const dt = new Date(Date.UTC(+y, +mo - 1, +d, +hh, +mi, +(ss || 0)));
      return { date: ymd(dt), time: pad(dt.getHours()) + ':' + pad(dt.getMinutes()) };
    }
    return { date: `${y}-${mo}-${d}`, time: `${hh}:${mi}` };
  }
  function parseICS(text) {
    const lines = unfoldICS(text);
    const events = [];
    let cur = null;
    for (const line of lines) {
      const up = line.trim().toUpperCase();
      if (up === 'BEGIN:VEVENT') { cur = {}; continue; }
      if (up === 'END:VEVENT') { if (cur) events.push(cur); cur = null; continue; }
      if (!cur) continue;
      const idx = line.indexOf(':');
      if (idx < 0) continue;
      const head = line.slice(0, idx);
      const val = line.slice(idx + 1);
      const key = head.split(';')[0].toUpperCase();
      if (key === 'SUMMARY') cur.summary = decodeICSText(val);
      else if (key === 'DTSTART') cur.start = icsDateTime(val);
      else if (key === 'DTEND') cur.end = icsDateTime(val);
      else if (key === 'LOCATION') cur.location = decodeICSText(val);
      else if (key === 'UID') cur.uid = val;
    }
    return events.filter(e => e.start && e.summary);
  }
  async function importICS(text) {
    const events = parseICS(text);
    if (!events.length) { toast('.ics 파일에서 일정을 찾지 못했습니다', 3500); return; }
    const byDate = {};
    for (const ev of events) (byDate[ev.start.date] = byDate[ev.start.date] || []).push(ev);
    const ok = await confirmDialog('.ics 가져오기', `${events.length}개 일정(${Object.keys(byDate).length}일)을 가져옵니다. 같은 날짜 기록에 일정을 더하고, 근무조가 비어 있으면 제목에서 자동으로 채웁니다.`);
    if (!ok) return;
    busy(true, '일정을 정리하는 중…');
    try {
      let added = 0, shiftSet = 0;
      for (const dateStr of Object.keys(byDate)) {
        const day = await getDay(dateStr);
        const seen = new Set(day.schedules.map(s => (s.time || '') + '|' + s.title));
        for (const ev of byDate[dateStr]) {
          const title = ev.summary.trim();
          const key = ev.start.time + '|' + title;
          if (seen.has(key)) continue;
          seen.add(key);
          day.schedules.push({ id: newId(), time: ev.start.time, title, done: false, src: 'ics' });
          added++;
        }
        if (!day.shift) {
          for (const ev of byDate[dateStr]) {
            const s = shiftFromTitle(ev.summary);
            if (s) { day.shift = s; shiftSet++; break; }
          }
        }
        await putDay(day);
      }
      toast(`.ics 가져오기 완료 · 일정 ${added}개, 근무조 ${shiftSet}일`, 4000);
      $('#icsState').textContent = `마지막 가져오기 · ${new Date().toLocaleString('ko-KR')} · 일정 ${added}개`;
      await refreshCurrentView();
    } catch (e) { toast('가져오기 실패: ' + e.message, 4000); }
    finally { busy(false); }
  }

  /* ---------------- 구글 드라이브 백업 ---------------- */
  async function driveBackup() {
    const key = driveKey();
    if (!(await ensureGoogle(key, SCOPE_DRIVE, '구글 드라이브'))) return;
    busy(true, '드라이브로 백업하는 중…');
    try {
      const data = await buildBackup();
      const json = JSON.stringify(data);
      const q = encodeURIComponent(`name = '${BACKUP_NAME}' and trashed = false`);
      const listUrl = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime,size)&pageSize=10&orderBy=modifiedTime desc`;
      const lr = await netRequest(key, 'GET', listUrl, {});
      if (lr.status !== 200) throw new Error('목록 조회 실패 HTTP ' + lr.status);
      const found = (readJSON(lr.body) || {}).files || [];
      const boundary = 'nurungji' + Date.now().toString(36);
      let url, bodyText, method;
      if (found.length) {
        // 이미 백업 파일이 있으면 덮어쓴다 — 드라이브 v3 는 files.update(PATCH) 만 받는다 (v1.3.8)
        url = `https://www.googleapis.com/upload/drive/v3/files/${found[0].id}?uploadType=multipart&fields=id,name,modifiedTime,size`;
        bodyText = multipart(boundary, null, json, 'application/json');
        method = 'PATCH';
      } else {
        url = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size';
        bodyText = multipart(boundary, { name: BACKUP_NAME, mimeType: 'application/json' }, json, 'application/json');
        method = 'POST';
      }
      const res = await netUpload(key, url, { 'Content-Type': 'multipart/related; boundary=' + boundary }, bodyText, method);
      if (res.status !== 200 && res.status !== 201) throw new Error('업로드 실패 HTTP ' + res.status + ' ' + (res.body || '').slice(0, 200));
      settings.lastBackupAt = Date.now();
      saveSettings();
      updateSyncLabels();
      const kb = (json.length / 1024).toFixed(0);
      $('#driveState').textContent = `마지막 백업 · ${new Date().toLocaleString('ko-KR')} · ${data.days.length}일 · ${kb}KB`;
      toast(`드라이브 백업 완료 (${data.days.length}일, ${kb}KB)`, 3500);
    } catch (e) {
      toast('드라이브 백업 실패: ' + e.message, 4500);
    } finally { busy(false); }
  }
  function multipart(boundary, meta, content, contentType) {
    let s = '';
    if (meta) {
      s += `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`;
    }
    s += `--${boundary}\r\nContent-Type: ${contentType}; charset=UTF-8\r\n\r\n${content}\r\n--${boundary}--`;
    return s;
  }
  async function driveRestore() {
    const key = driveKey();
    if (!(await ensureGoogle(key, SCOPE_DRIVE, '구글 드라이브'))) return;
    busy(true, '드라이브에서 백업을 찾는 중…');
    try {
      const q = encodeURIComponent(`name = '${BACKUP_NAME}' and trashed = false`);
      const listUrl = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime,size)&pageSize=10&orderBy=modifiedTime desc`;
      const lr = await netRequest(key, 'GET', listUrl, {});
      if (lr.status !== 200) throw new Error('목록 조회 실패 HTTP ' + lr.status);
      const files = (readJSON(lr.body) || {}).files || [];
      if (!files.length) { toast('드라이브에 백업 파일이 없습니다'); busy(false); return; }
      const f = files[0];
      const ok = await confirmDialog('드라이브에서 복원', `${f.name} (${new Date(f.modifiedTime).toLocaleString('ko-KR')}, ${(f.size / 1024).toFixed(0)}KB) 을 가져옵니다. 같은 날짜 기록은 합쳐집니다.`);
      if (!ok) { busy(false); return; }
      busy(true, '백업을 내려받는 중…');
      const res = await netDownloadText(key, `https://www.googleapis.com/drive/v3/files/${f.id}?alt=media`, {});
      if (res.status !== 200) throw new Error('다운로드 실패 HTTP ' + res.status);
      const obj = readJSON(res.body);
      if (!obj || !obj.days) throw new Error('백업 파일 형식이 아닙니다');
      busy(true, '복원하는 중…');
      const r = await applyBackup(obj, 'merge');
      toast(`복원 완료 · ${r.days}일 · 사진 ${r.photos}장 · 월별 메모 ${r.memos || 0}달`, 4000);
      await refreshCurrentView();
    } catch (e) {
      toast('복원 실패: ' + e.message, 4500);
    } finally { busy(false); }
  }

  /* ---------------- 설정 창 ---------------- */
  async function fillYearOptions() {
    const sel = $('#pdfYear');
    if (!sel) return;
    const now = new Date();
    let current = now.getFullYear();
    if (state.view === 'memo') current = memoYearMonth(state.memoMonth).year;
    else if (state.view === 'day' && state.day) current = parseYmd(state.day).getFullYear();
    else if (state.view === 'week' && state.weekStart) current = state.weekStart.getFullYear();
    const years = new Set([current, now.getFullYear(), current - 1, current + 1]);
    (await getAllDays()).forEach(d => { const y = Number(String(d.date).slice(0, 4)); if (y) years.add(y); });
    const list = Array.from(years).filter(y => y > 1990 && y < 2100).sort();
    sel.innerHTML = list.map(y => `<option value="${y}"${y === current ? ' selected' : ''}>${y}년</option>`).join('');
    setYearPdfNote(Number(sel.value) || current);
    fillMonthOptions(list, current);
  }
  /** 한 달 PDF — 연도·달 고르기 */
  function fillMonthOptions(years, currentYear) {
    const ys = $('#pdfMonthYear');
    const ms = $('#pdfMonth');
    if (!ys || !ms) return;
    ys.innerHTML = years.map(y => `<option value="${y}"${y === currentYear ? ' selected' : ''}>${y}년</option>`).join('');
    const pick = state.pdfMonth || currentMonthOfView();
    state.pdfMonth = pick;
    ms.innerHTML = Array.from({ length: 12 }, (_, i) => i + 1)
      .map(m => `<option value="${m}"${m === pick ? ' selected' : ''}>${m}월</option>`).join('');
    paintMonthPdfNote();
  }
  /** 지금 보고 있는 화면이 가리키는 달 */
  function currentMonthOfView() {
    if (state.view === 'memo') return memoYearMonth(state.memoMonth).month;
    if (state.view === 'week' && state.weekStart) return addDays(state.weekStart, 4).getMonth() + 1;
    if (state.view === 'day' && state.day) return parseYmd(state.day).getMonth() + 1;
    return new Date().getMonth() + 1;
  }
  function monthPdfPair() {
    const y = Number(($('#pdfMonthYear') || {}).value) || new Date().getFullYear();
    const m = Number(($('#pdfMonth') || {}).value) || new Date().getMonth() + 1;
    return { year: y, month: m };
  }
  function paintMonthPdfNote() {
    const note = $('#pdfMonthNote');
    if (!note) return;
    const pair = monthPdfPair();
    const weeks = weeksOfYear(pair.year).filter(w => weekMonthOf(w.start) === pair.month);
    note.textContent = `${pair.year}년 ${pair.month}월은 주간 ${weeks.length}장 + ${pair.month}월 메모 1장 = ` +
      `${weeks.length + 1}장입니다 · 가로 A4 · 사진은 종이 다이어리에서 맞춘 자리·크기 그대로`;
  }
  function openSettings() {
    $('#calClientId').value = settings.calClientId || '';
    $('#driveClientId').value = settings.driveClientId || '';
    $('#clientSecret').value = settings.clientSecret || '';
    $('#settingsModal').classList.remove('hidden');
    paintGoogle();
    updateSyncLabels();
    paintAccMode();
    refreshGoogleState();
    fillYearOptions().catch(() => { /* 목록을 채우지 못해도 창은 열린다 */ });
  }
  function closeSettings() { $('#settingsModal').classList.add('hidden'); }
  function paintAccMode() {
    const mode = settings.accountMode || 'auto';
    $$('#accModeSeg .seg-btn').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
    const note = $('#accModeNote');
    if (note) {
      note.textContent = mode === 'off'
        ? '계좌 현황 칸을 모든 날에서 숨겼습니다. 적어 둔 내용은 그대로 저장되어 있습니다.'
        : mode === 'always'
          ? '주말·공휴일에도 계좌 현황 칸을 항상 보입니다.'
          : '평일 장 열리는 날에만 보입니다. 주말·공휴일·휴장일에는 자동으로 숨겨집니다.';
    }
    const todayState = marketState(todayStr(), null);
    if (note && mode === 'auto') {
      note.textContent += ` (오늘: ${todayState.open ? '장 열리는 날' : todayState.reason})`;
    }
  }
  async function updateSyncLabels() {
    const on = !!settings.googleNative;
    const who = settings.googleEmail || '구글 계정';
    $('#driveState').textContent = settings.lastBackupAt
      ? `마지막 백업 · ${new Date(settings.lastBackupAt).toLocaleString('ko-KR')}`
      : (on ? `${who} · 아직 백업한 적 없음`
        : (hasBridge ? '연결 안 됨 · 위에서 구글 계정을 연결하세요' : '미리보기 모드에서는 파일 백업만 지원'));
    $('#calState').textContent = settings.lastSyncAt
      ? `마지막 동기화 · ${new Date(settings.lastSyncAt).toLocaleString('ko-KR')}`
      : (on ? `${who} · 캘린더 동기화 준비됨`
        : (hasBridge ? '연결 안 됨' : '미리보기 모드에서는 .ics 가져오기를 이용하세요'));
    $('#exportInfo').textContent = settings.lastExportAt
      ? `마지막 파일 백업 · ${new Date(settings.lastExportAt).toLocaleString('ko-KR')}`
      : '아직 내보낸 적 없음';
    $('#appInfo').textContent = `버전 ${APP_VERSION} · ${hasBridge ? 'Android 앱' : '웹 미리보기'} · 기록은 기기 안 IndexedDB에만 저장됩니다`;
  }

  /* ---------------- 이벤트 연결 ---------------- */
  function bind() {
    $('#navPrev').addEventListener('click', navPrev);
    $('#navNext').addEventListener('click', navNext);
    $('#todayBtn').addEventListener('click', goToday);
    // 종이 다이어리 — 어느 화면에서든 주간 탭의 굿노트형 다이어리 보기로 바로
    $('#diaryBtn').addEventListener('click', async () => {
      state.weekMode = 'diary';
      state.diaryPage = 'week';        // 종이 다이어리 버튼은 늘 주간 장부터
      paintWeekMode();
      await setView('week', { silent: state.view === 'week' });
      const sc = $('#wdScroll');
      if (sc) sc.scrollTop = 0;
      toast('종이 다이어리 보기 · ' + weekTitleOf(state.weekStart), 2600);
    });
    // PDF 저장은 [백업] 화면 안에서 한다 (상단 버튼은 종이 다이어리로 바뀌었다)
    $('#pdfHere').addEventListener('click', () => { closeSettings(); setTimeout(savePdf, 250); });
    $('#pdfYear').addEventListener('change', () => setYearPdfNote(Number($('#pdfYear').value)));
    $('#pdfYearBtn').addEventListener('click', () => printYearDiary(Number($('#pdfYear').value)));
    $('#pdfMonthBtn').addEventListener('click', () => {
      const pair = monthPdfPair();
      state.pdfMonth = pair.month;
      printMonthDiary(pair.year, pair.month);
    });
    ['#pdfMonthYear', '#pdfMonth'].forEach(id => {
      const el = $(id);
      if (el) el.addEventListener('change', () => {
        const p = monthPdfPair();
        state.pdfMonth = p.month;
        paintMonthPdfNote();
      });
    });
    $('#settingsBtn').addEventListener('click', openSettings);
    /* 🔍 내용 검색 (v1.3.1) — 상단 검색 버튼으로 시트를 열고, 글자를 칠 때마다 찾는다 */
    $('#searchBtn').addEventListener('click', openSearch);
    const searchInputEl = $('#searchInput');
    let searchTimer = 0;
    searchInputEl.addEventListener('input', () => {
      searchState.q = searchInputEl.value;
      syncSearchClear();
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { runSearch(); }, 160);
    });
    searchInputEl.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); clearTimeout(searchTimer); runSearch(); }
    });
    $('#searchClear').addEventListener('click', () => {
      searchInputEl.value = '';
      searchState.q = '';
      syncSearchClear();
      runSearch();
      try { searchInputEl.focus(); } catch (e) { /* 무시 */ }
    });
    $$('#searchScope .seg-btn').forEach(b => b.addEventListener('click', () => {
      searchState.scope = b.dataset.scope || 'all';
      $$('#searchScope .seg-btn').forEach(x => {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-selected', x === b ? 'true' : 'false');
      });
      runSearch();
    }));
    $('#searchModal').addEventListener('click', e => { if (e.target.id === 'searchModal') closeSearch(); });
    $('#searchYear').addEventListener('change', () => {
      searchState.year = $('#searchYear').value || String(viewYear());
      runSearch();
    });
    // 주간 보기 방식 — 다이어리 보기(기본) ↔ 목록 보기
    $$('#weekModeSeg .seg-btn').forEach(b => b.addEventListener('click', async () => {
      const mode = b.dataset.weekmode === 'list' ? 'list' : 'diary';
      if (state.weekMode === mode) return;
      state.weekMode = mode;
      paintWeekMode();
      if (state.view === 'week') await setView('week', { silent: true });
    }));
    $('#wzIn').addEventListener('click', () => stepWeekZoom(1));
    $('#wzOut').addEventListener('click', () => stepWeekZoom(-1));
    // 사진 배치 — 토글·크기 버튼
    $('#wzPhoto').addEventListener('click', async () => {
      if (!(state.view === 'week' && state.weekMode === 'diary')) {
        state.weekMode = 'diary';
        paintWeekMode();
        await setView('week', { silent: true });
      }
      setPhotoMode(!state.photoMode);
    });
    $('#wpbSmall').addEventListener('click', () => scaleSelectedPhoto('small'));
    $('#wpbNormal').addEventListener('click', () => scaleSelectedPhoto('normal'));
    $('#wpbLarge').addEventListener('click', () => scaleSelectedPhoto('large'));
    $('#wpbMinus').addEventListener('click', () => scaleSelectedPhoto('minus'));
    $('#wpbPlus').addEventListener('click', () => scaleSelectedPhoto('plus'));
    $('#wpbReset').addEventListener('click', () => resetSelectedPhoto());
    $('#wpbFront').addEventListener('click', bringSelectedPhotoFront);
    $('#wpbDone').addEventListener('click', () => setPhotoMode(false));
    // 사진 자르기 — 종이 다이어리·월별 메모·전체화면 어디서든
    $('#wpbCrop').addEventListener('click', async () => {
      const cur = selectedPhoto();
      if (!cur) { toast('먼저 사진을 눌러 선택하세요', 2400); return; }
      await openCropModal(cur.pid);
    });
    $('#mmCrop').addEventListener('click', async () => {
      const it = selectedMemoItem();
      if (!it || it.type !== 'photo') { toast('사진을 눌러 선택하세요', 2400); return; }
      await openCropModal(it.photoId);
    });
    $('#lbCrop').addEventListener('click', async e => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      const p = state.lightbox.list[state.lightbox.idx];
      if (p) await openCropModal(p.id);
    });
    // 크게 보기 확대 단추 — ＋ － 1:1 맞춤 (v1.3.3). 두 손가락·더블탭·휠도 같이 받는다
    {
      const zbtn = (id, fn) => {
        const b = $(id);
        if (b) b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); fn(); });
      };
      zbtn('#lbZoomIn', () => lbZoomTo(lb.s * 1.5));
      zbtn('#lbZoomOut', () => lbZoomTo(lb.s / 1.5));
      zbtn('#lbZoomOne', () => lbZoomTo(lb.one));
      zbtn('#lbZoomFit', () => { lb.s = 1; lb.x = 0; lb.y = 0; lbApply(); });
      bindLightboxZoom();
    }
    // 창 크기·회전이 바뀌면 크게 보기의 기준 크기를 다시 잡는다
    window.addEventListener('resize', () => {
      const el = $('#lightbox');
      if (el && !el.classList.contains('hidden')) { lbMeasure(); lbReset(); }
    });
    $$('#cropRatios .mini-btn[data-ratio]').forEach(b => b.addEventListener('click', () => cropSetRatio(b.dataset.ratio)));
    $('#cropReset').addEventListener('click', () => cropResetBox());
    $('#cropApply').addEventListener('click', () => { applyCrop(); });
    bindCropDrag();
    // 날짜 칸 사진 — 배치 모드에서만 끌기·크기 조절을 받는다 (다시 그려도 살아 있게 위임)
    const wdPageEl = $('#wdPage');
    if (wdPageEl) {
      wdPageEl.addEventListener('pointerdown', ev => {
        if (!state.photoMode) return;
        // ○월 메모 장 사진 (v1.2.1) — 같은 규칙: 먼저 선택, 선택된 사진만 이동·크기 조절
        const memoPh = ev.target.closest ? ev.target.closest('#wmsStage .wms-item.wms-photo') : null;
        if (memoPh) { diaryMemoPointerDown(ev, memoPh); return; }
        const ph = ev.target.closest ? ev.target.closest('.wd-ph') : null;
        if (!ph) return;
        const onHandle = !!(ev.target.closest && ev.target.closest('.wd-ph-handle'));
        photoDragStart(ev, ph, onHandle ? 'resize' : 'move');
      });
      // v1.3.3 — 사진 배치가 꺼져 있을 때 사진을 톡/클릭하면 크게 보기(라이트박스)가 열린다.
      // 날짜 칸(일간으로 이동)보다 먼저 받아야 하므로 capture 단계에서 가로챈다.
      wdPageEl.addEventListener('click', ev => {
        if (state.photoMode) return;
        const t = ev.target;
        if (!t || !t.closest) return;
        const memoPh = t.closest('#wmsStage .wms-item.wms-photo');
        if (memoPh) {
          ev.preventDefault(); ev.stopPropagation();
          const rec = diaryMemoRec();
          if (!rec) return;
          const item = diaryMemoItem(memoPh.dataset.id);
          if (item) openDiaryMemoLightbox(rec, item);
          return;
        }
        const ph = t.closest('.wd-ph');
        if (!ph) return;
        ev.preventDefault(); ev.stopPropagation();
        const day = state.weekDays ? state.weekDays[ph.dataset.date] : null;
        const list = (day && day.photos) || [];
        if (!list.length) return;
        openLightbox(list, Math.max(0, list.findIndex(x => x.id === ph.dataset.pid)), 'day');
      }, true);
    }
    bindWeekPinch();
    paintWeekMode();
    $$('#accModeSeg .seg-btn').forEach(b => b.addEventListener('click', () => {
      settings.accountMode = b.dataset.mode;
      saveSettings();
      paintAccMode();
      if (state.view === 'day' && state.dayData) renderAccount(state.dayData);
    }));
    // v1.2.3 — 상단 캘린더·백업 버튼은 없어졌다. 캘린더 동기화는 설정 안의 버튼(#calSync)에서 실행한다.
    $('#googleConnect').addEventListener('click', googleConnectNative);
    $('#googleDisconnect').addEventListener('click', googleDisconnectAll);
    $('#googleAddRead').addEventListener('click', async () => {
      if (!settings.googleNative) { toast('먼저 구글 계정을 연결해 주세요', 3200); return; }
      busy(true, '드라이브 읽기 권한을 확인하는 중…');
      try {
        const res = await bridgeCall(id => Bridge.googleSignIn(id, SCOPE_DRIVE_READ));
        if (res && res.ok) {
          settings.googleScopes = res.scopes || settings.googleScopes;
          settings.googleExpiresAt = res.expiresAt || settings.googleExpiresAt;
          saveSettings();
          paintGoogle();
          toast('드라이브 읽기 권한을 추가했습니다', 3200);
        } else {
          toast('권한을 추가하지 못했습니다: ' + ((res && res.error) || ''), 5200);
        }
      } catch (e) {
        toast('권한 요청 실패: ' + e.message, 4500);
      } finally { busy(false); }
    });
    $$('.tab').forEach(b => b.addEventListener('click', () => {
      const v = b.dataset.view;
      if (v === 'day') openDay(state.day || todayStr());
      else setView(v);
    }));

    /* -------- 월별 메모 툴바 -------- */
    // v1.2.3 — 월별 메모 사진은 원본 화질로 받는다(네이티브 미리 축소 없음)
    $('#memoAddPhoto').addEventListener('click', () => { setPhotoPickMode('memo'); $('#memoPhotoInput').click(); });
    $('#memoPhotoInput').addEventListener('change', async e => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      setPhotoPickMode('daily');            // 다음 사진 선택은 다시 일반(1080px)으로
      await addMemoPhotos(files);
    });
    $('#memoAddNote').addEventListener('click', addMemoNote);
    $('#memoZoom').addEventListener('click', toggleMemoZoom);
    // v1.2.2 — 월별 메모 ‘사진 배치’ 토글 · 완료
    $('#memoPhotoMode').addEventListener('click', () => setMemoPhotoMode(!state.memo.photoMode));
    $('#mmDone').addEventListener('click', () => setMemoPhotoMode(false));
    $('#mmSizeDown').addEventListener('click', () => scaleSelectedMemoItem(1 / 1.12));
    $('#mmSizeUp').addEventListener('click', () => scaleSelectedMemoItem(1.12));
    const mmEditBtn = $('#mmEdit');
    if (mmEditBtn) mmEditBtn.addEventListener('click', () => {
      const it = selectedMemoItem();
      if (!it || it.type !== 'note') { toast('글상자를 눌러 선택하세요', 2400); return; }
      focusNoteText(it);
    });
    $('#mmFront').addEventListener('click', bringSelectedMemoFront);
    $('#mmDelete').addEventListener('click', deleteSelectedMemoItem);
    $('#memoLineInput').addEventListener('input', () => {
      const rec = state.memo.rec;
      if (!rec) return;
      rec.note = $('#memoLineInput').value;
      scheduleMemoSave();
    });
    const memoCanvasEl = $('#memoCanvas');
    if (memoCanvasEl) memoCanvasEl.addEventListener('pointerdown', e => {
      if (!state.memo.photoMode) return;      // 종이 보기에서는 선택 해제도 받지 않는다 (v1.2.2)
      if (e.target === memoCanvasEl || (e.target.classList && e.target.classList.contains('memo-empty'))) selectMemoItem(null);
    });
    // v1.3.3 — 사진 배치가 꺼져 있을 때 사진을 톡/클릭하면 크게 보기
    if (memoCanvasEl) memoCanvasEl.addEventListener('click', e => {
      if (state.memo.photoMode) return;
      const t = e.target;
      if (!t || !t.closest) return;
      const el = t.closest('.mm-item.mm-photo');
      if (!el) return;
      e.preventDefault(); e.stopPropagation();
      const rec = state.memo.rec;
      const item = rec && rec.items.find(i => i.id === el.dataset.id);
      if (item && item.type === 'photo') openMemoLightbox(item);
    }, true);

    const weatherBtn = $('#weatherFetch');
    if (weatherBtn) weatherBtn.addEventListener('click', async () => {
      const day = dayForEdit();
      if (!day) { toast('먼저 날짜를 열어 주세요'); return; }
      await fillWeatherForDay(day);
    });

    const temp = $('#tempInput');
    let tempTimer = null;
    temp.addEventListener('input', () => {
      const day = dayForEdit();
      if (!day) return;
      const value = temp.value.trim();
      cancelDayEdit(tempTimer);
      tempTimer = deferDayEdit(async () => {
        day.temp = value;
        await putDay(day);
        if (state.dayData === day) $('#tempState').textContent = '저장됨';
      }, 500);
    });

    const memo = $('#memoInput');
    let memoTimer = null;
    memo.addEventListener('input', () => {
      const day = dayForEdit();
      if (!day) return;
      const value = memo.value;
      $('#memoState').textContent = '저장 중…';
      cancelDayEdit(memoTimer);
      memoTimer = deferDayEdit(async () => {
        day.memo = value;
        await putDay(day);
        if (state.dayData === day) $('#memoState').textContent = '자동 저장 · 방금';
        memo.style.height = 'auto';
        memo.style.height = Math.max(150, memo.scrollHeight + 4) + 'px';
      }, 400);
    });

    $('#addSchedule').addEventListener('click', () => {
      const ed = $('#scheduleEditor');
      ed.classList.toggle('hidden');
      if (!ed.classList.contains('hidden')) { $('#schTime').value = ''; $('#schTitle').value = ''; $('#schTitle').focus(); }
    });
    $('#schCancel').addEventListener('click', () => $('#scheduleEditor').classList.add('hidden'));
    $('#schSave').addEventListener('click', async () => {
      const day = dayForEdit();
      if (!day) return;
      const t = $('#schTime').value;
      const title = $('#schTitle').value.trim();
      if (!title) { toast('일정 이름을 적어 주세요'); return; }
      day.schedules.push({ id: newId(), time: t, title, done: false, src: 'local' });
      await putDay(day);
      $('#scheduleEditor').classList.add('hidden');
      renderDay();
    });

    // 약 복용: 하루 1회 체크 → 누른 시각을 바로 기록, 다시 누르면 해제(시간 초기화)
    $('#medToggle').addEventListener('click', async () => {
      const day = dayForEdit();
      if (!day) return;
      const m = day.meds;
      if (m.done) { m.done = false; m.time = ''; }
      else { m.done = true; m.time = nowHM(); toast(`처방약 복용 ${m.time} 기록`); }
      await putDay(day);
      renderMeds(day);
    });
    $('#medTime').addEventListener('change', async () => {
      const day = dayForEdit();
      if (!day) return;
      const m = day.meds;
      const raw = $('#medTime').value.trim();
      if (!raw) {
        m.done = false; m.time = '';
        await putDay(day);
        renderMeds(day);
        return;
      }
      const hm = normalizeHM(raw);
      if (hm === null) {
        toast('시간은 HH:MM 형식으로 적어 주세요 (예: 08:59)');
        $('#medTime').value = m.time || '';
        return;
      }
      m.done = true; m.time = hm;
      await putDay(day);
      renderMeds(day);
    });

    const medNote = $('#medNote');
    let medTimer = null;
    medNote.addEventListener('input', () => {
      const day = dayForEdit();
      if (!day) return;
      const value = medNote.value.trim();
      cancelDayEdit(medTimer);
      medTimer = deferDayEdit(async () => {
        day.meds.note = value;
        await putDay(day);
      }, 500);
    });

    $('#addPhoto').addEventListener('click', () => { setPhotoPickMode('daily'); $('#photoInput').click(); });
    // ⚡ 전기차 충전 금액 — 숫자만 남기고 콤마 자동 포맷 · 넣는 즉시 그 달 누적을 다시 센다
    const evInput = $('#evCharge');
    let evTimer = null;
    evInput.addEventListener('input', () => {
      const formatted = fmtThousands(onlyDigits(evInput.value).slice(0, 12));
      if (formatted !== evInput.value) evInput.value = formatted;
      const day = dayForEdit();
      if (!day) return;
      day.evCharge = onlyDigits(evInput.value);
      cancelDayEdit(evTimer);
      paintEvMonth(day).catch(() => { /* 다음 입력에서 다시 센다 */ });
      evTimer = deferDayEdit(async () => {
        await putDay(day);
        if (state.dayData === day) await paintEvMonth(day);
      }, 450);
    });
    $('#evClear').addEventListener('click', async () => {
      const day = dayForEdit();
      if (!day) return;
      day.evCharge = '';
      evInput.value = '';
      await putDay(day);
      await paintEvMonth(day);
      toast('이 날 충전 금액을 지웠습니다', 2000);
    });
    $('#photoInput').addEventListener('change', async e => {
      const day = dayForEdit();
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (!files.length || !day) return;
      busy(true, `사진 ${files.length}장 저장 중…`);
      try {
        let added = 0;
        for (const f of files) {
          if (!/^image\//.test(f.type)) continue;
          const meta = await importPhotoFile(f, day.date, 'day');
          day.photos.push(meta);
          added++;
        }
        await putDay(day);
        revokeAll();
        if (state.dayData === day) await renderPhotoGrid(day);
        toast(`사진 ${added}장을 추가했습니다`);
      } catch (err) { toast('사진 저장 실패: ' + err.message, 4000); }
      finally { busy(false); }
    });

    // 계좌 현황 — 총 자산 칸은 직접 고쳐 쓸 수 있고, 고친 뒤에는 그 값을 유지한다
    {
      let t = null;
      $('#accAmount').addEventListener('input', e => {
        const day = dayForEdit();
        if (!day) return;
        const value = e.target.value.trim();
        cancelDayEdit(t);
        t = deferDayEdit(async () => {
          day.account.amount = value;
          const typed = amountNum(value);
          if (typed === null) { day.account.amountManual = false; day.account.amountAuto = false; }
          else {
            // 퇴직연금 + ISA 합계와 같은 값이면 자동 합산 그대로, 다르면 직접 입력으로 본다
            const sum = bothFilled(day) ? amountNum(day.account.pension) + amountNum(day.account.isa) : null;
            day.account.amountManual = !(sum !== null && sum === typed);
            day.account.amountAuto = !day.account.amountManual && sum !== null;
          }
          await putDay(day);
          if (state.dayData === day) {
            paintAccAuto(day);
            await renderAccDelta(day);
          }
        }, 500);
      });
    }
    {
      let t = null;
      $('#accNote').addEventListener('input', e => {
        const day = dayForEdit();
        if (!day) return;
        const value = e.target.value.trim();
        cancelDayEdit(t);
        t = deferDayEdit(async () => {
          day.account.note = value;
          await putDay(day);
        }, 500);
      });
    }
    // 합산 버튼 — 퇴직연금 + ISA 로 총 자산을 바로 맞춘다
    $('#accSumBtn').addEventListener('click', async () => {
      const day = dayForEdit();
      if (!day) return;
      if (!bothFilled(day)) { toast('퇴직연금과 ISA 두 칸을 모두 적어 주세요', 3200); return; }
      await applyAutoSum(day, { force: true });
      await refreshAccountFields(day);
      toast('총 자산을 ' + wonText(accountTotal(day)) + ' 로 합산했습니다', 3000);
    });
    // 퇴직연금 · ISA: 숫자만 남기고 콤마 자동 포맷 + 저장 후 전날 대비 재계산 + 두 칸이 채워지면 자동 합산
    const bindMoney = (sel, key) => {
      const el = $(sel);
      let t = null;
      el.addEventListener('input', () => {
        const formatted = fmtThousands(onlyDigits(el.value).slice(0, 15));
        if (formatted !== el.value) el.value = formatted;
        const day = dayForEdit();
        if (!day) return;
        const value = el.value;
        cancelDayEdit(t);
        t = deferDayEdit(async () => {
          day.account[key] = value;
          await applyAutoSum(day, { force: true });     // 두 칸이 채워지면 총 자산에 자동 합산
          await putDay(day);
          if (state.dayData === day) await refreshAccountFields(day);
        }, 450);
      });
    };
    bindMoney('#accPension', 'pension');
    bindMoney('#accIsa', 'isa');
    $('#idxFetch').addEventListener('click', fetchIndexes);
    $('#idxManual').addEventListener('click', () => {
      const ed = $('#idxEdit');
      if (ed.classList.contains('hidden')) openIndexEditor();
      else ed.classList.add('hidden');
    });
    $('#idxSave').addEventListener('click', saveManualIndex);
    $('#accPatchPull').addEventListener('click', pullAccountPatch);
    $('#addAccPhoto').addEventListener('click', () => { setPhotoPickMode('daily'); $('#accPhotoInput').click(); });
    // 퇴직연금 · ISA 칸의 📷 — 그 칸 전용으로 캡처를 올리고 읽은 금액을 그 칸에 바로 넣는다
    const pickAimFile = aim => {
      const inp = $('#accAimInput');
      inp.dataset.aim = aim;
      inp.value = '';
      setPhotoPickMode('daily');
      inp.click();
    };
    $('#accShotPension').addEventListener('click', e => { e.preventDefault(); pickAimFile('pension'); });
    $('#accShotIsa').addEventListener('click', e => { e.preventDefault(); pickAimFile('isa'); });
    $('#accAimInput').addEventListener('change', async e => {
      const aim = e.target.dataset.aim;
      const file = (e.target.files || [])[0];
      e.target.value = '';
      const day = dayForEdit();
      if (!file || !day || !aim) return;
      busy(true, `${AIM_LABEL[aim]} 캡처를 읽는 중…`);
      try {
        const meta = await importPhotoFile(file, day.date, 'account');
        meta.aim = aim;
        day.account.photos.push(meta);
        await putDay(day);
        revokeAll();
        if (state.dayData === day) await renderAccPhotos(day);
        if (!OCR_READY) { toast('금액 자동 인식은 앱(APK)에서 동작합니다 · 직접 입력해 주세요', 3600); return; }
        const res = await ocrPhoto(meta);
        if (!res || !res.ok) throw new Error((res && res.error) || '금액을 읽지 못했습니다');
        const r = await applyOcrResult(day, res, { aim });
        if (r.filled && r.filled.length) toast(`${AIM_LABEL[aim]} 칸에 ${r.filled[0]} 을 넣었습니다`, 4200);
        else toast('캡처에서 금액을 찾지 못했습니다 · 직접 입력해 주세요', 3600);
      } catch (err) {
        toast('캡처 읽기 실패: ' + err.message, 4200);
      } finally { busy(false); }
    });

    $('#accPhotoInput').addEventListener('change', async e => {
      const day = dayForEdit();
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (!files.length || !day) return;
      busy(true, `계좌 캡처 ${files.length}장 저장 중…`);
      const metas = [];
      try {
        for (const f of files) {
          if (!/^image\//.test(f.type)) continue;
          const meta = await importPhotoFile(f, day.date, 'account');
          day.account.photos.push(meta);
          metas.push(meta);
        }
        await putDay(day);
        revokeAll();
        if (state.dayData === day) await renderAccPhotos(day);
        toast(`계좌 캡처 ${metas.length}장을 추가했습니다`);
      } catch (err) { toast('저장 실패: ' + err.message, 4000); }
      finally { busy(false); }
      // 사진을 올린 뒤 앱에서 글자를 읽어 금액을 채운다(빈 칸만)
      if (metas.length) await readAmountsFromCaptures(metas, day);
    });

    $('#accOcrRun').addEventListener('click', async () => {
      const day = dayForEdit();
      if (!day) return;
      if (!OCR_READY) { toast('금액 자동 인식은 앱(APK)에서 동작합니다', 3200); return; }
      const list = (day.account.photos || []);
      if (!list.length) { toast('계좌 캡처를 먼저 첨부해 주세요', 3000); return; }
      const ok = await readAmountsFromCaptures(list.slice(-2), day);
      if (!ok) toast('새로 채울 금액을 찾지 못했습니다 · 이미 적은 칸은 그대로 둡니다', 3800);
    });

    $('#lbPrev').addEventListener('click', async () => {
      state.lightbox.idx = (state.lightbox.idx - 1 + state.lightbox.list.length) % state.lightbox.list.length;
      await paintLightbox();
    });
    $('#lbNext').addEventListener('click', async () => {
      state.lightbox.idx = (state.lightbox.idx + 1) % state.lightbox.list.length;
      await paintLightbox();
    });
    // 🗑 휴지통 — 한 번 누르면 바로 지우고 전체화면을 닫은 뒤 그 화면을 즉시 다시 그린다
    $('#lbDelete').addEventListener('click', async e => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      const p = state.lightbox.list[state.lightbox.idx];
      if (!p) return;
      const cat = state.lightbox.cat || 'day';
      closeLightbox();                         // 먼저 닫고 — 빠져나온 뒤에 지워지는 일이 없도록
      if (cat === 'memo') {
        const rec = state.memo.rec;
        const item = rec && rec.items.find(i => i.photoId === p.id);
        if (item) await deleteMemoPhoto(item);
        return;
      }
      if (cat === 'diaryMemo') {
        const rec = diaryMemoRec();
        const item = rec && (rec.items || []).find(i => i.photoId === p.id);
        if (item) await deleteDiaryMemoPhoto(item);
        return;
      }
      if (cat === 'account') { await deleteAccPhoto(p.id); return; }
      await deleteDayPhoto(p.id);
    });

    $('#dayDelete').addEventListener('click', async () => {
      const ok = await confirmDialog('이 날 기록 지우기', '메모·일정·사진을 포함해 이 날의 기록을 모두 지웁니다.');
      if (!ok) return;
      await deleteDay(state.dayData.date);
      toast('기록을 지웠습니다');
      await setView(state.prevView === 'day' ? 'week' : state.prevView, { silent: true });
    });

    $$('[data-close]').forEach(b => b.addEventListener('click', () => {
      $('#' + b.dataset.close).classList.add('hidden');
    }));
    $('#settingsModal').addEventListener('click', e => { if (e.target.id === 'settingsModal') closeSettings(); });
    $('#lightbox').addEventListener('click', e => {
      const t = e.target;
      if (!t || !t.id) return;
      if (t.id !== 'lightbox' && t.id !== 'lbStage' && t.id !== 'lbView') return;
      if (lbHitImage(e)) return;              // 사진을 톡한 것 — 닫지 않는다
      if (lbMovedRecently()) return;          // 확대해 끌던 손가락이 만든 click — 창을 닫지 않는다
      closeLightbox();
    });

    $('#calClientId').addEventListener('input', e => { settings.calClientId = e.target.value.trim(); saveSettings(); });
    $('#clientSecret').addEventListener('input', e => { settings.clientSecret = e.target.value.trim(); saveSettings(); });    $('#driveClientId').addEventListener('input', e => { settings.driveClientId = e.target.value.trim(); saveSettings(); });
    $('#calConnect').addEventListener('click', () => googleConnect(settings.calClientId, SCOPE_CAL, '구글 캘린더'));
    $('#calSync').addEventListener('click', () => syncCalendar(1));
    $('#calSyncMonth').addEventListener('click', () => syncCalendar(4));
    $('#driveConnect').addEventListener('click', () => googleConnect(settings.driveClientId, SCOPE_DRIVE, '구글 드라이브'));
    $('#driveBackup').addEventListener('click', driveBackup);
    $('#driveRestore').addEventListener('click', driveRestore);
    $('#exportJson').addEventListener('click', exportJson);
    $('#importJson').addEventListener('click', importJsonFile);
    $('#icsImport').addEventListener('click', () => $('#icsInput').click());
    $('#icsInput').addEventListener('change', async e => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      const text = await f.text();
      await importICS(text);
    });
    $('#wipeAll').addEventListener('click', async () => {
      const ok = await confirmDialog('모든 기록 삭제', '이 기기에 저장된 모든 날짜 기록과 사진을 지웁니다. 드라이브 백업이 있으면 나중에 복원할 수 있습니다.');
      if (!ok) return;
      const d = await db();
      await new Promise((res, rej) => {
        const t = d.transaction(['days', 'photos', 'months'], 'readwrite');
        t.objectStore('days').clear();
        t.objectStore('photos').clear();
        t.objectStore('months').clear();
        t.oncomplete = res;
        t.onerror = () => rej(t.error);
      });
      closeSettings();
      await refreshCurrentView();
      toast('모든 기록을 지웠습니다');
    });

    window.NurungjiApp = {
      // 네이티브가 고른 사진을 줄이는 동안 (v1.1.9) — 잠깐이지만 무엇을 하는지 보여 준다
      photoPrep(on, n) {
        if (on) {
          state.photoPrep = true;
          busy(true, (Number(n) > 1 ? `사진 ${n}장` : '사진') + ' 준비 중…');
        } else {
          state.photoPrep = false;
          const t = $('#busyText') ? $('#busyText').textContent || '' : '';
          if (t.indexOf('준비 중') >= 0) busy(false);   // 이미 저장 안내로 바뀌었으면 그대로 둔다
        }
      },
      handleBack() {
        // 글자를 고치는 중이면 먼저 입력을 끝낸다 (뒤로 가기로 화면이 튀지 않게)
        const ae = document.activeElement;
        if (ae && ae.isContentEditable) { ae.blur(); return true; }
        if ($('#searchModal') && !$('#searchModal').classList.contains('hidden')) { closeSearch(); return true; }
        if (!$('#lightbox').classList.contains('hidden')) { closeLightbox(); return true; }
        if (!$('#confirmModal').classList.contains('hidden')) { $('#confirmModal').classList.add('hidden'); return true; }
        if (!$('#settingsModal').classList.contains('hidden')) { closeSettings(); return true; }
        if (state.view === 'day') { setView(state.prevView === 'day' ? 'week' : state.prevView); return true; }
        if (state.view === 'memo') { setView('week'); return true; }
        return false;
      }
    };
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape') window.NurungjiApp.handleBack();
    });
  }

  /* ---------------- 네이티브 콜백 ---------------- */
  window.NurungjiNet = {
    onResult(id, status, body) {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (status < 0) p.reject(new Error(body || '네트워크 오류'));
      else p.resolve({ status: Number(status), body: body || '' });
    },
    onDownloaded(id, status, size) {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (status < 0) p.reject(new Error('다운로드 실패'));
      else p.resolve({ status: Number(status), size: Number(size) });
    }
  };
  window.NurungjiFile = {
    onSave(id, ok, detail) {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (ok) p.resolve({ ok: true, detail });
      else p.reject(new Error(detail || '저장 취소'));
    },
    onPick(id, ok, name, size) {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (ok) p.resolve({ ok: true, name, size: Number(size) });
      else p.reject(new Error('파일 선택 취소'));
    }
  };
  window.NurungjiOAuth = {
    onResult(json) {
      const data = typeof json === 'string' ? readJSON(json) : json;
      const p = pending.get(data && data.id);
      if (!p) return;
      pending.delete(data.id);
      if (data.ok) p.resolve({ ok: true, scope: data.scope, email: data.email, scopes: data.scopes, expiresAt: data.expiresAt });
      else p.reject(new Error(data.error || '연결 취소'));
    },
    onToken(id, json) {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      const data = typeof json === 'string' ? readJSON(json) : json;
      if (data && data.ok) p.resolve(data);
      else p.reject(new Error((data && data.error) || '구글 연결 확인 실패'));
    }
  };
  window.NurungjiOcr = {
    onResult(id, json) {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      const data = typeof json === 'string' ? readJSON(json) : json;
      if (!data) p.reject(new Error('인식 결과를 읽지 못했습니다'));
      else if (data.ok) p.resolve(data);
      else p.reject(new Error(data.error || '금액을 읽지 못했습니다'));
    }
  };

  /* ---------------- 시작 ---------------- */
  // 미리보기(브라우저)에서만 열리는 점검용 창구 — 드라이브 패치 병합을 자동 점검에 쓴다.
  if (!hasBridge) window.NurungjiTest = {
    applyAccountPatch,
    fetchIndexes,
    applyRealtimeIndex,
    pickIndexForDate,
    parseSiseRows,
    indexDateOf,
    applyOcrResult,
    paintOcrState,
    buildYearPrint,
    clearYearPrint,
    weeksOfYear,
    printYearDiary,
    buildMonthPrint,
    printMonthDiary,
    buildBackup,
    applyBackup,
    openCropModal,
    applyCrop,
    closeCropModal,
    cropDebug: () => (cropState ? {
      pid: cropState.pid, nw: cropState.nw, nh: cropState.nh, ratio: cropState.ratio,
      box: Object.assign({}, cropState.box),
      stage: $('#cropStage') ? { w: $('#cropStage').clientWidth, h: $('#cropStage').clientHeight } : null
    } : null),
    photoMeta: async pid => { const r = await getPhoto(pid); return r ? { w: r.w, h: r.h, size: r.blob ? r.blob.size : 0, type: r.blob ? r.blob.type : '' } : null; },
    photoPickMode: () => photoPickMode,
    setPhotoPickMode,
    setPhotoMode,
    setMemoPhotoMode,
    syncPhotoHeights,
    memoSelect: id => selectMemoItem(id || null),
    // 미리보기·점검용: 크게 보기(라이트박스) 상태 — 열림·배율·사진 원본 크기 (v1.3.3)
    lightboxDebug: () => ({
      open: !$('#lightbox').classList.contains('hidden'),
      cat: state.lightbox.cat || '', count: state.lightbox.list.length, idx: state.lightbox.idx,
      s: lb.s, x: lb.x, y: lb.y, one: lb.one,
      nat: { w: lb.natW, h: lb.natH }, fit: { w: lb.fitW, h: lb.fitH },
      label: $('#lbZoomVal') ? $('#lbZoomVal').textContent : '',
      transform: $('#lbImg') ? $('#lbImg').style.transform : ''
    }),
    openLightboxForTest: async (list, idx, cat) => { await openLightbox(list, idx, cat); },
    // 미리보기 점검용: 크게 보기의 배율·자리를 바로 정한다 (사진 위 글자를 보여 줄 때)
    lbSet: (s, x, y) => {
      if (typeof s === 'number') lb.s = s;
      if (typeof x === 'number') lb.x = x;
      if (typeof y === 'number') lb.y = y;
      lbApply();
      return { s: lb.s, x: lb.x, y: lb.y, one: lb.one };
    },
    goDiaryMemo: async (year, month) => { await goDiaryMemo(year, month); },
    // 미리보기 점검용: 다이어리 보기의 ○월 메모 장 상태(선택·배치)를 그대로 돌려준다
    diaryMemoDebug: () => ({
      page: state.diaryPage, month: state.diaryMemo ? state.diaryMemo.month : '',
      photoMode: state.photoMode, sel: state.photoSel,
      elCount: $$('#wmsStage .wms-item').length,
      items: diaryMemoRec() ? (diaryMemoRec().items || []).map(i => ({
        id: i.id, type: i.type, photoId: i.photoId || '', x: i.x, y: i.y, w: i.w, h: i.h, z: i.z || 1
      })) : []
    }),
    // 미리보기 점검용: 어떤 날의 전기차 충전 월 합계 (앱이 화면에 쓰는 값과 같다)
    evMonthSum: async (year, month) => await evMonthSum(year, month),
    savePhotoLayout,
    // 미리보기 점검용: 사진 자리를 바로 잡고 다시 그린다 (확대 상태 드래그 1:1 검사에 쓴다)
    setPhotoLayout: async (date, pid, layout) => {
      await savePhotoLayout(date, pid, layout);
      if (state.view === 'week' && state.weekMode === 'diary') await renderWeekDiary();
    },
    photoDebug: () => ({
      mode: state.photoMode,
      sel: state.photoSel,
      cells: $$('#wdPage .wd-ph').length,
      items: $$('#wdPage .wd-ph').map(el => {
        const b = el.getBoundingClientRect();
        return { date: el.dataset.date, pid: el.dataset.pid, free: el.classList.contains('ph-free'),
                 sel: el.classList.contains('sel'), w: Math.round(b.width), h: Math.round(b.height) };
      }),
      days: state.weekDays ? Object.keys(state.weekDays).reduce((o, k) => {
        o[k] = (state.weekDays[k].photos || []).map(p => ({ id: p.id, layout: p.layout || null }));
        return o;
      }, {}) : {}
    }),
    getDay,
    putDay,
    getMemo,
    getAllMemos,
    putMemo,
    renderMemo,
    getPhoto,
    // 미리보기 점검용: 지금 열린 달 메모의 상태와 배치를 그대로 돌려준다
    memoDebug: () => ({
      view: state.view, month: state.memoMonth, sel: state.memo.sel, photoMode: state.memo.photoMode,
      rec: state.memo.rec ? {
        month: state.memo.rec.month, note: state.memo.rec.note || '',
        items: state.memo.rec.items.map(i => ({
          id: i.id, type: i.type, photoId: i.photoId || '', x: i.x, y: i.y, w: i.w, h: i.h, z: i.z || 1, text: i.text || ''
        }))
      } : null
    }),
    // 미리보기 점검용: 특정 날짜의 실시간 응답을 그 날짜 칸에 적용해 본다
    applyIndexToDay: async (date, payload) => {
      const day = await getDay(date);
      if (state.view === 'day' && state.day === date) { state.dayData = day; await renderDay(); }
      return await applyRealtimeIndex(day, payload);
    },
    // 미리보기 점검용: 앱의 OCR 콜백과 똑같은 applyOcrResult 를 날짜에 적용한다
    applyOcrToDay: async (date, res, opts) => {
      const day = await getDay(date);
      const out = await applyOcrResult(day, res, opts);
      if (state.view === 'day' && state.day === date) {
        state.dayData = await getDay(date);
        await renderDay();
      }
      return out;
    },
    goDay: async date => { await openDay(date); },
    // 미리보기 점검용: 기분(이모티콘) 여러 개를 한 번에 저장한다 (v1.3.6)
    setMoodsToDay: async (date, keys) => {
      const d = await getDay(date);
      setMoods(d, keys || []);
      await putDay(d);
      if (state.view === 'day' && state.day === date) { state.dayData = await getDay(date); await renderDay(); }
      return { moods: d.moods, mood: d.mood };
    },
    // 미리보기·점검용: 내용 검색 (v1.3.1)
    openSearch,
    closeSearch,
    search: async q => { await runSearch(typeof q === 'string' ? q : searchState.q); return searchDebug(); },
    jumpFromSearch,
    searchDebug: () => ({
      q: searchState.q, scope: searchState.scope, year: searchState.year,
      groups: $$('#searchResults .sr-group').length,
      rows: $$('#searchResults .sr-row').length,
      meta: $('#searchMeta') ? $('#searchMeta').textContent : '',
      yearOptions: $$('#searchYear option').map(o => o.value),
      yearValue: $('#searchYear') ? $('#searchYear').value : '',
      marks: $$('#searchResults .sr-text mark').length,
      first: $$('#searchResults .sr-row').slice(0, 4).map(r => r.textContent.replace(/\s+/g, ' ').trim())
    }),
    goWeek: async mode => {
      state.weekMode = mode === 'list' ? 'list' : 'diary';
      paintWeekMode();
      await setView('week', { silent: true });
    },
    // 미리보기 점검용: 그 날짜가 속한 주를 종이 다이어리 보기로 (날짜를 옮기지 않고 주만 맞춘다)
    goWeekOf: async dateStr => {
      if (dateStr) state.weekStart = startOfWeek(parseYmd(dateStr));
      state.weekMode = 'diary';
      state.diaryPage = 'week';
      paintWeekMode();
      await setView('week', { silent: true });
    },
    weekDebug: () => ({
      mode: state.weekMode, zoom: state.weekZoom, view: state.view,
      page: state.diaryPage, diaryMonth: state.diaryMonth,
      hasMemoStage: !!$('#wmsStage'), photoMode: state.photoMode,
      hasGrid: !!$('#wdPage .wd-grid'),
      cells: $$('#wdPage .wd-cell').length,
      days: $$('#wdPage .wd-day').length,
      paperW: $('#wdPage') ? Math.round($('#wdPage').getBoundingClientRect().width / (state.weekZoom || 1)) : 0,
      wide: isWideLayout(),
      moods: $$('#wdPage .wd-mood').length
    }),
    debugState: () => ({ day: state.day, dataDate: state.dayData && state.dayData.date, view: state.view }),
    // 미리보기 점검용: 일간 메모 칸과 종이 메모 칸의 ‘한 줄 글자 폭(em)’을 재어 견준다 (v1.3.5)
    memoFit: () => {
      const t = $('#memoInput');
      const out = { paperEm: PAPER_MEMO_EM };
      if (t) {
        const cs = getComputedStyle(t);
        const fs = parseFloat(cs.fontSize);
        const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
        out.input = { font: +fs.toFixed(2), lh: +parseFloat(cs.lineHeight).toFixed(2),
                      room: t.clientWidth - pad, em: +((t.clientWidth - pad) / fs).toFixed(2),
                      wb: cs.wordBreak, ow: cs.overflowWrap, ls: cs.letterSpacing };
      }
      const paper = document.querySelector('.yw-memo') || document.querySelector('.wd-memo');
      if (paper) {
        const cs2 = getComputedStyle(paper);
        const pfs = parseFloat(cs2.fontSize);
        out.paper = { font: +pfs.toFixed(2), room: paper.clientWidth,
                      em: +(paper.clientWidth / pfs).toFixed(2), wb: cs2.wordBreak, ow: cs2.overflowWrap };
      }
      return out;
    },
    fitMemoInput
  };

  async function init() {
    bind();
    await refreshGoogleState();
    await updateSyncLabels();
    await setView('week', { silent: true });
  }
  init().catch(e => {
    console.error(e);
    document.body.insertAdjacentHTML('beforeend',
      `<div style="padding:16px;color:#B4482F">앱 초기화 오류: ${esc(e.message)}</div>`);
  });
})();
