/**
 * ============================================================
 *  七〇二怪談2027 運営ボード  API（Google Apps Script） - Code.gs
 * ------------------------------------------------------------
 *  画面は GitHub Pages（index.html / app.js / config.js）。
 *  このスクリプトはデータ用の API で、画面から doPost で呼ばれる。
 *    リクエスト： {"fn":"関数名","args":[...],"view":"閲覧用の合言葉"}
 *    レスポンス： JSON（失敗時は {"ok":false,"code":"...","message":"..."}）
 *
 *  閲覧（閲覧用の合言葉を知っている人）
 *    getBoardData ........ 全シートを読み、JSON文字列で返す（60秒キャッシュ）
 *  リーダー（合言葉でログイン）
 *    login / logout ...... チームの合言葉 → 6時間有効のログイン
 *    saveRecord .......... タスク・予定・お知らせの追加／編集
 *    setStatus ........... 状態だけを変更（完了にする 等）
 *    analyzeMinutes ...... 議事録を1行ずつ読み、チームごとの候補に自動で振り分け
 *    registerFromMinutes . 確認した候補をタスク／予定として登録
 *  スプレッドシートの編集者
 *    setupSampleData ..... 7シート＋サンプルデータを作成（データがあるシートは触らない）
 *    fillMissingIds / clearBoardCache / resetLogins（メニューから）
 *
 *  ※ API から呼べるのは API_FUNCTIONS に書いた関数だけ。
 * ============================================================
 */

const APP = {
  SPREADSHEET_ID: '',            // 空欄＝このスクリプトが紐づくスプレッドシート
  CACHE_KEY: 'KAIDAN_OPS_V1',
  STALE_KEY: 'KAIDAN_OPS_V1_STALE',
  CACHE_SEC: 60,
  STALE_SEC: 21600,
  CHUNK: 30000,                  // CacheService の1件100KB制限に収まるよう分割（日本語3バイト換算）
  FORCE_GUARD_KEY: 'KAIDAN_OPS_FORCE',
  FORCE_GUARD_SEC: 10,
  TOKEN_SEC: 21600,              // ログインの有効時間（6時間）
  LOGIN_MAX_FAIL: 5,             // 合言葉の連続ミス上限
  LOGIN_LOCK_SEC: 600,           // 上限に達したらロックする秒数
  MAX_ROWS: 1000,
  MAX_MINUTES_CHARS: 20000,
  MAX_REGISTER: 200
};

const SH = {
  SETTINGS: '設定',
  TEAMS: 'チーム',
  SCHEDULE: 'スケジュール',
  TASKS: 'タスク',
  MINUTES: '議事録',
  NOTICES: 'お知らせ',
  MATERIALS: '資料リンク'
};

const ALL_TEAM = '全体';
const ADMIN_LABEL = '事務局（全チーム）';
const ALL_ALIASES = ['全体', '共通', '全員', '全チーム', '事務局', '運営', '全体共有', '連絡事項'];

const EVENT_STATUS = ['予定通り', '変更あり', '中止・延期'];
const TASK_STATUS = ['未着手', '進行中', '保留', '完了', '中止'];
const SCH_STATUS = ['予定', '進行中', '完了', '延期', '中止'];
const IMPORTANCE = ['緊急', '重要', '通常'];
const MINUTES_STATUS = ['未処理', '一部振り分け', '振り分け済'];
const PALETTE = ['#5b2a86', '#0047ab', '#a3004f', '#0b6b2e', '#8a4b00', '#006d77'];

const DEFAULT_TEAMS = [
  {
    name: '構成考案', role: '演目・語り手・当日の進行や演出を考える',
    aliases: '構成考案チーム,構成,構成チーム',
    keywords: '台本,演出,進行,進行表,語り手,出演,出演者,演者,演目,順番,照明,音響,リハーサル,リハ,舞台,司会,怪談,ストーリー,台詞,BGM,暗転',
    color: '#5b2a86'
  },
  {
    name: 'SNS・広報', role: 'SNS発信・告知・取材対応',
    aliases: 'SNS,広報,SNS広報,広報チーム',
    keywords: '告知,投稿,X,Twitter,Instagram,インスタ,TikTok,YouTube,LINE,ハッシュタグ,拡散,宣伝,プレスリリース,取材,新聞,ラジオ,テレビ,掲示,ポスター掲示,チラシ配布,フォロワー,ストーリーズ,アカウント',
    color: '#0047ab'
  },
  {
    name: 'デザイン', role: 'メインビジュアル・ポスター・チラシ・会場装飾',
    aliases: 'デザインチーム',
    keywords: 'ロゴ,ポスター,チラシ,フライヤー,看板,パンフ,パンフレット,イラスト,バナー,メインビジュアル,ビジュアル,グッズ,Tシャツ,ステッカー,入稿,印刷,装飾,配色,フォント,ラフ',
    color: '#a3004f'
  },
  {
    name: 'マルシェ・ボランティア', role: '出店者・ボランティアの募集と当日運営',
    aliases: 'マルシェ,ボランティア,マルシェボランティア',
    keywords: '出店,出店者,キッチンカー,物販,飲食,テント,ブース,ボランティア募集,当日スタッフ,スタッフ,シフト,説明会,受付,誘導,保険,保健所,ゴミ,駐車場,備品,募集要項',
    color: '#0b6b2e'
  }
];

/** アプリから編集できるシートの定義 */
const KINDS = {
  task: {
    sheet: SH.TASKS, prefix: 'T',
    headers: ['ID', 'チーム', 'タスク', '担当', '期限', '状態', '出典', 'メモ', '作成日時', '更新日時'],
    fields: {
      team: { col: 'チーム', type: 'team', label: 'チーム' },
      title: { col: 'タスク', type: 'text', max: 200, required: true, label: 'タスク内容' },
      owner: { col: '担当', type: 'text', max: 40, label: '担当' },
      due: { col: '期限', type: 'date', label: '期限' },
      status: { col: '状態', type: 'enum', list: TASK_STATUS, def: '未着手', label: '状態' },
      source: { col: '出典', type: 'text', max: 120, label: '出典' },
      memo: { col: 'メモ', type: 'text', max: 1000, label: 'メモ' }
    }
  },
  schedule: {
    sheet: SH.SCHEDULE, prefix: 'S',
    headers: ['ID', '日付', '開始', '終了', '内容', 'チーム', '場所', '状態', '備考', '更新日時'],
    fields: {
      date: { col: '日付', type: 'date', required: true, label: '日付' },
      start: { col: '開始', type: 'time', label: '開始' },
      end: { col: '終了', type: 'time', label: '終了' },
      title: { col: '内容', type: 'text', max: 200, required: true, label: '内容' },
      team: { col: 'チーム', type: 'team', label: 'チーム' },
      place: { col: '場所', type: 'text', max: 80, label: '場所' },
      status: { col: '状態', type: 'enum', list: SCH_STATUS, def: '予定', label: '状態' },
      note: { col: '備考', type: 'text', max: 500, label: '備考' }
    }
  },
  notice: {
    sheet: SH.NOTICES, prefix: 'N',
    headers: ['ID', 'チーム', '重要度', '見出し', '本文', '更新日時', '表示'],
    fields: {
      team: { col: 'チーム', type: 'team', label: 'チーム' },
      importance: { col: '重要度', type: 'enum', list: IMPORTANCE, def: '通常', label: '重要度' },
      title: { col: '見出し', type: 'text', max: 120, required: true, label: '見出し' },
      body: { col: '本文', type: 'text', max: 2000, label: '本文' },
      visible: { col: '表示', type: 'bool', label: '表示' }
    }
  }
};

/* ============================================================
 *  Webアプリ入口
 * ============================================================ */
/** API から呼べる関数（これ以外は呼べない） */
const API_FUNCTIONS = {
  getBoardData: (a) => getBoardData(a[0] === true),
  login: (a) => login(a[0], a[1]),
  logout: (a) => logout(a[0]),
  saveRecord: (a) => saveRecord(a[0], a[1], a[2]),
  setStatus: (a) => setStatus(a[0], a[1], a[2], a[3]),
  analyzeMinutes: (a) => analyzeMinutes(a[0], a[1]),
  registerFromMinutes: (a) => registerFromMinutes(a[0], a[1])
};

/** ブラウザで直接開いたとき用（データは返さない） */
function doGet() {
  return ContentService.createTextOutput(
    'このURLは「七〇二怪談2027 運営ボード」のデータ用APIです。画面は GitHub Pages のURLから開いてください。'
  ).setMimeType(ContentService.MimeType.TEXT);
}

/**
 * 画面（GitHub Pages）からの呼び出し口。
 * 画面側は Content-Type: text/plain で送る（CORSの事前確認を発生させないため）。
 */
function doPost(e) {
  let out;
  try {
    let req;
    try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
    catch (err) { throw userError_('リクエストの形式が正しくありません。'); }
    const fn = String(req.fn || '');
    if (!Object.prototype.hasOwnProperty.call(API_FUNCTIONS, fn)) throw userError_('不明な操作です。');
    checkView_(req.view);
    out = API_FUNCTIONS[fn](Array.isArray(req.args) ? req.args : []);
  } catch (err) {
    const known = err && err.userFacing;
    if (!known) console.error(err);
    out = JSON.stringify({
      ok: false,
      code: (known && err.code) || 'ERROR',
      message: known ? err.message : '処理に失敗しました。時間をおいてもう一度お試しください。'
    });
  }
  return ContentService.createTextOutput(out).setMimeType(ContentService.MimeType.JSON);
}

/** 閲覧用の合言葉（設定シート「閲覧合言葉」）。空欄なら誰でも閲覧できる */
function checkView_(given) {
  const cache = CacheService.getScriptCache();
  let pass = cache.get('KAIDAN_VIEWPASS');
  if (pass === null) {
    const s = readSettings_(getSs_())['閲覧合言葉'];
    pass = s ? String(s.d || '').trim() : '';
    cache.put('KAIDAN_VIEWPASS', pass === '' ? '-' : pass, APP.CACHE_SEC);
  }
  if (pass === '-' || pass === '') return;
  if (!safeEq_(pass, String(given == null ? '' : given).trim())) {
    Utilities.sleep(500);
    throw userError_(given ? '閲覧用の合言葉が違います。' : '閲覧用の合言葉を入力してください。', 'VIEW');
  }
}

/* ============================================================
 *  閲覧データ
 * ============================================================ */
function getBoardData(forceRefresh) {
  const cache = CacheService.getScriptCache();
  let force = forceRefresh === true;
  if (force) {
    if (cache.get(APP.FORCE_GUARD_KEY)) force = false;
    else cache.put(APP.FORCE_GUARD_KEY, '1', APP.FORCE_GUARD_SEC);
  }
  if (!force) {
    const hit = cacheGetJson_(APP.CACHE_KEY);
    if (hit) return hit;
  }
  const lock = LockService.getScriptLock();
  const locked = lock.tryLock(8000);
  try {
    if (!force) {
      const hit2 = cacheGetJson_(APP.CACHE_KEY);
      if (hit2) return hit2;
    }
    return buildAndCache_();
  } catch (err) {
    console.error(err);
    const stale = cacheGetJson_(APP.STALE_KEY);
    if (stale) {
      const d = JSON.parse(stale);
      d.stale = true;
      return JSON.stringify(d);
    }
    return JSON.stringify({ ok: false, message: 'データの取得に失敗しました。少し時間をおいて「更新」を押してください。' });
  } finally {
    if (locked) lock.releaseLock();
  }
}

function buildAndCache_() {
  const json = JSON.stringify(buildData_());
  try {
    cachePutJson_(APP.CACHE_KEY, json, APP.CACHE_SEC);
    cachePutJson_(APP.STALE_KEY, json, APP.STALE_SEC);
  } catch (e) {
    console.warn('キャッシュ保存に失敗: ' + e);
  }
  return json;
}

/** 閲覧者に送る項目はここで決める（合言葉・キーワード・議事録本文は送らない） */
function buildData_() {
  const ss = getSs_();
  const tz = tzOf_(ss);
  const st = readSettings_(ss);
  const g = (k) => st[k] || { v: '', d: '' };
  const teams = loadTeams_(ss, false);

  const settings = {
    eventName: text_(g('イベント名').d, 80) || '七〇二怪談2027',
    eventDate: dateIso_(g('開催日').v, g('開催日').d, tz),
    status: normalizeStatus_(text_(g('全体ステータス').d, 20)),
    emergency: text_(g('運営からのお知らせ').d, 2000),
    lastUpdated: isDate_(g('最終更新日時').v)
      ? Utilities.formatDate(g('最終更新日時').v, tz, 'yyyy/MM/dd HH:mm')
      : text_(g('最終更新日時').d, 40),
    contact: text_(g('問い合わせ先').d, 300)
  };

  const schedule = readTable_(ss.getSheetByName(SH.SCHEDULE)).map(r => ({
    id: text_(r.d['ID'], 40),
    date: dateIso_(r.v['日付'], r.d['日付'], tz),
    start: timeStr_(r.d['開始']),
    end: timeStr_(r.d['終了']),
    title: text_(r.d['内容'], 200),
    team: teamOf_(r.d['チーム'], teams),
    place: text_(r.d['場所'], 80),
    status: oneOf_(text_(r.d['状態'], 10), SCH_STATUS, '予定'),
    note: text_(r.d['備考'], 500)
  })).filter(x => x.title || x.date)
    .sort((a, b) => cmp_(a.date || '9999', b.date || '9999') || cmp_(padTime_(a.start), padTime_(b.start)));

  const tasks = readTable_(ss.getSheetByName(SH.TASKS)).map(r => ({
    id: text_(r.d['ID'], 40),
    team: teamOf_(r.d['チーム'], teams),
    title: text_(r.d['タスク'], 200),
    owner: text_(r.d['担当'], 40),
    due: dateIso_(r.v['期限'], r.d['期限'], tz),
    status: oneOf_(text_(r.d['状態'], 10), TASK_STATUS, '未着手'),
    source: text_(r.d['出典'], 120),
    memo: text_(r.d['メモ'], 1000)
  })).filter(x => x.title)
    .sort((a, b) => cmp_(a.due || '9999', b.due || '9999'));

  const notices = readTable_(ss.getSheetByName(SH.NOTICES))
    .filter(r => isTrue_(r.v['表示']))
    .map(r => {
      const ms = toMs_(r.v['更新日時']);
      return {
        id: text_(r.d['ID'], 40),
        team: teamOf_(r.d['チーム'], teams),
        importance: oneOf_(text_(r.d['重要度'], 10), IMPORTANCE, '通常'),
        title: text_(r.d['見出し'], 120),
        body: text_(r.d['本文'], 2000),
        visible: true,
        updatedMs: ms,
        updated: ms ? Utilities.formatDate(new Date(ms), tz, 'M/d H:mm') : ''
      };
    })
    .filter(n => n.title || n.body)
    .sort((a, b) => (IMPORTANCE.indexOf(a.importance) - IMPORTANCE.indexOf(b.importance)) || (b.updatedMs - a.updatedMs));

  const materials = readTable_(ss.getSheetByName(SH.MATERIALS)).map(r => ({
    name: text_(r.d['資料名'], 120),
    team: teamOf_(r.d['チーム'], teams),
    type: text_(r.d['種別'], 20),
    url: safeUrl_(r.d['URL']),
    desc: text_(r.d['説明'], 300)
  })).filter(m => m.name || m.url);

  const minutes = readTable_(ss.getSheetByName(SH.MINUTES)).map(r => ({
    id: text_(r.d['ID'], 40),
    date: dateIso_(r.v['日付'], r.d['日付'], tz),
    title: text_(r.d['会議名'], 80) || '（会議名なし）',
    status: oneOf_(text_(r.d['状態'], 10), MINUTES_STATUS, '未処理')
  })).filter(m => m.id);

  return {
    ok: true,
    generatedAt: Date.now(),
    settings,
    teams: teams.map(t => ({ name: t.name, leader: t.leader, role: t.role, color: t.color })),
    allTeam: ALL_TEAM,
    adminLabel: ADMIN_LABEL,
    schedule, tasks, notices, materials, minutes
  };
}

/* ============================================================
 *  ログイン（チームごとの合言葉）
 * ============================================================ */
function login(team, passcode) {
  return guard_(() => {
    const t = text_(team, 40);
    const pass = String(passcode == null ? '' : passcode).trim().slice(0, 100);
    if (!t || !pass) throw userError_('チームと合言葉を入力してください。');

    const cache = CacheService.getScriptCache();
    const failKey = 'KAIDAN_FAIL_' + Utilities.base64EncodeWebSafe(t, Utilities.Charset.UTF_8).slice(0, 80);
    const fails = Number(cache.get(failKey) || 0);
    if (fails >= APP.LOGIN_MAX_FAIL) throw userError_('入力ミスが続いたため、10分ほどロックしています。');

    const ss = getSs_();
    let role = '', teamName = '';
    if (t === ADMIN_LABEL) {
      const p = adminPass_(ss);
      if (p && safeEq_(p, pass)) { role = 'admin'; teamName = ADMIN_LABEL; }
    } else {
      const found = loadTeams_(ss, true).filter(x => x.name === t)[0];
      if (found && found.pass && safeEq_(found.pass, pass)) { role = 'team'; teamName = found.name; }
    }
    if (!role) {
      cache.put(failKey, String(fails + 1), APP.LOGIN_LOCK_SEC);
      Utilities.sleep(700);
      throw userError_('合言葉が違います。');
    }
    cache.remove(failKey);
    const token = Utilities.getUuid();
    cache.put('KAIDAN_TOKEN_' + token, JSON.stringify({ role, team: teamName, epoch: tokenEpoch_() }), APP.TOKEN_SEC);
    return JSON.stringify({ ok: true, token, role, team: teamName });
  });
}

function logout(token) {
  try {
    if (/^[0-9a-f-]{36}$/i.test(String(token))) CacheService.getScriptCache().remove('KAIDAN_TOKEN_' + token);
  } catch (e) { /* 無視 */ }
  return JSON.stringify({ ok: true });
}

function requireAuth_(token) {
  if (!token || !/^[0-9a-f-]{36}$/i.test(String(token))) throw userError_('リーダーログインが必要です。', 'AUTH');
  const raw = CacheService.getScriptCache().get('KAIDAN_TOKEN_' + token);
  if (!raw) throw userError_('ログインの有効期限が切れました。もう一度ログインしてください。', 'AUTH');
  const a = JSON.parse(raw);
  if (a.epoch !== tokenEpoch_()) throw userError_('ログインが解除されました。もう一度ログインしてください。', 'AUTH');
  return a;
}

function tokenEpoch_() {
  return PropertiesService.getScriptProperties().getProperty('TOKEN_EPOCH') || '0';
}

function canEditTeam_(auth, team) {
  return auth.role === 'admin' || (auth.role === 'team' && auth.team === team);
}

function assertTeam_(auth, team) {
  if (!canEditTeam_(auth, team)) {
    throw userError_('「' + (team || '未設定') + '」を編集できるのは、そのチームのリーダーか事務局です。');
  }
}

function safeEq_(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/* ============================================================
 *  追加・編集
 * ============================================================ */
function saveRecord(token, kind, rec) {
  return guard_(() => {
    const auth = requireAuth_(token);
    const def = KINDS[kind];
    if (!def) throw userError_('種類が正しくありません。');
    rec = rec || {};
    const ss = getSs_();
    const teams = loadTeams_(ss, false);
    const id = text_(rec.id, 40);
    const values = cleanRecord_(kind, rec, teams, !!id);
    if ('チーム' in values) assertTeam_(auth, values['チーム']);

    return withLock_(() => {
      const sheet = dataSheet_(ss, def);
      const hdr = headerMap_(sheet);
      let row = 0;
      if (id) {
        row = findRowById_(sheet, hdr, id);
        if (!row) throw userError_('対象の行が見つかりません（シートで削除された可能性があります）。');
        assertTeam_(auth, teamOf_(sheet.getRange(row, hdr['チーム']).getDisplayValue(), teams));
      }
      const now = new Date();
      if (hdr['更新日時']) values['更新日時'] = now;
      if (row) {
        updateRow_(sheet, hdr, row, values);
      } else {
        if (kind === 'task' && !values['出典']) values['出典'] = 'アプリで追加';
        if (kind === 'notice' && !('表示' in values)) values['表示'] = true;
        appendRows_(ss, def, [values], now);
      }
      touchLastUpdated_(ss, now);
      invalidate_();
      return JSON.stringify({ ok: true, message: row ? '更新しました' : '追加しました', data: JSON.parse(buildAndCache_()) });
    });
  });
}

function setStatus(token, kind, id, status) {
  return guard_(() => {
    const auth = requireAuth_(token);
    const def = KINDS[kind];
    if (!def || !def.fields.status) throw userError_('種類が正しくありません。');
    const st = text_(status, 10);
    if (def.fields.status.list.indexOf(st) < 0) throw userError_('状態の指定が正しくありません。');
    const ss = getSs_();
    const teams = loadTeams_(ss, false);
    return withLock_(() => {
      const sheet = dataSheet_(ss, def);
      const hdr = headerMap_(sheet);
      const row = findRowById_(sheet, hdr, text_(id, 40));
      if (!row) throw userError_('対象の行が見つかりません。');
      assertTeam_(auth, teamOf_(sheet.getRange(row, hdr['チーム']).getDisplayValue(), teams));
      const now = new Date();
      const values = { '状態': st };
      if (hdr['更新日時']) values['更新日時'] = now;
      updateRow_(sheet, hdr, row, values);
      touchLastUpdated_(ss, now);
      invalidate_();
      return JSON.stringify({ ok: true, message: '「' + st + '」にしました', data: JSON.parse(buildAndCache_()) });
    });
  });
}

/** 入力値の検証・整形（partial=true の時は送られてきた項目だけ） */
function cleanRecord_(kind, rec, teams, partial) {
  const def = KINDS[kind];
  const out = {};
  Object.keys(def.fields).forEach(key => {
    const f = def.fields[key];
    const present = Object.prototype.hasOwnProperty.call(rec, key);
    if (partial && !present) return;
    let v = rec[key];
    switch (f.type) {
      case 'text': v = text_(v, f.max); break;
      case 'team':
        v = teamOf_(v, teams) || ALL_TEAM;
        if (v !== ALL_TEAM && !teams.some(t => t.name === v)) throw userError_('チームの指定が正しくありません。');
        break;
      case 'enum': v = oneOf_(text_(v, 20), f.list, f.def); break;
      case 'date': v = parseIsoDate_(v) || ''; break;
      case 'time': {
        const m = String(v == null ? '' : v).trim().match(/^(\d{1,2}):(\d{2})$/);
        v = (m && Number(m[1]) < 24 && Number(m[2]) < 60) ? Number(m[1]) + ':' + m[2] : '';
        break;
      }
      case 'bool': v = v === true || v === 'true'; break;
    }
    if (f.required && (v === '' || v == null)) throw userError_(f.label + 'を入力してください。');
    out[f.col] = (typeof v === 'string') ? neutralize_(v) : v;
  });
  return out;
}

/** 「=」「+」「-」「@」で始まる文字列が数式として実行されないようにする */
function neutralize_(s) {
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

/* ============================================================
 *  議事録の自動振り分け
 * ============================================================ */
function analyzeMinutes(token, req) {
  return guard_(() => {
    const auth = requireAuth_(token);
    const ss = getSs_();
    const tz = tzOf_(ss);
    const teams = loadTeams_(ss, false);
    req = req || {};
    let text = '', title = '', date = '', minutesId = '';

    if (req.minutesId) {
      const sheet = ss.getSheetByName(SH.MINUTES);
      if (!sheet) throw userError_('「議事録」シートがありません。');
      const hdr = headerMap_(sheet);
      minutesId = text_(req.minutesId, 40);
      const row = findRowById_(sheet, hdr, minutesId);
      if (!row) throw userError_('選んだ議事録が見つかりません。');
      const width = sheet.getLastColumn();
      const vals = sheet.getRange(row, 1, 1, width).getValues()[0];
      const disp = sheet.getRange(row, 1, 1, width).getDisplayValues()[0];
      text = String(vals[hdr['内容'] - 1] || '');
      title = text_(disp[hdr['会議名'] - 1], 80) || '議事録';
      date = dateIso_(vals[hdr['日付'] - 1], disp[hdr['日付'] - 1], tz);
    } else {
      text = String(req.text || '');
      title = text_(req.title, 80) || '貼り付けた議事録';
      date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.date || '')) ? req.date : '';
    }
    text = text.slice(0, APP.MAX_MINUTES_CHARS);
    if (!text.trim()) throw userError_('振り分ける文章がありません。');

    const base = (date && parseIsoDate_(date)) || new Date();
    const items = splitMinutes_(text, teams, base, tz);

    // すでに同じ内容が登録されていれば「登録済み」にする（二重登録防止）
    const existing = {};
    readTable_(ss.getSheetByName(SH.TASKS)).forEach(r => { existing[normKey_(r.d['タスク'])] = true; });
    readTable_(ss.getSheetByName(SH.SCHEDULE)).forEach(r => { existing[normKey_(r.d['内容'])] = true; });
    items.forEach(it => { it.exists = !!existing[normKey_(it.title)]; });

    return JSON.stringify({ ok: true, minutesId, title, date, items, role: auth.role, team: auth.team });
  });
}

function registerFromMinutes(token, payload) {
  return guard_(() => {
    const auth = requireAuth_(token);
    const ss = getSs_();
    const teams = loadTeams_(ss, false);
    payload = payload || {};
    const items = Array.isArray(payload.items) ? payload.items.slice(0, APP.MAX_REGISTER) : [];
    if (!items.length) throw userError_('登録する行を選んでください。');

    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(payload.date || '')) ? payload.date : '';
    const source = text_(payload.title, 80) || '議事録';
    const sourceLabel = source + (date ? '（' + date.replace(/-/g, '/') + '）' : '');
    const tasks = [], scheds = [], skipped = [];

    items.forEach((it, i) => {
      it = it || {};
      try {
        if (!it.team) throw userError_('チームが未選択');
        const isSched = it.kind === 'schedule';
        const rec = isSched
          ? { date: it.due, title: it.title, team: it.team, status: '予定',
              note: '出典：' + sourceLabel + (it.owner ? '／担当：' + text_(it.owner, 40) : '') }
          : { team: it.team, title: it.title, owner: it.owner, due: it.due, status: '未着手',
              source: sourceLabel, memo: it.original ? '原文：' + text_(it.original, 500) : '' };
        const values = cleanRecord_(isSched ? 'schedule' : 'task', rec, teams, false);
        if (!canEditTeam_(auth, values['チーム'])) throw userError_('「' + values['チーム'] + '」の登録権限がありません');
        (isSched ? scheds : tasks).push(values);
      } catch (e) {
        skipped.push({ index: i, title: text_(it.title, 60), reason: e.userFacing ? e.message : 'エラー' });
      }
    });

    return withLock_(() => {
      const now = new Date();
      if (tasks.length) appendRows_(ss, KINDS.task, tasks, now);
      if (scheds.length) appendRows_(ss, KINDS.schedule, scheds, now);

      const added = tasks.length + scheds.length;
      const msheet = ss.getSheetByName(SH.MINUTES);
      if (msheet && added) {
        const hdr = headerMap_(msheet);
        const state = skipped.length ? '一部振り分け' : '振り分け済';
        if (payload.minutesId) {
          const row = findRowById_(msheet, hdr, text_(payload.minutesId, 40));
          if (row) updateRow_(msheet, hdr, row, { '状態': state, '振り分け日時': now });
        } else if (payload.text) {
          const mrow = {
            'ID': newId_('M', ss),
            '日付': parseIsoDate_(date) || now,
            '会議名': neutralize_(source),
            '内容': neutralize_(String(payload.text).slice(0, APP.MAX_MINUTES_CHARS)),
            '状態': state,
            '振り分け日時': now
          };
          appendRaw_(msheet, hdr, [mrow]);
        }
      }
      touchLastUpdated_(ss, now);
      invalidate_();
      return JSON.stringify({
        ok: true, added, tasks: tasks.length, schedules: scheds.length, skipped,
        data: JSON.parse(buildAndCache_())
      });
    });
  });
}

/**
 * 議事録を1行ずつ読み、チーム候補を付ける。判定の優先順：
 *  1. 行頭の印 …… 【SNS】／[デザイン]／SNS：
 *  2. 見出し …… 「■SNS・広報」「【構成考案】」だけの行の下にある行
 *  3. キーワード …… チームシートの「キーワード」「呼び名」（長い語ほど強い）
 */
function splitMinutes_(text, teams, baseDate, tz) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let section = null;

  lines.forEach((raw, i) => {
    const line = raw.normalize('NFKC').replace(/\t/g, ' ').trim();
    if (!line) return;

    const header = detectHeader_(line, teams);
    if (header !== undefined) { section = header; return; }

    const body = stripBullet_(line);
    if (body.replace(/[\s。、.,]/g, '').length < 3) return;

    let team = '', how = 'none', reason = '判定できませんでした';
    let rest = body;
    const tag = detectTag_(body, teams);
    if (tag) {
      team = tag.team; rest = tag.rest; how = 'tag'; reason = '行頭の印「' + tag.label + '」';
    } else if (section) {
      team = section; how = 'section'; reason = '見出し「' + section + '」の下';
    } else {
      const kw = scoreKeywords_(body, teams);
      if (kw && kw.team) { team = kw.team; how = 'keyword'; reason = 'キーワード「' + kw.words.join('・') + '」'; }
      else if (kw && kw.tie) { reason = '候補が複数（' + kw.tie.join('／') + '）'; }
    }

    const owner = extractOwner_(rest);
    const due = extractDue_(rest, baseDate, tz);
    // 「1/10まで」のような締切表現だけ本文から外す（「3月1日から」などは文意を残す）
    const isDeadline = due && /(まで|〆|締切|締め切り|期限)/.test(due.match);
    const title = cleanTitle_(rest, owner, isDeadline ? due : null) || rest;
    const taskLike = isTaskLike_(body) || !!due;
    const schedLike = /(会議|打ち合わせ|打合せ|ミーティング|説明会|リハーサル|リハ|本番|集合|下見|設営|撤収|反省会|締切日)/.test(body) && !!due && !/(作る|作成|決める|準備する|依頼|確認する|まとめる)/.test(body);

    out.push({
      line: i + 1,
      original: text_(body, 300),
      title: text_(title, 200),
      team: team,
      how: how,
      reason: reason,
      owner: owner ? text_(owner.name, 40) : '',
      due: due ? due.iso : '',
      kind: schedLike ? 'schedule' : 'task',
      checked: !!team && (taskLike || schedLike)
    });
  });
  return out;
}

function detectHeader_(line, teams) {
  const starts = /^[■□◆◇▼▽▶#＃]/.test(line);
  const bracketOnly = /^[【\[［<＜「(（][^】\]］>＞」)）]{1,20}[】\]］>＞」)）]\s*[:：]?$/.test(line);
  const colonOnly = /^[^\s:：]{1,20}[:：]$/.test(line);
  if (!starts && !bracketOnly && !colonOnly) return undefined;

  const core = line
    .replace(/^[■□◆◇▼▽▶#＃\s]+/, '')
    .replace(/^[【\[［<＜「(（]/, '').replace(/[】\]］>＞」)）]?\s*[:：]?$/, '')
    .trim();
  if (!core) return undefined;
  if (starts && core.length > 20) return undefined;   // 長い文は見出しではなく本文
  const team = matchTeamName_(core, teams);
  if (team) return team;
  // チーム名以外の見出し（「決定事項」等）は区切りとして扱う
  return null;
}

function detectTag_(body, teams) {
  const m = body.match(/^[【\[［<＜(（]([^】\]］>＞)）]{1,20})[】\]］>＞)）]\s*(.*)$/) ||
            body.match(/^([^\s:：]{1,12})[:：]\s*(.+)$/);
  if (!m) return null;
  const team = matchTeamName_(m[1], teams);
  if (!team) return null;
  return { team: team, label: m[1], rest: m[2].trim() || body };
}

function matchTeamName_(s, teams) {
  const k = normKey_(s);
  if (!k) return '';
  if (ALL_ALIASES.some(a => normKey_(a) === k)) return ALL_TEAM;
  for (let i = 0; i < teams.length; i++) {
    const t = teams[i];
    if ([t.name].concat(t.aliases).some(a => normKey_(a) === k)) return t.name;
  }
  return '';
}

function scoreKeywords_(body, teams) {
  const scores = teams.map(t => {
    const words = [];
    let score = 0;
    t.keywords.concat(t.aliases, [t.name]).forEach(kw => {
      if (!kw || words.indexOf(kw) >= 0) return;
      let hit;
      if (/^[A-Za-z0-9]+$/.test(kw)) {
        hit = new RegExp('(^|[^A-Za-z0-9])' + kw + '($|[^A-Za-z0-9])', 'i').test(body);
      } else {
        hit = body.indexOf(kw) >= 0;
      }
      if (hit) { score += kw.length; words.push(kw); }
    });
    return { team: t.name, score, words };
  }).filter(s => s.score > 0).sort((a, b) => b.score - a.score);

  if (!scores.length) return null;
  if (scores.length > 1 && scores[0].score === scores[1].score) {
    return { tie: scores.filter(s => s.score === scores[0].score).map(s => s.team) };
  }
  return { team: scores[0].team, words: scores[0].words.slice(0, 3) };
}

function stripBullet_(s) {
  return s.replace(/^([・･●○◎◯□☐☑✓✔*＊\-–—→⇒>]|\d{1,2}[.)．、]|[①-⑳]|[(（]\d{1,2}[)）])\s*/, '').trim();
}

function isTaskLike_(s) {
  return /(する|します|しておく|作成|作る|準備|確認|依頼|連絡|決める|決定する|検討|調整|手配|発注|予約|提出|送る|まとめる|募集|用意|探す|進める|仕上げ|入稿|投稿|開設|〆|締切|期限|までに|まで|TODO|ToDo|宿題|お願い|出す|行く|リストアップ)/i.test(s);
}

function extractOwner_(s) {
  const pats = [
    /[(（]?\s*担当(?:者)?\s*(?:[:：]|は)\s*([^\s、,，。()（）\/／]{1,12})\s*[)）]?/,
    /[@＠]\s*([^\s、,，。()（）]{1,12})/,
    /[→⇒]\s*([^\s、,，。()（）]{1,10}?)(?:さん)?\s*$/
  ];
  for (let i = 0; i < pats.length; i++) {
    const m = s.match(pats[i]);
    if (m) {
      const name = m[1].replace(/さん$/, '');
      if (name && !/^\d/.test(name)) return { name: name, match: m[0] };
    }
  }
  return null;
}

function extractDue_(s, base, tz) {
  const pats = [
    /(?:〆|締切|締め切り|期限)?\s*[:：]?\s*(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})日?(?:\s*[(（][^)）]{1,3}[)）])?\s*(?:まで(?:に)?|〆|締切)?/,
    /(?:〆|締切|締め切り|期限)?\s*[:：]?\s*()(\d{1,2})[\/月](\d{1,2})日?(?:\s*[(（][^)）]{1,3}[)）])?\s*(?:まで(?:に)?|〆|締切)?/
  ];
  for (let i = 0; i < pats.length; i++) {
    const m = s.match(pats[i]);
    if (!m) continue;
    const mo = Number(m[2]), d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) continue;
    let y = m[1] ? Number(m[1]) : Number(Utilities.formatDate(base, tz, 'yyyy'));
    if (!m[1]) {
      const cand = new Date(y, mo - 1, d);
      if (cand.getTime() < base.getTime() - 60 * 86400000) y += 1;   // 60日以上前なら翌年とみなす
    }
    return { iso: y + '-' + pad2_(mo) + '-' + pad2_(d), match: m[0] };
  }
  return null;
}

function cleanTitle_(s, owner, due) {
  let t = s;
  if (owner) t = t.replace(owner.match, ' ');
  if (due) t = t.replace(due.match, ' ');
  return t.replace(/[(（]\s*[)）]/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s、。,.:：]+|[\s、,:：]+$/g, '')
    .trim();
}

/* ============================================================
 *  シート読み書きヘルパー
 * ============================================================ */
function getSs_() {
  if (APP.SPREADSHEET_ID) return SpreadsheetApp.openById(APP.SPREADSHEET_ID);
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  const saved = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (saved) return SpreadsheetApp.openById(saved);
  throw userError_('スプレッドシートが見つかりません。スプレッドシートの「拡張機能」→「Apps Script」から開いたプロジェクトにコードを入れるか、Code.gs 冒頭の SPREADSHEET_ID にスプレッドシートのIDを入れてください。', 'SETUP');
}

function tzOf_(ss) {
  return ss.getSpreadsheetTimeZone() || Session.getScriptTimeZone() || 'Asia/Tokyo';
}

function readTable_(sheet) {
  if (!sheet) return [];
  const lastRow = Math.min(sheet.getLastRow(), APP.MAX_ROWS + 1);
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];
  const range = sheet.getRange(1, 1, lastRow, lastCol);
  const values = range.getValues();
  const disp = range.getDisplayValues();
  const headers = disp[0].map(h => String(h).trim());
  const out = [];
  for (let r = 1; r < values.length; r++) {
    if (disp[r].every(c => String(c).trim() === '' || c === 'FALSE')) continue;
    const row = { v: {}, d: {}, row: r + 1 };
    headers.forEach((h, c) => { if (h) { row.v[h] = values[r][c]; row.d[h] = disp[r][c]; } });
    out.push(row);
  }
  return out;
}

function readSettings_(ss) {
  const map = {};
  readTable_(ss.getSheetByName(SH.SETTINGS)).forEach(r => {
    const k = String(r.d['キー'] || '').trim();
    if (k) map[k] = { v: r.v['値'], d: r.d['値'] };
  });
  return map;
}

function adminPass_(ss) {
  const s = readSettings_(ss)['管理者合言葉'];
  return s ? String(s.d || '').trim() : '';
}

function loadTeams_(ss, withSecret) {
  const rows = readTable_(ss.getSheetByName(SH.TEAMS));
  const src = rows.length
    ? rows.map(r => ({
        name: text_(r.d['チーム名'], 40), leader: text_(r.d['リーダー'], 40), role: text_(r.d['役割'], 200),
        pass: String(r.d['合言葉'] || '').trim(), aliases: splitList_(r.d['呼び名']),
        keywords: splitList_(r.d['キーワード']), color: text_(r.d['色'], 10)
      }))
    : DEFAULT_TEAMS.map(t => ({
        name: t.name, leader: '', role: t.role, pass: '',
        aliases: splitList_(t.aliases), keywords: splitList_(t.keywords), color: t.color
      }));
  return src.filter(t => t.name && t.name !== ALL_TEAM).map((t, i) => {
    const o = {
      name: t.name, leader: t.leader, role: t.role,
      color: /^#[0-9a-fA-F]{6}$/.test(t.color) ? t.color : PALETTE[i % PALETTE.length],
      aliases: t.aliases, keywords: t.keywords
    };
    if (withSecret) o.pass = t.pass;
    return o;
  });
}

function teamOf_(raw, teams) {
  const s = text_(raw, 40);
  if (!s) return '';
  return matchTeamName_(s, teams) || s;
}

function headerMap_(sheet) {
  const lastCol = sheet.getLastColumn();
  const map = {};
  if (lastCol < 1) return map;
  sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0].forEach((h, i) => {
    h = String(h).trim();
    if (h && !map[h]) map[h] = i + 1;
  });
  return map;
}

function dataSheet_(ss, def) {
  const sheet = ss.getSheetByName(def.sheet);
  if (!sheet) throw userError_('シート「' + def.sheet + '」がありません。メニューの「サンプルシートを作成」を実行してください。');
  const hdr = headerMap_(sheet);
  if (!hdr['ID']) throw userError_('シート「' + def.sheet + '」の1行目に「ID」列がありません。');
  return sheet;
}

function findRowById_(sheet, hdr, id) {
  if (!id || !hdr['ID']) return 0;
  const n = sheet.getLastRow() - 1;
  if (n < 1) return 0;
  const ids = sheet.getRange(2, hdr['ID'], n, 1).getDisplayValues();
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]).trim() === id) return i + 2;
  return 0;
}

/** 指定した列だけ書き換える（他の列の数式などは触らない） */
function updateRow_(sheet, hdr, row, values) {
  Object.keys(values).forEach(col => {
    if (!hdr[col]) return;
    const cell = sheet.getRange(row, hdr[col]);
    applyFormat_(cell, col);
    cell.setValue(values[col]);
  });
}

function appendRows_(ss, def, list, now) {
  const sheet = dataSheet_(ss, def);
  const hdr = headerMap_(sheet);
  list.forEach(values => {
    values['ID'] = newId_(def.prefix, ss);
    if (hdr['作成日時'] && !values['作成日時']) values['作成日時'] = now;
    if (hdr['更新日時']) values['更新日時'] = now;
  });
  appendRaw_(sheet, hdr, list);
}

function appendRaw_(sheet, hdr, list) {
  const width = sheet.getLastColumn();
  const start = sheet.getLastRow() + 1;
  const rows = list.map(values => {
    const arr = new Array(width).fill('');
    Object.keys(values).forEach(c => { if (hdr[c]) arr[hdr[c] - 1] = values[c]; });
    return arr;
  });
  Object.keys(hdr).forEach(col => applyFormat_(sheet.getRange(start, hdr[col], rows.length, 1), col));
  sheet.getRange(start, 1, rows.length, width).setValues(rows);
}

function applyFormat_(range, col) {
  if (col === '日付' || col === '期限') range.setNumberFormat('yyyy/MM/dd');
  else if (col === '作成日時' || col === '更新日時' || col === '振り分け日時') range.setNumberFormat('yyyy/MM/dd HH:mm');
  else if (col === '開始' || col === '終了') range.setNumberFormat('H:mm');
  else if (col === '表示') range.insertCheckboxes();
}

function touchLastUpdated_(ss, now) {
  const sheet = ss.getSheetByName(SH.SETTINGS);
  if (!sheet) return;
  const row = findKeyRow_(sheet, '最終更新日時');
  if (row) sheet.getRange(row, 2).setValue(now);
}

function findKeyRow_(sheet, key) {
  const last = sheet.getLastRow();
  if (last < 2) return 0;
  const keys = sheet.getRange(2, 1, last - 1, 1).getDisplayValues();
  for (let i = 0; i < keys.length; i++) if (String(keys[i][0]).trim() === key) return i + 2;
  return 0;
}

function newId_(prefix, ss) {
  return prefix + Utilities.formatDate(new Date(), tzOf_(ss), 'yyMMdd') + '-' +
    Utilities.getUuid().replace(/-/g, '').slice(0, 6).toUpperCase();
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) throw userError_('混み合っています。少し待ってからもう一度お試しください。');
  try { return fn(); } finally { lock.releaseLock(); }
}

function invalidate_() {
  CacheService.getScriptCache().removeAll([APP.CACHE_KEY, 'KAIDAN_VIEWPASS']);
}

function cachePutJson_(key, json, sec) {
  const parts = {};
  const n = Math.max(1, Math.ceil(json.length / APP.CHUNK));
  for (let i = 0; i < n; i++) parts[key + '_' + i] = json.substr(i * APP.CHUNK, APP.CHUNK);
  parts[key] = String(n);
  CacheService.getScriptCache().putAll(parts, sec);
}

function cacheGetJson_(key) {
  const cache = CacheService.getScriptCache();
  const n = Number(cache.get(key));
  if (!n) return null;
  const keys = [];
  for (let i = 0; i < n; i++) keys.push(key + '_' + i);
  const got = cache.getAll(keys);
  let s = '';
  for (let i = 0; i < keys.length; i++) {
    if (got[keys[i]] == null) return null;
    s += got[keys[i]];
  }
  return s;
}

/* ============================================================
 *  文字列・日付ヘルパー
 * ============================================================ */
function text_(v, max) {
  if (v === null || v === undefined) return '';
  return String(v)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .trim()
    .slice(0, max || 80);
}

function safeUrl_(v) {
  const s = text_(v, 2000);
  return /^https?:\/\/[^\s<>"'`\\]+$/i.test(s) ? s : '';
}

function splitList_(v) {
  return String(v || '').split(/[,，、\n]/).map(s => s.trim()).filter(Boolean).slice(0, 80);
}

function normKey_(s) {
  return String(s || '').normalize('NFKC').toLowerCase()
    .replace(/[\s・･\-_\/／]/g, '').replace(/チーム$/, '');
}

function oneOf_(v, list, def) { return list.indexOf(v) >= 0 ? v : def; }

function normalizeStatus_(s) {
  if (!s) return '';
  if (EVENT_STATUS.indexOf(s) >= 0) return s;
  if (/中止|延期/.test(s)) return '中止・延期';
  if (/変更/.test(s)) return '変更あり';
  if (/予定通り|通常/.test(s)) return '予定通り';
  return s;
}

function isTrue_(v) {
  return v === true || /^(true|1|yes|はい|表示|○|〇)$/i.test(String(v).trim());
}

function isDate_(v) {
  return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime());
}

function toMs_(v) {
  if (isDate_(v)) return v.getTime();
  if (typeof v === 'string' && v.trim()) {
    const t = Date.parse(v.trim().replace(/-/g, '/'));
    return isNaN(t) ? 0 : t;
  }
  return 0;
}

function dateIso_(v, d, tz) {
  if (isDate_(v)) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  const m = String(d || '').normalize('NFKC').match(/(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})/);
  return m ? m[1] + '-' + pad2_(m[2]) + '-' + pad2_(m[3]) : '';
}

function parseIsoDate_(v) {
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return new Date(y, mo - 1, d);
}

function timeStr_(d) {
  const m = String(d || '').normalize('NFKC').match(/(\d{1,2}):(\d{2})/);
  return m ? Number(m[1]) + ':' + m[2] : '';
}

function padTime_(t) { return t ? ('0' + t).slice(-5) : '99:99'; }
function pad2_(n) { return ('0' + n).slice(-2); }
function cmp_(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

function userError_(msg, code) {
  const e = new Error(msg);
  e.userFacing = true;
  e.code = code || 'USER';
  return e;
}

/** 想定外のエラーは中身を出さずに一般的な文言にする */
function guard_(fn) {
  try {
    return fn();
  } catch (e) {
    if (e && e.userFacing) throw e;
    console.error(e);
    throw new Error('処理に失敗しました。時間をおいてもう一度お試しください。');
  }
}

/* ============================================================
 *  メニュー・運営用（スプレッドシートの編集者のみ）
 * ============================================================ */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('運営ボード')
    .addItem('サンプルシートを作成', 'setupSampleData')
    .addItem('空欄のIDを付ける', 'fillMissingIds')
    .addItem('キャッシュをクリア', 'clearBoardCache')
    .addItem('全員のログインを解除', 'resetLogins')
    .addToUi();
}

function assertOwner_() {
  const active = Session.getActiveUser().getEmail();
  const effective = Session.getEffectiveUser().getEmail();
  if (!active || active !== effective) throw new Error('この操作はスプレッドシートの編集者のみ実行できます。');
}

function notify_(msg) {
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { console.log(msg); }
}

function clearBoardCache() {
  assertOwner_();
  invalidate_();
  notify_('キャッシュをクリアしました。');
}

/** 合言葉を変えたときなどに、ログイン中の全員を解除する */
function resetLogins() {
  assertOwner_();
  PropertiesService.getScriptProperties().setProperty('TOKEN_EPOCH', String(Date.now()));
  notify_('全員のログインを解除しました。');
}

function fillMissingIds() {
  assertOwner_();
  const ss = getSs_();
  let count = 0;
  [[SH.TASKS, 'T'], [SH.SCHEDULE, 'S'], [SH.NOTICES, 'N'], [SH.MINUTES, 'M']].forEach(p => {
    const sheet = ss.getSheetByName(p[0]);
    if (!sheet) return;
    const hdr = headerMap_(sheet);
    if (!hdr['ID']) return;
    readTable_(sheet).forEach(r => {
      if (!String(r.d['ID'] || '').trim()) {
        sheet.getRange(r.row, hdr['ID']).setValue(newId_(p[1], ss));
        count++;
      }
    });
  });
  invalidate_();
  notify_(count + '件のIDを付けました。');
}

/* ============================================================
 *  手で編集したとき（シンプルトリガー）
 *  ・ID が空なら自動で付ける ・更新日時を記録 ・キャッシュを破棄
 * ============================================================ */
function onEdit(e) {
  if (!e || !e.range) return;
  const sheet = e.range.getSheet();
  const name = sheet.getName();
  const names = Object.keys(SH).map(k => SH[k]);
  if (names.indexOf(name) < 0) return;
  const now = new Date();

  try {
    const prefixes = { [SH.TASKS]: 'T', [SH.SCHEDULE]: 'S', [SH.NOTICES]: 'N', [SH.MINUTES]: 'M' };
    const prefix = prefixes[name];
    if (prefix && e.range.getLastRow() >= 2) {
      const hdr = headerMap_(sheet);
      const start = Math.max(2, e.range.getRow());
      const n = Math.min(e.range.getLastRow() - start + 1, 300);
      const width = sheet.getLastColumn();
      const onlyStamp = hdr['更新日時'] && e.range.getColumn() === hdr['更新日時'] && e.range.getNumColumns() === 1;
      const skip = [hdr['ID'], hdr['更新日時'], hdr['作成日時']].filter(Boolean).map(c => c - 1);
      if (n > 0) {
        sheet.getRange(start, 1, n, width).getDisplayValues().forEach((row, i) => {
          const has = row.some((c, j) => skip.indexOf(j) < 0 && String(c).trim() !== '' && c !== 'FALSE');
          if (!has) return;
          const r = start + i;
          if (hdr['ID'] && !String(row[hdr['ID'] - 1]).trim()) sheet.getRange(r, hdr['ID']).setValue(newId_(prefix, e.source));
          if (hdr['更新日時'] && !onlyStamp) sheet.getRange(r, hdr['更新日時']).setValue(now);
          if (name === SH.MINUTES && hdr['状態'] && !String(row[hdr['状態'] - 1]).trim()) sheet.getRange(r, hdr['状態']).setValue('未処理');
        });
      }
    }

    if (name !== SH.TEAMS) {
      const st = e.source.getSheetByName(SH.SETTINGS);
      const row = st ? findKeyRow_(st, '最終更新日時') : 0;
      const editingIt = name === SH.SETTINGS && row && e.range.getRow() <= row && e.range.getLastRow() >= row;
      if (row && !editingIt) st.getRange(row, 2).setValue(now);
    }
  } catch (err) {
    console.warn(err);
  }
  try { invalidate_(); } catch (err) { /* 60秒で自然に切れる */ }
}

/* ============================================================
 *  初期シート＋サンプルデータ
 * ============================================================ */
function setupSampleData() {
  assertOwner_();
  const ss = getSs_();
  // Webアプリからも同じスプレッドシートを確実に開けるよう、IDを記録しておく
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', ss.getId());
  const now = new Date();
  const created = [], skipped = [];
  const d = (y, m, day) => new Date(y, m - 1, day);
  const rnd = () => Utilities.getUuid().replace(/-/g, '').slice(0, 8);
  const teamNames = DEFAULT_TEAMS.map(t => t.name);
  const teamList = teamNames.concat([ALL_TEAM]);

  // 1. 設定
  const st = ensureSheet_(ss, SH.SETTINGS, ['キー', '値'], [
    ['イベント名', '七〇二怪談2027'],
    ['開催日', d(2027, 7, 2)],
    ['全体ステータス', '予定通り'],
    ['運営からのお知らせ', ''],
    ['最終更新日時', now],
    ['問い合わせ先', '事務局（代表：〇〇）'],
    ['管理者合言葉', 'admin-' + rnd()],
    ['閲覧合言葉', 'view-' + rnd()]
  ], created, skipped);
  if (st.created) {
    st.sheet.getRange('B3').setNumberFormat('yyyy/MM/dd');
    st.sheet.getRange('B6').setNumberFormat('yyyy/MM/dd HH:mm');
    st.sheet.getRange('B4').setDataValidation(listRule_(EVENT_STATUS));
    st.sheet.setColumnWidth(1, 150);
    st.sheet.setColumnWidth(2, 460);
    st.sheet.getRange('A11').setValue('※「閲覧合言葉」は運営メンバー全員用（空欄にすると誰でも閲覧可）。「管理者合言葉」は事務局用（全チームを編集可）。このシートは運営の編集者以外に共有しないでください。')
      .setFontColor('#a00000');
  }

  // 2. チーム
  const tm = ensureSheet_(ss, SH.TEAMS, ['チーム名', 'リーダー', '役割', '合言葉', '呼び名', 'キーワード', '色'],
    DEFAULT_TEAMS.map(t => [t.name, '（リーダー名）', t.role, t.name.slice(0, 2) + '-' + rnd(), t.aliases, t.keywords, t.color]),
    created, skipped);
  if (tm.created) {
    tm.sheet.setColumnWidth(1, 170);
    tm.sheet.setColumnWidth(3, 260);
    tm.sheet.setColumnWidth(4, 140);
    tm.sheet.setColumnWidth(5, 220);
    tm.sheet.setColumnWidth(6, 420);
    tm.sheet.getRange('E2:F20').setWrap(true);
  }

  // 3. スケジュール
  const sc = ensureSheet_(ss, SH.SCHEDULE, KINDS.schedule.headers, [
    ['', d(2026, 12, 14), '19:00', '21:00', '第1回 全体会議', ALL_TEAM, '公民館 会議室', '完了', '', now],
    ['', d(2026, 12, 18), '', '', '会場の下見', ALL_TEAM, '本番会場', '予定', '日程再調整中', now],
    ['', d(2027, 1, 10), '', '', '語り手候補リスト提出', '構成考案', '', '予定', '', now],
    ['', d(2027, 1, 18), '19:00', '21:00', '第2回 全体会議', ALL_TEAM, '公民館 会議室', '予定', '', now],
    ['', d(2027, 1, 31), '', '', 'メインビジュアル決定', 'デザイン', '', '予定', '', now],
    ['', d(2027, 2, 15), '', '', '出店者募集 開始', 'マルシェ・ボランティア', '', '予定', '', now],
    ['', d(2027, 3, 1), '', '', 'SNS告知スタート', 'SNS・広報', '', '予定', '', now],
    ['', d(2027, 4, 10), '', '', 'ポスター・チラシ入稿', 'デザイン', '', '予定', '', now],
    ['', d(2027, 5, 15), '13:00', '14:30', 'ボランティア説明会', 'マルシェ・ボランティア', '公民館 ホール', '予定', '', now],
    ['', d(2027, 6, 20), '18:00', '21:00', '通しリハーサル', '構成考案', '本番会場', '予定', '', now],
    ['', d(2027, 7, 1), '17:00', '20:00', '前日準備・会場設営', ALL_TEAM, '本番会場', '予定', '', now],
    ['', d(2027, 7, 2), '18:00', '21:00', '本番 七〇二怪談2027', ALL_TEAM, '本番会場', '予定', '', now],
    ['', d(2027, 7, 3), '10:00', '12:00', '片付け・反省会', ALL_TEAM, '本番会場', '予定', '', now]
  ], created, skipped);
  if (sc.created) {
    fillIds_(sc.sheet, 'S', ss);
    sc.sheet.getRange(2, 2, 300, 1).setNumberFormat('yyyy/MM/dd');
    sc.sheet.getRange(2, 3, 300, 2).setNumberFormat('H:mm');
    sc.sheet.getRange(2, 10, 300, 1).setNumberFormat('yyyy/MM/dd HH:mm');
    sc.sheet.getRange(2, 6, 300, 1).setDataValidation(listRule_(teamList));
    sc.sheet.getRange(2, 8, 300, 1).setDataValidation(listRule_(SCH_STATUS));
    sc.sheet.setColumnWidth(5, 240);
    sc.sheet.setColumnWidth(6, 170);
  }

  // 4. タスク
  const tk = ensureSheet_(ss, SH.TASKS, KINDS.task.headers, [
    ['', '構成考案', '語り手の候補を5名リストアップする', '佐藤', d(2027, 1, 10), '進行中', 'サンプル', '', now, now],
    ['', '構成考案', '当日の進行表のたたき台を作る', '', d(2027, 2, 28), '未着手', 'サンプル', '', now, now],
    ['', '構成考案', '会場の音響・照明設備を確認する', '', d(2026, 12, 20), '未着手', 'サンプル', '', now, now],
    ['', 'SNS・広報', 'Instagramアカウントを開設する', '鈴木', d(2026, 12, 25), '進行中', 'サンプル', '', now, now],
    ['', 'SNS・広報', '告知スケジュール案を作る', '', d(2027, 1, 31), '未着手', 'サンプル', '', now, now],
    ['', 'SNS・広報', '公式ハッシュタグを決める', '鈴木', d(2026, 12, 14), '完了', 'サンプル', '', now, now],
    ['', 'デザイン', 'メインビジュアルのラフを3案出す', '田中', d(2027, 1, 20), '未着手', 'サンプル', '', now, now],
    ['', 'デザイン', 'ポスターとチラシのサイズを決める', '', d(2026, 12, 19), '未着手', 'サンプル', '', now, now],
    ['', 'デザイン', 'ロゴ案を作る', '田中', d(2026, 12, 10), '完了', 'サンプル', '', now, now],
    ['', 'マルシェ・ボランティア', '出店者募集要項を作成する', '高橋', d(2027, 1, 31), '未着手', 'サンプル', '', now, now],
    ['', 'マルシェ・ボランティア', 'ボランティア保険の加入方法を確認する', '', d(2027, 2, 15), '保留', 'サンプル', '', now, now],
    ['', 'マルシェ・ボランティア', '前回の出店者リストを整理する', '高橋', d(2026, 12, 12), '完了', 'サンプル', '', now, now]
  ], created, skipped);
  if (tk.created) {
    fillIds_(tk.sheet, 'T', ss);
    tk.sheet.getRange(2, 2, 500, 1).setDataValidation(listRule_(teamList));
    tk.sheet.getRange(2, 5, 500, 1).setNumberFormat('yyyy/MM/dd');
    tk.sheet.getRange(2, 6, 500, 1).setDataValidation(listRule_(TASK_STATUS));
    tk.sheet.getRange(2, 9, 500, 2).setNumberFormat('yyyy/MM/dd HH:mm');
    tk.sheet.setColumnWidth(2, 170);
    tk.sheet.setColumnWidth(3, 300);
    tk.sheet.setColumnWidth(8, 240);
  }

  // 5. 議事録（内容は1つのセルに改行して入力：Alt+Enter / ⌘+Enter）
  const minutesText = [
    '■全体',
    '・次回会議は1月18日（月）19時から',
    '・会場の下見に行く日程を決める',
    '■構成考案チーム',
    '・語り手の候補を5名リストアップする（担当：佐藤）1/10まで',
    '・当日の進行表のたたき台を作る',
    '■SNS・広報',
    '・Instagramアカウントを開設する @鈴木',
    '・告知開始は3月1日からとする',
    '■その他',
    '【デザイン】メインビジュアルのラフを3案出す 1/20まで',
    '・ポスター掲示のお願い先をリストにする',
    '・出店者募集要項を作成する 担当：高橋',
    '・ボランティア説明会は5/15に実施',
    '・BGMと照明のイメージを共有する',
    '・会場の備品を確認する'
  ].join('\n');
  const mn = ensureSheet_(ss, SH.MINUTES, ['ID', '日付', '会議名', '内容', '状態', '振り分け日時', 'メモ'], [
    ['', d(2026, 12, 14), '第1回 全体会議', minutesText, '未処理', '', 'サンプル']
  ], created, skipped);
  if (mn.created) {
    fillIds_(mn.sheet, 'M', ss);
    mn.sheet.getRange(2, 2, 300, 1).setNumberFormat('yyyy/MM/dd');
    mn.sheet.getRange(2, 5, 300, 1).setDataValidation(listRule_(MINUTES_STATUS));
    mn.sheet.getRange(2, 6, 300, 1).setNumberFormat('yyyy/MM/dd HH:mm');
    mn.sheet.setColumnWidth(3, 180);
    mn.sheet.setColumnWidth(4, 480);
    mn.sheet.getRange(2, 4, 300, 1).setWrap(true).setVerticalAlignment('top');
  }

  // 6. お知らせ
  const nt = ensureSheet_(ss, SH.NOTICES, KINDS.notice.headers, [
    ['', ALL_TEAM, '重要', '第2回全体会議は1月18日（月）19時〜', '場所は公民館 会議室です。各チーム、進捗を1分で報告できるように準備してください。', now, true],
    ['', ALL_TEAM, '通常', '共有フォルダの場所', '資料タブの「共有フォルダ」から開けます。ファイル名は「日付_チーム_内容」でお願いします。', new Date(now.getTime() - 3 * 86400000), true],
    ['', 'SNS・広報', '通常', '投稿前のチェック', '投稿文は公開前にリーダーが確認します。画像はデザインチームの最新版を使ってください。', new Date(now.getTime() - 2 * 3600000), true],
    ['', 'デザイン', '通常', '素材の形式', 'ロゴ・ビジュアルは PNG と元データの両方を共有フォルダへ。', new Date(now.getTime() - 5 * 86400000), true]
  ], created, skipped);
  if (nt.created) {
    fillIds_(nt.sheet, 'N', ss);
    nt.sheet.getRange(2, 2, 300, 1).setDataValidation(listRule_(teamList));
    nt.sheet.getRange(2, 3, 300, 1).setDataValidation(listRule_(IMPORTANCE));
    nt.sheet.getRange(2, 6, 300, 1).setNumberFormat('yyyy/MM/dd HH:mm');
    nt.sheet.getRange(2, 7, 4, 1).insertCheckboxes().setValues([[true], [true], [true], [true]]);
    nt.sheet.setColumnWidth(4, 260);
    nt.sheet.setColumnWidth(5, 420);
    nt.sheet.getRange(2, 5, 300, 1).setWrap(true);
  }

  // 7. 資料リンク
  const mt = ensureSheet_(ss, SH.MATERIALS, ['資料名', 'チーム', '種別', 'URL', '説明'], [
    ['企画書', ALL_TEAM, 'PDF', 'https://example.com/plan.pdf', 'イベントの目的・概要・予算の考え方'],
    ['共有フォルダ', ALL_TEAM, 'フォルダ', 'https://example.com/folder', '各チームの作業ファイル置き場'],
    ['告知文テンプレート', 'SNS・広報', '文書', 'https://example.com/sns-template', '投稿文のひな形'],
    ['出店者募集要項（案）', 'マルシェ・ボランティア', '文書', 'https://example.com/marche', '出店条件・申込方法']
  ], created, skipped);
  if (mt.created) {
    mt.sheet.getRange(2, 2, 300, 1).setDataValidation(listRule_(teamList));
    mt.sheet.setColumnWidth(1, 200);
    mt.sheet.setColumnWidth(2, 170);
    mt.sheet.setColumnWidth(4, 300);
    mt.sheet.setColumnWidth(5, 300);
  }

  ['シート1', 'Sheet1'].forEach(nm => {
    const sh = ss.getSheetByName(nm);
    if (sh && sh.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sh);
  });

  invalidate_();
  notify_(
    '作成：' + (created.length ? created.join('、') : 'なし') +
    (skipped.length ? '\nデータがあるため変更せず：' + skipped.join('、') : '') +
    '\n\n合言葉は「チーム」シート（各チーム）と「設定」シート（閲覧合言葉・管理者合言葉）に自動で入れました。必要なら書き換えてください。'
  );
}

function ensureSheet_(ss, name, headers, rows, created, skipped) {
  let sheet = ss.getSheetByName(name);
  if (sheet && sheet.getLastRow() > 1) {
    skipped.push(name);
    return { sheet, created: false };
  }
  if (!sheet) sheet = ss.insertSheet(name);
  sheet.clear();
  const data = [headers].concat(rows);
  sheet.getRange(1, 1, data.length, headers.length).setValues(data);
  sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#111111').setFontColor('#ffffff');
  sheet.setFrozenRows(1);
  created.push(name);
  return { sheet, created: true };
}

function fillIds_(sheet, prefix, ss) {
  const n = sheet.getLastRow() - 1;
  if (n < 1) return;
  const ids = [];
  for (let i = 0; i < n; i++) ids.push([newId_(prefix, ss)]);
  sheet.getRange(2, 1, n, 1).setValues(ids);
}

function listRule_(list) {
  return SpreadsheetApp.newDataValidation().requireValueInList(list, true).setAllowInvalid(false).build();
}
