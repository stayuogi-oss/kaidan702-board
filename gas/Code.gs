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
  MATERIALS: '資料リンク',
  REPORTS: '週報',
  REQUESTS: 'お願い',
  BUDGET: '予算',
  PHASES: '全体スケジュール',
  DECISIONS: '決定事項'
};

const ALL_TEAM = '全体';
const ADMIN_LABEL = '事務局（全チーム）';
const ALL_ALIASES = ['全体', '共通', '全員', '全チーム', '事務局', '運営', '全体共有', '連絡事項'];

const EVENT_STATUS = ['予定通り', '変更あり', '中止・延期'];
const TASK_STATUS = ['候補', '未着手', '進行中', '保留', '完了', '中止'];
const SCH_STATUS = ['予定', '進行中', '完了', '延期', '中止'];
const IMPORTANCE = ['緊急', '重要', '通常'];
const MINUTES_STATUS = ['未処理', '一部振り分け', '振り分け済'];
const ASK_STATUS = ['なし', '未対応', '対応済み'];
const REQ_STATUS = ['未対応', '対応中', '完了', '見送り'];
const BUDGET_STATUS = ['検討中', '見込み', '確定', '支払済'];
const BUDGET_KIND = ['支出', '収入'];
const YEN_MAX = 100000000;
/** 議事録の振り分けで「全体」と判定するキーワード */
const ALL_KEYWORDS = ['長泉寺', '本堂', '住職', 'お寺', '予算', '会計', '全体会議', '反省会', '振り返り', '前日準備', '設営'];
const PALETTE = ['#0047ab', '#6a1b9a', '#0b6b2e', '#c75000', '#8a4b00', '#006d77'];

const DEFAULT_TEAMS = [
  {
    name: '構成考案', role: 'イベントの中身を考えるチーム。座席・会場の配置、タイムスケジュール、第1部・第2部の構成、中休みの企画、出演者対応、オーディションなど、イベントの土台を担当。', members: '',
    aliases: '構成考案チーム,構成,構成チーム',
    keywords: 'ゲスト,スペシャルゲスト,出演依頼,出演,出演者,怪談師,語り手,オーディション,審査,審査員,応募者,座談会,演目,演出,進行,進行表,台本,司会,順番,午前の部,午後の部,第1部,第2部,照明,音響,暗転,リハーサル,リハ,BGM,夜馬裕,オダギリダイキ,座席,会場配置,配置,タイムスケジュール,中休み,出演者対応',
    color: '#0047ab'
  },
  {
    name: 'SNS・広報', role: 'イベントを外に知ってもらうチーム。Instagram・Xの更新、年間の投稿計画、出演者・出店者の紹介、チケット販売の告知、風鈴祭の紹介など。今年は早い段階から計画的に告知する。', members: '',
    aliases: 'SNS,広報,SNS広報,広報チーム',
    keywords: '告知,告知文,投稿,X,Twitter,Instagram,インスタ,TikTok,YouTube,LINE,ハッシュタグ,拡散,宣伝,プレスリリース,取材,メディア,新聞,ラジオ,テレビ,掲示,ポスター掲示,チラシ配布,フォロワー,ストーリーズ,アカウント,チケット,予約,前売り,販売,申込フォーム,投稿計画,年間の投稿計画,風鈴祭,出演者紹介,出店者紹介',
    color: '#6a1b9a'
  },
  {
    name: 'デザイン', role: 'イベントの見た目と世界観を作るチーム。ポスター・チラシ・チケット・グッズ・パンフレット・フォトスポットなど、七〇二怪談らしい雰囲気を大切にデザインを担当。', members: '',
    aliases: 'デザインチーム',
    keywords: 'ロゴ,ポスター,チラシ,フライヤー,看板,案内看板,パンフ,パンフレット,イラスト,バナー,メインビジュアル,ビジュアル,グッズ,Tシャツ,ステッカー,入稿,印刷,装飾,配色,フォント,ラフ,チケットデザイン,フォトスポット,世界観',
    color: '#0b6b2e'
  },
  {
    name: 'マルシェ・ボランティア', role: 'イベントを現場で支えるチーム。会場レイアウト、ボランティアの募集・対応、学校との連絡、出店者の選定・連絡などを担当。', members: '',
    aliases: 'マルシェ,ボランティア,マルシェボランティア',
    keywords: 'マルシェ,出店,出店者,キッチンカー,物販,飲食,テント,ブース,配置図,ボランティア募集,当日スタッフ,スタッフ,シフト,説明会,受付,誘導,保険,保健所,ゴミ,駐車場,備品,募集要項,会場レイアウト,レイアウト,学校,ボランティア対応,出店者の選定',
    color: '#c75000'
  }
];

/** アプリから編集できるシートの定義 */
const KINDS = {
  task: {
    sheet: SH.TASKS, prefix: 'T',
    headers: ['ID', 'チーム', 'タスク', '担当', '期限', '状態', '出典', 'メモ', '作成日時', '更新日時', '詳細', '結果', '完了日', '開始日'],
    ensureCols: ['詳細', '結果', '完了日', '開始日'],
    fields: {
      team: { col: 'チーム', type: 'team', label: 'チーム' },
      title: { col: 'タスク', type: 'text', max: 200, required: true, label: 'タスク内容' },
      detail: { col: '詳細', type: 'text', max: 1000, label: '内容・詳細' },
      result: { col: '結果', type: 'text', max: 1000, label: '結果・決まったこと' },
      owner: { col: '担当', type: 'text', max: 40, label: '担当' },
      start: { col: '開始日', type: 'date', label: '開始日' },
      due: { col: '期限', type: 'date', label: '締め切り' },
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
    headers: ['ID', 'チーム', '重要度', '見出し', '本文', '更新日時', '表示', '添付'],
    ensureCols: ['添付'],
    fields: {
      team: { col: 'チーム', type: 'team', label: 'チーム' },
      importance: { col: '重要度', type: 'enum', list: IMPORTANCE, def: '通常', label: '重要度' },
      title: { col: '見出し', type: 'text', max: 120, required: true, label: '見出し' },
      body: { col: '本文', type: 'text', max: 2000, label: '本文' },
      visible: { col: '表示', type: 'bool', label: '表示' },
      files: { col: '添付', type: 'files', label: '添付ファイル' }
    }
  },
  report: {
    sheet: SH.REPORTS, prefix: 'R', autoCreate: true,
    headers: ['ID', '週', 'チーム', '進んだこと', '次にやること', '相談・困りごと', '対応', '対応メモ', '作成日時', '更新日時'],
    fields: {
      week: { col: '週', type: 'date', required: true, label: '週' },
      team: { col: 'チーム', type: 'team', label: 'チーム' },
      done: { col: '進んだこと', type: 'text', max: 1000, label: '進んだこと' },
      next: { col: '次にやること', type: 'text', max: 1000, label: '次にやること' },
      ask: { col: '相談・困りごと', type: 'text', max: 1000, label: '相談・困りごと' },
      status: { col: '対応', type: 'enum', list: ASK_STATUS, def: 'なし', label: '対応' },
      reply: { col: '対応メモ', type: 'text', max: 1000, label: '対応メモ' }
    }
  },
  request: {
    sheet: SH.REQUESTS, prefix: 'Q', autoCreate: true,
    ownerCol: '依頼元', teamCols: ['依頼元', '依頼先'], fixedCols: ['依頼元', '依頼先'],
    headers: ['ID', '依頼元', '依頼先', '内容', '期限', '状態', '返事', '作成日時', '更新日時'],
    fields: {
      from: { col: '依頼元', type: 'team', label: 'お願いするチーム' },
      to: { col: '依頼先', type: 'team', label: 'お願いされるチーム' },
      title: { col: '内容', type: 'text', max: 300, required: true, label: 'お願いの内容' },
      due: { col: '期限', type: 'date', label: '期限' },
      status: { col: '状態', type: 'enum', list: REQ_STATUS, def: '未対応', label: '状態' },
      reply: { col: '返事', type: 'text', max: 1000, label: '返事' }
    }
  },
  decision: {
    sheet: SH.DECISIONS, prefix: 'D', autoCreate: true,
    headers: ['ID', '日付', 'チーム', '内容', '決めた場', '関連タスク', '作成日時', '更新日時'],
    fields: {
      date: { col: '日付', type: 'date', required: true, label: '日付' },
      team: { col: 'チーム', type: 'team', label: 'チーム' },
      title: { col: '内容', type: 'text', max: 500, required: true, label: '決まったこと' },
      place: { col: '決めた場', type: 'text', max: 80, label: '決めた場' },
      related: { col: '関連タスク', type: 'text', max: 200, label: '関連タスク' }
    }
  },
  budget: {
    sheet: SH.BUDGET, prefix: 'B', autoCreate: true,
    headers: ['ID', 'チーム', '項目', '見込み（少なめ）', '見込み（多め）', '実際の金額', '状態', 'メモ', '作成日時', '更新日時', '区分'],
    ensureCols: ['区分'],
    fields: {
      team: { col: 'チーム', type: 'team', label: 'チーム' },
      kind: { col: '区分', type: 'enum', list: BUDGET_KIND, def: '支出', label: '区分' },
      title: { col: '項目', type: 'text', max: 120, required: true, label: '項目' },
      low: { col: '見込み（少なめ）', type: 'yen', label: '見込み（少なめ）' },
      high: { col: '見込み（多め）', type: 'yen', label: '見込み（多め）' },
      actual: { col: '実際の金額', type: 'yen', label: '実際の金額' },
      status: { col: '状態', type: 'enum', list: BUDGET_STATUS, def: '見込み', label: '状態' },
      memo: { col: 'メモ', type: 'text', max: 500, label: 'メモ' }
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
  registerFromMinutes: (a) => registerFromMinutes(a[0], a[1]),
  getLeaderSecrets: (a) => getLeaderSecrets(a[0]),
  saveTeamInfo: (a) => saveTeamInfo(a[0], a[1]),
  uploadAttachment: (a) => uploadAttachment(a[0], a[1]),
  getAttachment: (a) => getAttachment(a[0])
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
    contact: text_(g('問い合わせ先').d, 300),
    venue: text_(g('会場').d, 100),
    budgetNote: text_(g('予算の前提').d, 1000)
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
    start: dateIso_(r.v['開始日'], r.d['開始日'], tz),
    status: oneOf_(text_(r.d['状態'], 10), TASK_STATUS, '未着手'),
    source: text_(r.d['出典'], 120),
    memo: text_(r.d['メモ'], 1000),
    detail: text_(r.d['詳細'], 1000),
    result: text_(r.d['結果'], 1000),
    doneDate: dateIso_(r.v['完了日'], r.d['完了日'], tz)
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
        files: parseFiles_(r.d['添付']),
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

  const reports = readTable_(ss.getSheetByName(SH.REPORTS)).map(r => {
    const ask = text_(r.d['相談・困りごと'], 1000);
    let st = oneOf_(text_(r.d['対応'], 10), ASK_STATUS, 'なし');
    if (ask && st === 'なし') st = '未対応';
    if (!ask) st = 'なし';
    const ms = toMs_(r.v['更新日時']);
    return {
      id: text_(r.d['ID'], 40),
      week: dateIso_(r.v['週'], r.d['週'], tz),
      team: teamOf_(r.d['チーム'], teams),
      done: text_(r.d['進んだこと'], 1000),
      next: text_(r.d['次にやること'], 1000),
      ask: ask,
      status: st,
      reply: text_(r.d['対応メモ'], 1000),
      updated: ms ? Utilities.formatDate(new Date(ms), tz, 'M/d H:mm') : ''
    };
  }).filter(x => x.done || x.next || x.ask)
    .sort((a, b) => cmp_(b.week || '', a.week || ''))
    .slice(0, 120);

  const requests = readTable_(ss.getSheetByName(SH.REQUESTS)).map(r => {
    const ms = toMs_(r.v['更新日時']);
    return {
      id: text_(r.d['ID'], 40),
      from: teamOf_(r.d['依頼元'], teams),
      to: teamOf_(r.d['依頼先'], teams),
      title: text_(r.d['内容'], 300),
      due: dateIso_(r.v['期限'], r.d['期限'], tz),
      status: oneOf_(text_(r.d['状態'], 10), REQ_STATUS, '未対応'),
      reply: text_(r.d['返事'], 1000),
      updated: ms ? Utilities.formatDate(new Date(ms), tz, 'M/d H:mm') : ''
    };
  }).filter(x => x.title)
    .sort((a, b) => cmp_(a.due || '9999', b.due || '9999'));

  const decisions = readTable_(ss.getSheetByName(SH.DECISIONS)).map(r => ({
    id: text_(r.d['ID'], 40),
    date: dateIso_(r.v['日付'], r.d['日付'], tz),
    team: teamOf_(r.d['チーム'], teams),
    title: text_(r.d['内容'], 500),
    place: text_(r.d['決めた場'], 80),
    related: text_(r.d['関連タスク'], 200)
  })).filter(x => x.title)
    .sort((a, b) => cmp_(b.date || '', a.date || ''));

  // 全体スケジュール（月ごとのテーマ）
  const ym = (v, d) => {
    if (isDate_(v)) return Utilities.formatDate(v, tz, 'yyyy-MM');
    const m = String(d || '').normalize('NFKC').match(/(\d{4})\D(\d{1,2})/);
    return m ? m[1] + '-' + pad2_(m[2]) : '';
  };
  const phases = readTable_(ss.getSheetByName(SH.PHASES)).map(r => ({
    period: text_(r.d['時期'], 40),
    from: ym(r.v['開始年月'], r.d['開始年月']),
    to: ym(r.v['終了年月'], r.d['終了年月']) || ym(r.v['開始年月'], r.d['開始年月']),
    theme: text_(r.d['テーマ・節目'], 80),
    deadline: text_(r.d['目安の期限'], 40),
    teams: text_(r.d['主に動くチーム'], 120),
    todo: text_(r.d['この時期までに整えること'], 400),
    caution: text_(r.d['確認・注意点'], 400)
  })).filter(x => x.theme && x.from);

  const budget = readTable_(ss.getSheetByName(SH.BUDGET)).map(r => {
    const num = (k) => { const n = yen_(r.v[k]); return (n === null || n === '') ? null : n; };
    return {
      id: text_(r.d['ID'], 40),
      team: teamOf_(r.d['チーム'], teams),
      title: text_(r.d['項目'], 120),
      low: num('見込み（少なめ）'),
      high: num('見込み（多め）'),
      actual: num('実際の金額'),
      status: oneOf_(text_(r.d['状態'], 10), BUDGET_STATUS, '見込み'),
      kind: oneOf_(text_(r.d['区分'], 5), BUDGET_KIND, '支出'),
      memo: text_(r.d['メモ'], 500)
    };
  }).filter(x => x.title);

  return {
    ok: true,
    generatedAt: Date.now(),
    settings,
    teams: teams.map(t => ({
      name: t.name, leader: t.leader, role: t.role, color: t.color,
      treasurer: t.treasurer, scheduler: t.scheduler, members: t.members
    })),
    requests,
    budget,
    phases,
    decisions,
    allTeam: ALL_TEAM,
    adminLabel: ADMIN_LABEL,
    schedule, tasks, notices, materials, minutes, reports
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

/** チーム情報（リーダー・会計・スケジュール管理者・メンバー）の保存。そのチームのリーダーか事務局 */
function saveTeamInfo(token, info) {
  return guard_(() => {
    const auth = requireAuth_(token);
    info = info || {};
    const ss = getSs_();
    const teams = loadTeams_(ss, false);
    const team = teamOf_(info.team, teams);
    if (!teams.some(t => t.name === team)) throw userError_('チームの指定が正しくありません。');
    assertTeam_(auth, team);
    return withLock_(() => {
      const sheet = ss.getSheetByName(SH.TEAMS);
      if (!sheet) throw userError_('「チーム」シートがありません。');
      ensureColumns_(sheet, ['リーダー', '会計', 'スケジュール管理者', 'メンバー']);
      const hdr = headerMap_(sheet);
      const row = readTable_(sheet).filter(r => String(r.d['チーム名']).trim() === team)[0];
      if (!row) throw userError_('「チーム」シートに「' + team + '」の行がありません。');
      updateRow_(sheet, hdr, row.row, {
        'リーダー': neutralize_(text_(info.leader, 40)),
        '会計': neutralize_(text_(info.treasurer, 40)),
        'スケジュール管理者': neutralize_(text_(info.scheduler, 40)),
        'メンバー': neutralize_(text_(info.members, 300))
      });
      touchLastUpdated_(ss, new Date());
      invalidate_();
      return JSON.stringify({ ok: true, message: '「' + team + '」の情報を保存しました', data: JSON.parse(buildAndCache_()) });
    });
  });
}

/** 足りない見出しを右端に追加する */
function ensureColumns_(sheet, names) {
  const hdr = headerMap_(sheet);
  let col = sheet.getLastColumn();
  names.forEach(n => {
    if (hdr[n]) return;
    col += 1;
    sheet.getRange(1, col).setValue(n).setFontWeight('bold').setBackground('#111111').setFontColor('#ffffff');
  });
}

/** 配布用シートに合言葉を印刷するため、事務局（管理者）だけに合言葉を返す */
function getLeaderSecrets(token) {
  return guard_(() => {
    const auth = requireAuth_(token);
    if (auth.role !== 'admin') throw userError_('合言葉の印刷は、事務局（管理者合言葉）でログインしたときだけできます。');
    const ss = getSs_();
    const v = readSettings_(ss)['閲覧合言葉'];
    return JSON.stringify({
      ok: true,
      view: v ? String(v.d || '').trim() : '',
      teams: loadTeams_(ss, true).map(t => ({ name: t.name, pass: t.pass }))
    });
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

/** 既存の行を編集できるか（お願いは依頼元・依頼先のどちらのリーダーでも可） */
function assertRowTeam_(auth, def, sheet, hdr, row, teams) {
  const cols = def.teamCols || ['チーム'];
  const owners = cols.filter(c => hdr[c]).map(c => teamOf_(sheet.getRange(row, hdr[c]).getDisplayValue(), teams));
  if (!owners.some(t => canEditTeam_(auth, t))) {
    throw userError_('「' + owners.join('」「') + '」のリーダーか事務局だけが編集できます。');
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
    const ownerCol = def.ownerCol || 'チーム';
    if (!id || !def.fixedCols) { if (ownerCol in values) assertTeam_(auth, values[ownerCol]); }
    if (id && def.fixedCols) def.fixedCols.forEach(c => { delete values[c]; });   // 依頼元・依頼先は後から変えない
    if (kind === 'report') normalizeReport_(values, !!id);
    if (kind === 'budget' && values['見込み（少なめ）'] !== '' && values['見込み（多め）'] !== '' &&
        values['見込み（少なめ）'] !== undefined && values['見込み（多め）'] !== undefined &&
        values['見込み（多め）'] < values['見込み（少なめ）']) {
      const t = values['見込み（少なめ）']; values['見込み（少なめ）'] = values['見込み（多め）']; values['見込み（多め）'] = t;
    }
    if (kind === 'request' && !id && values['依頼元'] === values['依頼先']) throw userError_('お願いするチームと、お願いされるチームが同じです。');
    if (kind === 'task' && values['状態'] === '完了') values['完了日'] = values['完了日'] || todayDate_(ss);
    if (kind === 'task' && isDate_(values['開始日']) && isDate_(values['期限']) && values['開始日'] > values['期限']) {
      throw userError_('開始日が締め切りより後になっています。');
    }

    return withLock_(() => {
      const sheet = dataSheet_(ss, def);
      const hdr = headerMap_(sheet);
      let row = 0;
      if (id) {
        row = findRowById_(sheet, hdr, id);
        if (!row) throw userError_('対象の行が見つかりません（シートで削除された可能性があります）。');
        assertRowTeam_(auth, def, sheet, hdr, row, teams);
      }
      const now = new Date();
      if (hdr['更新日時']) values['更新日時'] = now;
      if (row) {
        if (kind === 'notice' && hdr['添付'] && '添付' in values) {
          trashRemovedFiles_(sheet.getRange(row, hdr['添付']).getDisplayValue(), values['添付']);
        }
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
      assertRowTeam_(auth, def, sheet, hdr, row, teams);
      const now = new Date();
      const values = {};
      values[def.fields.status.col] = st;
      if (kind === 'task' && st === '完了') values['完了日'] = todayDate_(ss);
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
      case 'files': v = filesJson_(v); break;
      case 'yen': v = yen_(v); if (v === null) throw userError_(f.label + 'は0〜1億円の数字で入力してください。'); break;
    }
    if (f.required && (v === '' || v == null)) throw userError_(f.label + 'を入力してください。');
    out[f.col] = (typeof v === 'string') ? neutralize_(v) : v;
  });
  return out;
}

/** 週報：相談があれば「未対応」、なければ「なし」に揃える */
function normalizeReport_(values, isUpdate) {
  const val = (k) => String(values[k] == null ? '' : values[k]).replace(/^'/, '').trim();
  if (!isUpdate && !val('進んだこと') && !val('次にやること') && !val('相談・困りごと')) {
    throw userError_('「進んだこと」「次にやること」「相談・困りごと」のどれかを書いてください。');
  }
  if ('相談・困りごと' in values) {
    if (!val('相談・困りごと')) values['対応'] = 'なし';
    else if (!values['対応'] || values['対応'] === 'なし') values['対応'] = '未対応';
  }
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
    const tasks = [], scheds = [], decs = [], skipped = [];

    items.forEach((it, i) => {
      it = it || {};
      try {
        if (!it.team) throw userError_('チームが未選択');
        if (it.kind === 'decision') {
          const dv = cleanRecord_('decision', { date: it.due || date || Utilities.formatDate(new Date(), tzOf_(ss), 'yyyy-MM-dd'),
            team: it.team, title: it.title, place: sourceLabel, related: '' }, teams, false);
          if (!canEditTeam_(auth, dv['チーム'])) throw userError_('「' + dv['チーム'] + '」の登録権限がありません');
          decs.push(dv);
          return;
        }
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
      if (decs.length) appendRows_(ss, KINDS.decision, decs, now);

      const added = tasks.length + scheds.length + decs.length;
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
        ok: true, added, tasks: tasks.length, schedules: scheds.length, decisions: decs.length, skipped,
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
  let decisionMode = false;   // 「■決定事項」などの見出しの下

  lines.forEach((raw, i) => {
    const line = raw.normalize('NFKC').replace(/\t/g, ' ').trim();
    if (!line) return;

    const header = detectHeader_(line, teams);
    if (header !== undefined) {
      decisionMode = /決定|決まった/.test(line) && !header;
      section = header;
      return;
    }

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
      kind: (decisionMode || isDecisionLike_(body)) ? 'decision' : schedLike ? 'schedule' : 'task',
      checked: !!team && (taskLike || schedLike || decisionMode || isDecisionLike_(body))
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
  }).filter(s => s.score > 0);
  const allWords = ALL_KEYWORDS.filter(kw => body.indexOf(kw) >= 0);
  if (allWords.length) scores.push({ team: ALL_TEAM, score: allWords.reduce((n, w) => n + w.length, 0), words: allWords });
  scores.sort((a, b) => b.score - a.score);

  if (!scores.length) return null;
  if (scores.length > 1 && scores[0].score === scores[1].score) {
    return { tie: scores.filter(s => s.score === scores[0].score).map(s => s.team) };
  }
  return { team: scores[0].team, words: scores[0].words.slice(0, 3) };
}

function stripBullet_(s) {
  return s.replace(/^([・･●○◎◯□☐☑✓✔*＊\-–—→⇒>]|\d{1,2}[.)．、]|[①-⑳]|[(（]\d{1,2}[)）])\s*/, '').trim();
}

/** 「〜とする」「〜に決定」など、決まったことを書いた行 */
function isDecisionLike_(s) {
  return /(とする|とします|に決定|で決定|決定した|決定しました|に決まった|に決まりました|ことになった|ことにした|で確定|に確定|確定した)/.test(s);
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
        name: text_(r.d['チーム名'], 40), leader: text_(r.d['リーダー'], 40), role: text_(r.d['役割'], 300),
        treasurer: text_(r.d['会計'], 40), scheduler: text_(r.d['スケジュール管理者'], 40), members: text_(r.d['メンバー'], 300),
        pass: String(r.d['合言葉'] || '').trim(), aliases: splitList_(r.d['呼び名']),
        keywords: splitList_(r.d['キーワード']), color: text_(r.d['色'], 10)
      }))
    : DEFAULT_TEAMS.map(t => ({
        name: t.name, leader: '', role: t.role, pass: '', treasurer: '', scheduler: '', members: t.members || '',
        aliases: splitList_(t.aliases), keywords: splitList_(t.keywords), color: t.color
      }));
  return src.filter(t => t.name && t.name !== ALL_TEAM).map((t, i) => {
    const o = {
      name: t.name, leader: t.leader, role: t.role,
      treasurer: t.treasurer, scheduler: t.scheduler, members: t.members,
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
  let sheet = ss.getSheetByName(def.sheet);
  if (!sheet && def.autoCreate) sheet = createDataSheet_(ss, def);
  if (!sheet) throw userError_('シート「' + def.sheet + '」がありません。メニューの「サンプルシートを作成」を実行してください。');
  if (def.ensureCols) ensureColumns_(sheet, def.ensureCols);   // 以前作ったシートに新しい列を足す
  const hdr = headerMap_(sheet);
  if (!hdr['ID']) throw userError_('シート「' + def.sheet + '」の1行目に「ID」列がありません。');
  return sheet;
}

function createDataSheet_(ss, def) {
  const sheet = ss.insertSheet(def.sheet);
  sheet.getRange(1, 1, 1, def.headers.length).setValues([def.headers])
    .setFontWeight('bold').setBackground('#111111').setFontColor('#ffffff');
  sheet.setFrozenRows(1);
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
  if (col === '日付' || col === '期限' || col === '週' || col === '完了日' || col === '開始日') range.setNumberFormat('yyyy/MM/dd');
  else if (col === '作成日時' || col === '更新日時' || col === '振り分け日時') range.setNumberFormat('yyyy/MM/dd HH:mm');
  else if (col === '開始' || col === '終了') range.setNumberFormat('H:mm');
  else if (col === '見込み（少なめ）' || col === '見込み（多め）' || col === '実際の金額') range.setNumberFormat('#,##0');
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

function todayDate_(ss) {
  const t = Utilities.formatDate(new Date(), tzOf_(ss), 'yyyy-MM-dd').split('-');
  return new Date(Number(t[0]), Number(t[1]) - 1, Number(t[2]));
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

/** 金額：「3万」「30,000円」「３００００」などを整数に。空欄は ''、読めなければ null */
function yen_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return (v >= 0 && v <= YEN_MAX) ? Math.round(v) : null;
  let t = String(v).normalize('NFKC').replace(/[,，\s円¥￥約]/g, '');
  if (t === '') return '';
  let mult = 1;
  if (/万$/.test(t)) { mult = 10000; t = t.replace(/万$/, ''); }
  else if (/千$/.test(t)) { mult = 1000; t = t.replace(/千$/, ''); }
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const n = Math.round(Number(t) * mult);
  return (n >= 0 && n <= YEN_MAX) ? n : null;
}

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
    .addItem('全体スケジュールとやること候補を入れる（12/22版）', 'loadEventPlan2027')
    .addItem('チームの担当・メンバーを入れる（初回ミーティング）', 'loadTeamInfo2027')
    .addItem('予算の項目候補を入れる', 'loadBudgetCandidates2027')
    .addItem('2027年予算を入れる', 'loadBudget2027')
    .addItem('添付ファイルの準備（最初に1回）', 'setupAttachmentFolder')
    .addItem('チーム別の計画をタスクに入れる（開始日も入れる）', 'loadTeamPlans2027')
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
  [[SH.TASKS, 'T'], [SH.SCHEDULE, 'S'], [SH.NOTICES, 'N'], [SH.MINUTES, 'M'], [SH.REPORTS, 'R'], [SH.REQUESTS, 'Q'], [SH.BUDGET, 'B'], [SH.DECISIONS, 'D']].forEach(p => {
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
    const prefixes = { [SH.TASKS]: 'T', [SH.SCHEDULE]: 'S', [SH.NOTICES]: 'N', [SH.MINUTES]: 'M', [SH.REPORTS]: 'R', [SH.REQUESTS]: 'Q', [SH.BUDGET]: 'B', [SH.DECISIONS]: 'D' };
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
    ['開催日', d(2027, 7, 25)],
    ['全体ステータス', '予定通り'],
    ['運営からのお知らせ', ''],
    ['最終更新日時', now],
    ['問い合わせ先', '事務局（代表：〇〇）'],
    ['管理者合言葉', 'admin-' + rnd()],
    ['閲覧合言葉', 'view-' + rnd()],
    ['会場', planData_().venue]
  ], created, skipped);
  if (st.created) {
    st.sheet.getRange('B3').setNumberFormat('yyyy/MM/dd');
    st.sheet.getRange('B6').setNumberFormat('yyyy/MM/dd HH:mm');
    st.sheet.getRange('B4').setDataValidation(listRule_(EVENT_STATUS));
    st.sheet.setColumnWidth(1, 150);
    st.sheet.setColumnWidth(2, 460);
    st.sheet.getRange('A12').setValue('※「閲覧合言葉」は運営メンバー全員用（空欄にすると誰でも閲覧可）。「管理者合言葉」は事務局用（全チームを編集可）。このシートは運営の編集者以外に共有しないでください。')
      .setFontColor('#a00000');
  }

  // 2. チーム
  const tm = ensureSheet_(ss, SH.TEAMS, ['チーム名', 'リーダー', '役割', '合言葉', '呼び名', 'キーワード', '色', '会計', 'スケジュール管理者', 'メンバー'],
    DEFAULT_TEAMS.map(t => [t.name, '', t.role, t.name.slice(0, 2) + '-' + rnd(), t.aliases, t.keywords, t.color, '', '', t.members || '']),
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
  const sc = ensureSheet_(ss, SH.SCHEDULE, KINDS.schedule.headers, planScheduleRows_(now), created, skipped);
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
  const tk = ensureSheet_(ss, SH.TASKS, KINDS.task.headers, planTaskRows_(now), created, skipped);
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
    '・次回会議は1月17日（日）19時から',
    '・長泉寺さんに本堂の使用についてご相談する',
    '■構成考案チーム',
    '・スペシャルゲストの候補を3名挙げる（担当：佐藤）1/10まで',
    '・オーディションの審査方法を考える',
    '■SNS・広報',
    '・Instagramアカウントを開設する @鈴木',
    '・告知開始は3月1日からとする',
    '■その他',
    '【デザイン】メインビジュアルのラフを3案出す 1/20まで',
    '・ポスター掲示のお願い先をリストにする',
    '・出店者募集要項を作成する 担当：高橋',
    '・ボランティア説明会は6/13に実施',
    '・座談会のテーマ案を出す',
    '・チケットの予約方法を決める',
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
  const nt = ensureSheet_(ss, SH.NOTICES, KINDS.notice.headers, planNoticeRows_(now), created, skipped);
  if (nt.created) {
    fillIds_(nt.sheet, 'N', ss);
    nt.sheet.getRange(2, 2, 300, 1).setDataValidation(listRule_(teamList));
    nt.sheet.getRange(2, 3, 300, 1).setDataValidation(listRule_(IMPORTANCE));
    nt.sheet.getRange(2, 6, 300, 1).setNumberFormat('yyyy/MM/dd HH:mm');
    const nn = nt.sheet.getLastRow() - 1;
    if (nn > 0) nt.sheet.getRange(2, 7, nn, 1).insertCheckboxes().setValues(Array(nn).fill([true]));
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

  // 8. 週報（リーダーが毎週書く）
  const rp = ensureSheet_(ss, SH.REPORTS, KINDS.report.headers, [], created, skipped);
  if (rp.created) {
    rp.sheet.getRange(2, 2, 500, 1).setNumberFormat('yyyy/MM/dd');
    rp.sheet.getRange(2, 3, 500, 1).setDataValidation(listRule_(teamList));
    rp.sheet.getRange(2, 7, 500, 1).setDataValidation(listRule_(ASK_STATUS));
    rp.sheet.getRange(2, 9, 500, 2).setNumberFormat('yyyy/MM/dd HH:mm');
    rp.sheet.getRange(2, 4, 500, 5).setWrap(true);
    [4, 5, 6, 8].forEach(c => rp.sheet.setColumnWidth(c, 260));
  }

  // 9. お願い（チーム間の依頼）
  const rq = ensureSheet_(ss, SH.REQUESTS, KINDS.request.headers, [], created, skipped);
  if (rq.created) {
    rq.sheet.getRange(2, 2, 500, 2).setDataValidation(listRule_(teamList));
    rq.sheet.getRange(2, 5, 500, 1).setNumberFormat('yyyy/MM/dd');
    rq.sheet.getRange(2, 6, 500, 1).setDataValidation(listRule_(REQ_STATUS));
    rq.sheet.getRange(2, 8, 500, 2).setNumberFormat('yyyy/MM/dd HH:mm');
    rq.sheet.setColumnWidth(4, 320);
    rq.sheet.setColumnWidth(7, 280);
  }

  // 全体スケジュール（月ごとのテーマ）
  if (!ss.getSheetByName(SH.PHASES) && writePhases_(ss)) created.push(SH.PHASES);

  // 10. 予算
  const bg = ensureSheet_(ss, SH.BUDGET, KINDS.budget.headers, budgetCandidateRows_(now), created, skipped);
  if (bg.created) {
    fillIds_(bg.sheet, 'B', ss);
    formatBudgetSheet_(bg.sheet, teamList);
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

/* ============================================================
 *  七〇二怪談2027 全体スケジュール（12/22 キックオフ版）
 *  データ本体は非公開の PlanData.gs（運営の内部資料のため GitHub には置かない）
 *  ・節目は日付が「目安」。期間の終わりの日に置き、備考に目安と完了の基準を書く
 *  ・やること候補は状態「候補」で入れる（期限・担当なし）。話し合って決まったら「採用」する
 * ============================================================ */
/** 計画データは非公開ファイル PlanData.gs（GitHubには置かない）から読む。なければ空 */
function planData_() {
  const d = (typeof PLAN_DATA !== 'undefined' && PLAN_DATA) ? PLAN_DATA : {};
  return {
    venue: d.venue || '',
    eventDate: d.eventDate || null,
    schedule: d.schedule || [],
    phases: d.phases || [],
    teamPlans: d.teamPlans || [],
    budget2027: d.budget2027 || [],
    budget2027Note: d.budget2027Note || '',
    candidates: d.candidates || [],
    notices: d.notices || []
  };
}
const PLAN_MARK = '全体スケジュール';          // 予定の備考の先頭に付ける印
const CAND_MARK = 'やること候補';               // タスクの出典
const OLD_PLAN_MARK = '準備計画';               // 以前の仮の計画（入れ替えで消す）




// 以前のサンプル・仮の計画の見分け用
const OLD_SAMPLE_SCHEDULE = ['第1回 全体会議', '会場の下見', '語り手候補リスト提出', '第2回 全体会議', 'メインビジュアル決定', '出店者募集 開始', 'SNS告知スタート', 'ポスター・チラシ入稿', 'ボランティア説明会', '通しリハーサル', '前日準備・会場設営', '本番 七〇二怪談2027', '片付け・反省会'];
const OLD_SAMPLE_NOTICES = ['第2回全体会議は1月18日（月）19時〜', '共有フォルダの場所', '投稿前のチェック', '素材の形式'];

function planScheduleRows_(now) {
  return planData_().schedule.map(p => ['', new Date(p[0], p[1] - 1, p[2]), '', '', p[3], p[4], '', p[5], PLAN_MARK + '（' + p[6] + '）', now]);
}

function planTaskRows_(now) {
  return planData_().candidates.map(c => ['', c[0], c[2], '', '', '候補', CAND_MARK, '分類：' + c[1] + (c[3] ? '／' + c[3] : ''), now, now]);
}

function planNoticeRows_(now) {
  return planData_().notices.map(p => ['', p[0], p[1], p[2], p[3], now, true]);
}

/**
 * メニュー「全体スケジュールとやること候補を入れる（12/22版）」
 *  ・開催日（7/25）と会場を設定
 *  ・以前の仮の計画・サンプルを消し、全体スケジュールの節目とやること候補を入れる
 *  ・何度押しても重複しない。リーダーが「採用」したり状態を変えたりした行はそのまま残す
 *  ・チームの「役割」を更新し、「キーワード」を追加（チーム名・リーダー・合言葉は変えない）
 */
function loadEventPlan2027() {
  assertOwner_();
  if (!planData_().schedule.length && !planData_().candidates.length) {
    notify_('計画データ（PlanData.gs）が見つかりません。\nApps Script に「PlanData.gs」を追加して保存してから、もう一度実行してください。');
    return;
  }
  let ui = null;
  try { ui = SpreadsheetApp.getUi(); } catch (e) { /* エディタから実行 */ }
  if (ui) {
    const ans = ui.alert('全体スケジュールとやること候補を入れます',
      '・開催日と会場を PlanData.gs の内容にします\n' +
      '・以前の仮の準備計画とサンプルを消し、12/22版の全体スケジュール（節目' + planData_().schedule.length + '件）とやること候補（' + planData_().candidates.length + '件）を入れます\n' +
      '・すでに「採用」したタスクや、状態を変えた行はそのまま残ります。手で入れたデータも残ります\n\n実行しますか？',
      ui.ButtonSet.OK_CANCEL);
    if (ans !== ui.Button.OK) return;
  }

  const ss = getSs_();
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', ss.getId());
  const now = new Date();
  const counts = withLock_(() => {
    const pd = planData_();
    if (pd.eventDate) setSetting_(ss, '開催日', new Date(pd.eventDate[0], pd.eventDate[1] - 1, pd.eventDate[2]), 'yyyy/MM/dd');
    if (pd.venue) setSetting_(ss, '会場', pd.venue);
    const teams = loadTeams_(ss, false);

    // 以前の仮の計画・サンプル・未着手のままの候補を削除（手を付けたものは残す）
    removeRows_(ss.getSheetByName(SH.TASKS), r => {
      const src = String(r.d['出典']).trim(), st = String(r.d['状態']).trim();
      return src === 'サンプル' || (src === OLD_PLAN_MARK && (st === '未着手' || st === '')) || (src === CAND_MARK && st === '候補');
    });
    removeRows_(ss.getSheetByName(SH.SCHEDULE), r => {
      const note = String(r.d['備考']), st = String(r.d['状態']).trim();
      return OLD_SAMPLE_SCHEDULE.indexOf(String(r.d['内容']).trim()) >= 0 ||
        note.indexOf(OLD_PLAN_MARK) === 0 || (note.indexOf(PLAN_MARK) === 0 && (st === '予定' || st === '完了'));
    });
    const planNoticeTitles = planData_().notices.map(p => p[2]).concat(['七〇二怪談2027 開催概要', '今年度は各チームのリーダーが中心になって進めます', '全体スケジュール（月ごとの目標）']);
    removeRows_(ss.getSheetByName(SH.NOTICES), r =>
      OLD_SAMPLE_NOTICES.concat(planNoticeTitles).indexOf(String(r.d['見出し']).trim()) >= 0);
    removeRows_(ss.getSheetByName(SH.MINUTES), r => r.d['メモ'] === 'サンプル');
    removeRows_(ss.getSheetByName(SH.MATERIALS), r => /^https:\/\/example\.com\//.test(String(r.d['URL'])));

    // 以前作った「タスク」シートの入力規則に「候補」を足す（ないと書き込みで止まる）
    refreshTaskStatusRule_(ss);

    // すでにあるタスク・予定（採用済みなど）と同じ名前のものは入れない
    const haveTask = {}, haveSch = {};
    readTable_(ss.getSheetByName(SH.TASKS)).forEach(r => { haveTask[teamOf_(r.d['チーム'], teams) + '|' + String(r.d['タスク']).trim()] = true; });
    readTable_(ss.getSheetByName(SH.SCHEDULE)).forEach(r => { haveSch[String(r.d['内容']).trim()] = true; });

    const toObjs = (def, rows) => rows.map(row => {
      const o = {};
      def.headers.forEach((h, i) => { if (i > 0 && row[i] !== undefined) o[h] = row[i]; });
      return o;
    });
    const sch = toObjs(KINDS.schedule, planScheduleRows_(now)).filter(o => !haveSch[o['内容']]);
    const tasks = toObjs(KINDS.task, planTaskRows_(now)).filter(o => !haveTask[o['チーム'] + '|' + o['タスク']]);
    const notices = toObjs(KINDS.notice, planNoticeRows_(now));
    if (sch.length) appendRows_(ss, KINDS.schedule, sch, now);
    if (tasks.length) appendRows_(ss, KINDS.task, tasks, now);
    if (notices.length) appendRows_(ss, KINDS.notice, notices, now);

    // チームの役割・キーワード
    const tsheet = ss.getSheetByName(SH.TEAMS);
    if (tsheet) {
      const hdr = headerMap_(tsheet);
      readTable_(tsheet).forEach(r => {
        const def = DEFAULT_TEAMS.filter(t => t.name === String(r.d['チーム名']).trim())[0];
        if (!def) return;
        if (hdr['役割']) tsheet.getRange(r.row, hdr['役割']).setValue(def.role);
        if (hdr['キーワード']) {
          const merged = splitList_(r.d['キーワード']);
          splitList_(def.keywords).forEach(k => { if (merged.indexOf(k) < 0) merged.push(k); });
          tsheet.getRange(r.row, hdr['キーワード']).setValue(merged.join(','));
        }
      });
    }

    dataSheet_(ss, KINDS.report);
    dataSheet_(ss, KINDS.request);
    writePhases_(ss);
    touchLastUpdated_(ss, now);
    invalidate_();
    return { nS: sch.length, nT: tasks.length, nN: notices.length };
  });

  notify_('全体スケジュールを入れました。\n節目 ' + counts.nS + '件・やること候補 ' + counts.nT + '件・お知らせ ' + counts.nN +
    '件\n\nやること候補は期限・担当なしの「候補」です。各チームで話し合って、ボードのチームページから「採用する」を押し、担当と期限を入れてください。');
}

/** 「タスク」シートの「状態」列の入力規則を、今の状態一覧（候補を含む）に揃える */
function refreshTaskStatusRule_(ss) {
  const sheet = ss.getSheetByName(SH.TASKS);
  if (!sheet) return;
  const hdr = headerMap_(sheet);
  if (!hdr['状態']) return;
  const rows = Math.max(sheet.getMaxRows() - 1, 1);
  sheet.getRange(2, hdr['状態'], rows, 1).setDataValidation(listRule_(TASK_STATUS));
}

const PHASE_HEADERS = ['時期', '開始年月', '終了年月', 'テーマ・節目', '目安の期限', '主に動くチーム', 'この時期までに整えること', '確認・注意点'];

/** 「全体スケジュール」シート（月ごとのテーマ）を PlanData.gs の内容で書き直す */
function writePhases_(ss) {
  const phases = planData_().phases;
  if (!phases.length) return 0;
  let sheet = ss.getSheetByName(SH.PHASES);
  if (!sheet) sheet = ss.insertSheet(SH.PHASES);
  sheet.clear();
  sheet.getRange(1, 1, phases.length + 1, 3).setNumberFormat('@');   // 「2027-01」を日付に変えない
  sheet.getRange(1, 1, phases.length + 1, PHASE_HEADERS.length).setValues([PHASE_HEADERS].concat(phases.map(p => p.slice(0, 8))));
  sheet.getRange(1, 1, 1, PHASE_HEADERS.length).setFontWeight('bold').setBackground('#111111').setFontColor('#ffffff');
  sheet.setFrozenRows(1);
  sheet.getRange(2, 4, phases.length, 5).setWrap(true);
  [4, 7, 8].forEach(c => sheet.setColumnWidth(c, 300));
  return phases.length;
}

function setSetting_(ss, key, value, format) {
  const sheet = ss.getSheetByName(SH.SETTINGS);
  if (!sheet) throw userError_('「設定」シートがありません。');
  let row = findKeyRow_(sheet, key);
  if (!row) {
    row = sheet.getLastRow() + 1;
    sheet.getRange(row, 1).setValue(key);
  }
  const cell = sheet.getRange(row, 2);
  if (format) cell.setNumberFormat(format);
  cell.setValue(value);
}

function removeRows_(sheet, pred) {
  if (!sheet) return 0;
  const rows = readTable_(sheet).filter(pred).map(r => r.row).sort((a, b) => b - a);
  rows.forEach(r => sheet.deleteRow(r));
  return rows.length;
}

/**
 * メニュー「チームの担当・メンバーを入れる（初回ミーティング）」
 *  ・「チーム」シートに 会計／スケジュール管理者／メンバー の列を追加
 *  ・各チームの「役割」を初回ミーティング進行表の担当範囲に更新し、キーワードを追加
 *  ・メンバーの名前はコードに入れない（GitHubで公開されるため）。シートかボードで入力する
 *  ・「お願い」シートがなければ作る
 *  （チーム名・合言葉・色・すでに入っているリーダー等は変えない）
 */
function loadTeamInfo2027() {
  assertOwner_();
  const ss = getSs_();
  const sheet = ss.getSheetByName(SH.TEAMS);
  if (!sheet) throw new Error('「チーム」シートがありません。先に「サンプルシートを作成」を実行してください。');
  let done = 0;
  withLock_(() => {
    ensureColumns_(sheet, ['会計', 'スケジュール管理者', 'メンバー']);
    const hdr = headerMap_(sheet);
    readTable_(sheet).forEach(r => {
      const def = DEFAULT_TEAMS.filter(t => t.name === String(r.d['チーム名']).trim())[0];
      if (!def) return;
      if (hdr['役割']) sheet.getRange(r.row, hdr['役割']).setValue(def.role);
      if (hdr['メンバー'] && !String(r.d['メンバー'] || '').trim()) sheet.getRange(r.row, hdr['メンバー']).setValue(def.members || '');
      if (hdr['リーダー'] && String(r.d['リーダー'] || '').trim() === '（リーダー名）') sheet.getRange(r.row, hdr['リーダー']).setValue('');
      if (hdr['キーワード']) {
        const merged = splitList_(r.d['キーワード']);
        splitList_(def.keywords).forEach(k => { if (merged.indexOf(k) < 0) merged.push(k); });
        sheet.getRange(r.row, hdr['キーワード']).setValue(merged.join(','));
      }
      done++;
    });
    dataSheet_(ss, KINDS.request);
    invalidate_();
  });
  notify_(done + 'チームの担当範囲を入れ、「会計」「スケジュール管理者」「メンバー」の列を用意しました。\nメンバー・リーダー・会計・スケジュール管理者は、この「チーム」シートに直接入力するか、各リーダーがボードのチームページ「チーム情報を編集」から入力してください。\n（名前は公開されるGitHubのコードには入れていません）');
}

/* ============================================================
 *  予算（各チームの「だいたいかかりそう」な金額）
 *  金額は空欄。各チームで「見込み（少なめ）〜（多め）」を入れる
 * ============================================================ */
const BUDGET_CANDIDATES = [
  ['全体', '長泉寺さんへのお礼（会場）'],
  ['全体', '会議・打ち合わせの雑費'],
  ['全体', 'イベント保険'],
  ['構成考案', 'スペシャルゲストの謝礼'],
  ['構成考案', 'ゲストの交通費・宿泊費'],
  ['構成考案', 'オーディション通過者への謝礼・記念品'],
  ['構成考案', '音響・照明機材（レンタル）'],
  ['構成考案', '中休みの企画の材料'],
  ['SNS・広報', 'SNS広告'],
  ['SNS・広報', 'チケット販売の手数料'],
  ['SNS・広報', '告知用の撮影・素材'],
  ['デザイン', 'ポスター・チラシの印刷'],
  ['デザイン', 'チケットの印刷'],
  ['デザイン', 'パンフレットの印刷'],
  ['デザイン', 'グッズの製作'],
  ['デザイン', 'フォトスポット・会場装飾の材料'],
  ['デザイン', '案内看板'],
  ['マルシェ・ボランティア', 'テント・机・椅子のレンタル'],
  ['マルシェ・ボランティア', 'ボランティア保険'],
  ['マルシェ・ボランティア', 'ボランティアの飲み物・食事'],
  ['マルシェ・ボランティア', 'ゴミ袋・消耗品'],
  ['マルシェ・ボランティア', '受付・誘導の備品（名札・案内表示など）']
];

function budgetCandidateRows_(now) {
  return BUDGET_CANDIDATES.map(c => ['', c[0], c[1], '', '', '', '見込み', '', now, now]);
}

function formatBudgetSheet_(sheet, teamList) {
  sheet.getRange(2, 2, 500, 1).setDataValidation(listRule_(teamList));
  sheet.getRange(2, 4, 500, 3).setNumberFormat('#,##0');
  sheet.getRange(2, 7, 500, 1).setDataValidation(listRule_(BUDGET_STATUS));
  sheet.getRange(2, 9, 500, 2).setNumberFormat('yyyy/MM/dd HH:mm');
  sheet.setColumnWidth(2, 170);
  sheet.setColumnWidth(3, 280);
  sheet.setColumnWidth(8, 260);
}

/** メニュー「予算の項目候補を入れる」：まだない項目だけ追加（何度押しても重複しない） */
function loadBudgetCandidates2027() {
  assertOwner_();
  const ss = getSs_();
  const now = new Date();
  let added = 0;
  withLock_(() => {
    let sheet = ss.getSheetByName(SH.BUDGET);
    const isNew = !sheet;
    sheet = dataSheet_(ss, KINDS.budget);
    if (isNew) formatBudgetSheet_(sheet, DEFAULT_TEAMS.map(t => t.name).concat([ALL_TEAM]));
    const teams = loadTeams_(ss, false);
    const have = {};
    readTable_(sheet).forEach(r => { have[teamOf_(r.d['チーム'], teams) + '|' + String(r.d['項目']).trim()] = true; });
    const rows = BUDGET_CANDIDATES.filter(c => !have[c[0] + '|' + c[1]]).map(c => ({
      'チーム': c[0], '項目': c[1], '状態': '見込み'
    }));
    if (rows.length) appendRows_(ss, KINDS.budget, rows, now);
    added = rows.length;
    invalidate_();
  });
  notify_('予算の項目候補を ' + added + ' 件入れました。\n金額は空欄なので、各チームで「見込み（少なめ）」「見込み（多め）」を入れてください（ボードの「予算」タブからも入力できます）。');
}

/**
 * メニュー「チーム別の計画をタスクに入れる（12/23版）」
 *  ・PlanData.gs の teamPlans（各チームが立てた計画）を、期限つきのタスクにする（予定表のカレンダーに出る）
 *  ・同じ内容の「やること候補」があれば、新しく作らずにその候補を採用する（名前・期限・時期の目安を入れる）
 *  ・すでにリーダーが採用・変更した候補や、同じ名前のタスクがあれば何もしない（何度押しても重複しない）
 */
const TEAM_PLAN_MARK = 'チーム計画（12/23）';

function loadTeamPlans2027() {
  assertOwner_();
  const plans = planData_().teamPlans;
  if (!plans.length) {
    notify_('チーム別の計画データ（PlanData.gs の teamPlans）が見つかりません。\n最新の PlanData.gs を貼り付けて保存してから、もう一度実行してください。');
    return;
  }
  const ss = getSs_();
  const now = new Date();
  const res = withLock_(() => {
    refreshTaskStatusRule_(ss);
    const sheet = dataSheet_(ss, KINDS.task);
    const hdr = headerMap_(sheet);
    const teams = loadTeams_(ss, false);
    const rows = readTable_(sheet);
    const byKey = {};
    rows.forEach(r => { byKey[teamOf_(r.d['チーム'], teams) + '|' + String(r.d['タスク']).trim()] = r; });

    let adopted = 0, added = 0, skipped = 0, startFilled = 0;
    const toAdd = [];
    plans.forEach(p => {
      const team = p[0], title = p[1], due = parseIsoDate_(p[2]), timing = p[3], adopt = p[4], status = p[5] || '未着手';
      const start = startFromTiming_(timing, due);
      const memo = '時期の目安：' + timing;
      const same = byKey[team + '|' + title];
      // 前に入れたチーム計画のタスクで開始日が空なら、開始日だけ入れる
      if (same && same !== true && String(same.d['出典']).trim() === TEAM_PLAN_MARK && !String(same.d['開始日'] || '').trim() && start && hdr['開始日']) {
        sheet.getRange(same.row, hdr['開始日']).setNumberFormat('yyyy/MM/dd').setValue(start);
        startFilled++;
      }
      // 同じ名前の行がある：それが手つかずの候補なら採用、それ以外は入力済みとして何もしない
      if (same && !(same !== true && String(same.d['状態']).trim() === '候補' && String(same.d['出典']).trim() !== TEAM_PLAN_MARK)) { skipped++; return; }
      const cand = same || (adopt ? byKey[team + '|' + adopt] : null);
      if (cand && cand !== true) {
        if (String(cand.d['状態']).trim() !== '候補') { skipped++; return; }  // リーダーが採用・変更済み
        const old = String(cand.d['メモ'] || '').trim();
        updateRow_(sheet, hdr, cand.row, {
          'タスク': neutralize_(title), '期限': due, '開始日': start || '', '状態': status, '出典': TEAM_PLAN_MARK,
          'メモ': neutralize_((old ? old + '／' : '') + memo), '更新日時': now
        });
        byKey[team + '|' + title] = cand;
        adopted++;
        return;
      }
      toAdd.push({ 'チーム': team, 'タスク': neutralize_(title), '期限': due, '開始日': start || '', '状態': status, '出典': TEAM_PLAN_MARK, 'メモ': neutralize_(memo) });
      byKey[team + '|' + title] = true;
      added++;
    });
    if (toAdd.length) appendRows_(ss, KINDS.task, toAdd, now);
    touchLastUpdated_(ss, now);
    invalidate_();
    return { adopted, added, skipped, startFilled };
  });
  notify_('チーム別の計画をタスクに入れました。\n候補から採用 ' + res.adopted + '件・新しく追加 ' + res.added + '件' +
    (res.startFilled ? '・開始日を入れた ' + res.startFilled + '件' : '') +
    (res.skipped ? '・入力済みのため変更なし ' + res.skipped + '件' : '') +
    '\n\n期限は計画の時期の目安（月の場合は月末など）です。担当と細かい日付は、各チームで話し合って直してください。');
}

/**
 * メニュー「2027年予算を入れる」
 *  ・PlanData.gs の budget2027（2027年予算表）を「予算」シートに入れる（収入・支出の区分つき）
 *  ・金額が空のままの項目候補（最初に入れた例）は消す。金額を入れた項目や手で足した項目は残す
 *  ・同じチーム・同じ項目名があれば入れない（何度押しても重複しない）
 *  ・表の前提（※の注記）を「設定」シートの「予算の前提」に入れる
 */
function loadBudget2027() {
  assertOwner_();
  const pd = planData_();
  if (!pd.budget2027.length) {
    notify_('予算データ（PlanData.gs の budget2027）が見つかりません。\n最新の PlanData.gs を貼り付けて保存してから、もう一度実行してください。');
    return;
  }
  const ss = getSs_();
  const now = new Date();
  const res = withLock_(() => {
    const sheet = dataSheet_(ss, KINDS.budget);       // 「区分」列がなければ足す
    const hdr = headerMap_(sheet);
    const n = Math.max(sheet.getMaxRows() - 1, 1);
    sheet.getRange(2, hdr['状態'], n, 1).setDataValidation(listRule_(BUDGET_STATUS));
    sheet.getRange(2, hdr['区分'], n, 1).setDataValidation(listRule_(BUDGET_KIND));
    const candTitles = BUDGET_CANDIDATES.map(c => c[1]);
    const removed = removeRows_(sheet, r => candTitles.indexOf(String(r.d['項目']).trim()) >= 0 &&
      !String(r.d['見込み（少なめ）']).trim() && !String(r.d['見込み（多め）']).trim() && !String(r.d['実際の金額']).trim());
    const teams = loadTeams_(ss, false);
    const have = {};
    readTable_(sheet).forEach(r => { have[teamOf_(r.d['チーム'], teams) + '|' + String(r.d['項目']).trim()] = true; });
    const rows = pd.budget2027.filter(b => !have[b[0] + '|' + b[2]]).map(b => ({
      'チーム': b[0], '区分': b[1], '項目': neutralize_(b[2]),
      '見込み（少なめ）': Number(b[3]) || 0, '見込み（多め）': Number(b[3]) || 0,
      '状態': b[5] || '見込み', 'メモ': neutralize_(b[4] || '')
    }));
    if (rows.length) appendRows_(ss, KINDS.budget, rows, now);
    if (pd.budget2027Note) setSetting_(ss, '予算の前提', neutralize_(pd.budget2027Note));
    touchLastUpdated_(ss, now);
    invalidate_();
    return { added: rows.length, removed: removed, skipped: pd.budget2027.length - rows.length };
  });
  notify_('2027年予算を入れました。\n追加 ' + res.added + '件' + (res.skipped ? '・入力済みのため変更なし ' + res.skipped + '件' : '') +
    (res.removed ? '・金額が空の項目候補を ' + res.removed + '件 削除' : '') +
    '\n\nライトアップ費用は「検討中」として入れています（合計には入りません）。実施が決まったら状態を「見込み」にしてください。');
}

/* ============================================================
 *  お知らせの添付ファイル
 *  ・事務局（スクリプトの持ち主）のドライブの専用フォルダに保存。共有設定は変えない（非公開のまま）
 *  ・ボードからは閲覧合言葉の確認を通して API で取り出す（ファイルのURLは外に出さない）
 * ============================================================ */
const ATTACH = {
  FOLDER_NAME: '七〇二怪談2027 運営ボード 添付ファイル',
  MAX_BYTES: 10 * 1024 * 1024,
  MAX_FILES: 5,
  // 受け付ける拡張子と、保存するときの種類（HTML・SVG・スクリプト類は受け付けない）
  TYPES: {
    pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
    heic: 'image/heic', heif: 'image/heif', txt: 'text/plain', csv: 'text/csv',
    doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    zip: 'application/zip'
  }
};

function attachFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('ATTACH_FOLDER_ID');
  if (id) {
    try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) { /* 作り直す */ }
  }
  const folder = DriveApp.createFolder(ATTACH.FOLDER_NAME);
  props.setProperty('ATTACH_FOLDER_ID', folder.getId());
  return folder;
}

/** メニュー「添付ファイルの準備（最初に1回）」：ドライブの許可（承認）とフォルダ作成 */
function setupAttachmentFolder() {
  assertOwner_();
  const folder = attachFolder_();
  notify_('添付ファイル用のフォルダを用意しました。\nGoogleドライブ「' + folder.getName() + '」（共有はしていません）\n\nこのあと「デプロイを管理」→「新バージョン」でデプロイしてください。');
}

function safeFileName_(name) {
  let n = text_(name, 100).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '');
  return n || 'file';
}

function extOf_(name) {
  const m = String(name).toLowerCase().match(/\.([a-z0-9]{1,5})$/);
  return m ? m[1] : '';
}

/** ファイルがこのボードの添付フォルダにあるか */
function inAttachFolder_(file) {
  const fid = attachFolder_().getId();
  const it = file.getParents();
  while (it.hasNext()) if (it.next().getId() === fid) return true;
  return false;
}

function uploadAttachment(token, req) {
  return guard_(() => {
    requireAuth_(token);
    req = req || {};
    const name = safeFileName_(req.name);
    const ext = extOf_(name);
    const mime = ATTACH.TYPES[ext];
    if (!mime) throw userError_('この種類のファイルは添付できません（PDF・画像・Word・Excel・PowerPoint・テキスト・CSV・ZIP）。');
    const b64 = String(req.data || '').replace(/^data:[^,]*,/, '');
    if (!b64 || b64.length > Math.ceil(ATTACH.MAX_BYTES * 4 / 3) + 8) throw userError_('ファイルが大きすぎます（10MBまで）。');
    let bytes;
    try { bytes = Utilities.base64Decode(b64); } catch (e) { throw userError_('ファイルを読み込めませんでした。'); }
    if (!bytes.length || bytes.length > ATTACH.MAX_BYTES) throw userError_('ファイルが大きすぎます（10MBまで）。');
    const file = attachFolder_().createFile(Utilities.newBlob(bytes, mime, name));
    return JSON.stringify({ ok: true, file: { id: file.getId(), name: name, size: bytes.length, type: mime } });
  });
}

function getAttachment(id) {
  return guard_(() => {
    id = text_(id, 80);
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(id)) throw userError_('ファイルの指定が正しくありません。');
    let file;
    try { file = DriveApp.getFileById(id); } catch (e) { throw userError_('ファイルが見つかりません（削除された可能性があります）。'); }
    if (file.isTrashed() || !inAttachFolder_(file)) throw userError_('ファイルが見つかりません（削除された可能性があります）。');
    if (file.getSize() > ATTACH.MAX_BYTES) throw userError_('ファイルが大きすぎて開けません。');
    const blob = file.getBlob();
    const name = file.getName();
    return JSON.stringify({ ok: true, name: name, type: ATTACH.TYPES[extOf_(name)] || 'application/octet-stream', data: Utilities.base64Encode(blob.getBytes()) });
  });
}

/** 添付の一覧（ID）を検証して、シートに書く JSON にする */
function filesJson_(v) {
  let list = v;
  if (typeof list === 'string') { try { list = JSON.parse(list || '[]'); } catch (e) { list = []; } }
  if (!Array.isArray(list)) list = [];
  if (list.length > ATTACH.MAX_FILES) throw userError_('添付は' + ATTACH.MAX_FILES + 'ファイルまでです。');
  const out = [];
  list.forEach(x => {
    const id = text_(x && x.id, 80);
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(id)) return;
    let file;
    try { file = DriveApp.getFileById(id); } catch (e) { return; }
    if (file.isTrashed() || !inAttachFolder_(file)) return;
    const name = file.getName();
    out.push({ id: id, name: name, size: file.getSize(), type: ATTACH.TYPES[extOf_(name)] || '' });
  });
  return out.length ? JSON.stringify(out) : '';
}

function parseFiles_(s) {
  if (!s) return [];
  try {
    const list = JSON.parse(String(s));
    return Array.isArray(list) ? list.slice(0, ATTACH.MAX_FILES).map(f => ({
      id: text_(f.id, 80), name: text_(f.name, 100), size: Number(f.size) || 0, type: text_(f.type, 100)
    })).filter(f => /^[A-Za-z0-9_-]{10,80}$/.test(f.id)) : [];
  } catch (e) { return []; }
}

/** お知らせから外した添付ファイルはゴミ箱へ（30日間はドライブのゴミ箱から戻せる） */
function trashRemovedFiles_(oldJson, newJson) {
  const keep = {};
  parseFiles_(newJson).forEach(f => { keep[f.id] = true; });
  parseFiles_(oldJson).forEach(f => {
    if (keep[f.id]) return;
    try { const file = DriveApp.getFileById(f.id); if (inAttachFolder_(file)) file.setTrashed(true); } catch (e) { /* もうない */ }
  });
}

/**
 * 計画の「時期の目安」から開始日を決める
 *  「2027年1月」→1/1 「2月上旬」→2/1 「中旬」→11日 「下旬」→21日 「3〜4月」→3/1
 *  「6月下旬〜7月上旬」→6/21 「6月25日（金）から1週間」→6/25 「開催後」「開催終了後」→締め切りと同じ日
 */
function startFromTiming_(timing, due) {
  if (!isDate_(due)) return null;
  let t = String(timing || '').normalize('NFKC').split(/[〜~]/)[0];
  if (/\d$/.test(t)) t += '月';            // 「3〜4月」の「3」

  if (/開催(終了)?後/.test(timing)) return due;
  const y0 = (String(timing).match(/(\d{4})年/) || [])[1];
  const md = t.match(/(\d{1,2})月(\d{1,2})日/);
  const m = md ? md[1] : (t.match(/(\d{1,2})月/) || [])[1];
  if (!m) return null;
  let day = md ? Number(md[2]) : /中旬/.test(t) ? 11 : /下旬/.test(t) ? 21 : 1;
  let y = y0 ? Number(y0) : due.getFullYear();
  if (!y0 && Number(m) > due.getMonth() + 1) y -= 1;   // 締め切りより後の月なら前の年
  const d = new Date(y, Number(m) - 1, day);
  return d > due ? due : d;
}
