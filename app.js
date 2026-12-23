/* 七〇二怪談2027 運営ボード - app.js（設定は config.js） */
(function () {
  'use strict';

  /* ------------------------------------------------------------
   * 画面は GitHub Pages、データは Apps Script（API）から取得する。
   * XSS対策：シート・入力由来の文字列は el() の text（textContent）か
   * input.value でのみ画面に出す。innerHTML にデータは入れない。
   * href は http/https のみ、style は検証済みの色だけ。
   * ------------------------------------------------------------ */
  var AUTO_REFRESH_MS = 60000;
  var TASK_STATUS = ['候補', '未着手', '進行中', '保留', '完了', '中止'];
  var TASK_OPEN = { '未着手': 1, '進行中': 1, '保留': 1 };
  var SCH_STATUS = ['予定', '進行中', '完了', '延期', '中止'];
  var SCH_DONE = { '完了': 1, '中止': 1 };
  var WEEK = ['日', '月', '火', '水', '木', '金', '土'];
  var ASK_STATUS = ['なし', '未対応', '対応済み'];
  var REQ_STATUS = ['未対応', '対応中', '完了', '見送り'];
  var REQ_OPEN = { '未対応': 1, '対応中': 1 };
  var BUDGET_STATUS = ['検討中', '見込み', '確定', '支払済'];
  var BUDGET_KIND = ['支出', '収入'];

  var state = {
    data: null, loading: false, fetchedAt: 0, tab: 'home',
    auth: loadAuth(),
    schTeam: '', schOpenOnly: true, schWithTasks: true,
    teamSel: '', showDone: false, matTeam: '',
    dist: { mode: 'sheet', result: null, busy: false, lastAdded: null },
    gate: false, viewMem: '',
    schView: 'cal', calMonth: '', calDay: '', showAllReports: false, showDoneReq: false, budgetTeam: '', showCands: false, decTeam: '', decQuery: '',
    handout: { members: 10, perLeader: 1, teams: {}, withPass: true, cutLines: true }, previewOpen: false, hashDone: false
  };
  var $ = function (id) { return document.getElementById(id); };

  /* ===== 安全な要素生成 ===== */
  function safeUrl(u) {
    try { var x = new URL(String(u)); return (x.protocol === 'https:' || x.protocol === 'http:') ? x.href : null; }
    catch (e) { return null; }
  }
  function safeColor(c) { return /^#[0-9a-fA-F]{6}$/.test(String(c)) ? c : '#555555'; }
  function textOn(hex) {
    var n = parseInt(hex.slice(1), 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) > 150 ? '#111' : '#fff';
  }
  function el(tag, opts, children) {
    var n = document.createElement(tag);
    opts = opts || {};
    if (opts.cls) n.className = opts.cls;
    if (opts.text != null) n.textContent = String(opts.text);
    if (opts.attrs) Object.keys(opts.attrs).forEach(function (k) {
      var v = opts.attrs[k];
      if (v == null || v === false || /^on/i.test(k)) return;
      if (k === 'href' && !safeUrl(v)) return;
      if (k === 'style') return;            // style は opts.color 経由のみ
      n.setAttribute(k, v === true ? '' : String(v));
    });
    if (opts.color) {
      var c = safeColor(opts.color);
      n.style.background = c; n.style.borderColor = c; n.style.color = textOn(c);
    }
    if (opts.on) Object.keys(opts.on).forEach(function (ev) { n.addEventListener(ev, opts.on[ev]); });
    (children || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  /* ===== 日付 ===== */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function todayIso() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  /** その日を含む週の月曜日 */
  function mondayOf(iso) {
    var p = iso.split('-'), dt = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    var back = (dt.getUTCDay() + 6) % 7;
    dt = new Date(dt.getTime() - back * 864e5);
    return dt.getUTCFullYear() + '-' + pad(dt.getUTCMonth() + 1) + '-' + pad(dt.getUTCDate());
  }
  function isoToUtc(iso) { var p = iso.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function dayDiff(iso) { return iso ? Math.round((isoToUtc(iso) - isoToUtc(todayIso())) / 864e5) : null; }
  function fmtDay(iso) {
    if (!iso) return '日付未定';
    var p = iso.split('-'), w = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay();
    return (+p[1]) + '/' + (+p[2]) + '(' + WEEK[w] + ')';
  }
  function fmtMonth(iso) { if (!iso) return '日付未定'; var p = iso.split('-'); return p[0] + '年' + (+p[1]) + '月'; }
  function clock(d) { return d.getHours() + ':' + pad(d.getMinutes()); }

  /* ===== ログイン状態（このタブを閉じるまで保持） ===== */
  function loadAuth() {
    try { var a = JSON.parse(sessionStorage.getItem('kaidanAuth') || 'null'); return a && a.token ? a : null; }
    catch (e) { return null; }
  }
  function setAuth(a) {
    state.auth = a;
    try { a ? sessionStorage.setItem('kaidanAuth', JSON.stringify(a)) : sessionStorage.removeItem('kaidanAuth'); } catch (e) { /* 保存できない環境 */ }
    renderAuth();
    if (state.data) renderAll();
    renderDistResult();
  }
  function isAdmin() { return !!(state.auth && state.auth.role === 'admin'); }
  function canEdit(team) { return !!state.auth && (isAdmin() || state.auth.team === team); }
  function editableTeams() {
    if (!state.auth || !state.data) return [];
    var names = state.data.teams.map(function (t) { return t.name; });
    return isAdmin() ? names.concat([state.data.allTeam]) : [state.auth.team];
  }

  /* ===== サーバー呼び出し ===== */
  /* ===== API（Apps Script）呼び出し ===== */
  var CONFIG = window.KAIDAN_CONFIG || {};
  var API_URL = String(CONFIG.API_URL || '').trim();
  var VIEW_KEY = 'kaidanView';
  function apiReady() { return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(API_URL); }

  /** 閲覧用の合言葉：「この端末に記憶」なら localStorage、そうでなければ sessionStorage */
  function getView() {
    try { return localStorage.getItem(VIEW_KEY) || sessionStorage.getItem(VIEW_KEY) || state.viewMem || ''; }
    catch (e) { return state.viewMem || ''; }
  }
  function setView(v, remember) {
    state.viewMem = v || '';
    try {
      localStorage.removeItem(VIEW_KEY); sessionStorage.removeItem(VIEW_KEY);
      if (v) (remember ? localStorage : sessionStorage).setItem(VIEW_KEY, v);
    } catch (e) { /* 保存できない環境ではメモリだけ */ }
  }

  function call(fn, args, ok, fail) {
    if (!apiReady()) {
      var m = 'config.js に Apps Script（API）のURLが設定されていません。';
      showNotice(m); if (fail) fail(m); return;
    }
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 30000);
    fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // CORSの事前確認を避ける
      body: JSON.stringify({ fn: fn, args: args || [], view: getView() }),
      redirect: 'follow', cache: 'no-store', credentials: 'omit',
      signal: ctrl ? ctrl.signal : undefined
    })
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
      .then(function (r) {
        clearTimeout(timer);
        if (!r || r.ok === false) return onErr(r || {});
        try { ok(r); } catch (e) { console.error(e); }
      })
      .catch(function () {
        clearTimeout(timer);
        onErr({ message: '通信に失敗しました。電波の良い場所でもう一度お試しください。' });
      });
    function onErr(r) {
      var msg = r.message || '通信に失敗しました。';
      if (r.code === 'AUTH') setAuth(null);
      if (r.code === 'VIEW') openViewGate(msg);
      if (fail) fail(msg); else if (r.code !== 'VIEW') toast(msg, true);
    }
  }

  /** 閲覧用の合言葉の入力画面（正しく入るまで閉じられない） */
  function openViewGate(msg) {
    openModal('閲覧用の合言葉');
    state.gate = true;
    $('modalClose').hidden = true;
    var form = $('modalForm');
    var pass = el('input', { attrs: { type: 'password', autocomplete: 'off', maxlength: '100' } });
    var remember = el('input', { attrs: { type: 'checkbox' } }); remember.checked = true;
    var err = el('p', { cls: 'form-error', attrs: { role: 'alert' }, text: getView() ? msg : '' }); err.hidden = !getView();
    form.appendChild(el('p', { text: 'このボードは運営メンバー専用です。事務局から伝えられた「閲覧用の合言葉」を入力してください。' }));
    form.appendChild(el('label', { cls: 'field' }, [el('span', { text: '閲覧用の合言葉' }), pass]));
    form.appendChild(el('label', { cls: 'field-check' }, [remember, document.createTextNode('この端末に記憶する（共用の端末では外す）')]));
    form.appendChild(err);
    form.appendChild(el('div', { cls: 'actions' }, [el('button', { cls: 'btn btn-accent', text: '開く', attrs: { type: 'submit' } })]));
    form.onsubmit = function (e) {
      e.preventDefault();
      if (!pass.value.trim()) { err.textContent = '合言葉を入力してください。'; err.hidden = false; return; }
      setView(pass.value.trim(), remember.checked);
      pass.value = '';
      state.gate = false; $('modalClose').hidden = false;
      closeModal();
      load(false);
    };
    pass.focus();
  }

  function load(force) {
    if (state.loading) return;
    state.loading = true; setBusy(true);
    call('getBoardData', [!!force], function (d) {
      state.loading = false; setBusy(false);
      if (!d || !d.ok) return loadFailed(d && d.message);
      applyData(d);
      showNotice(d.stale ? '最新の情報を取得できなかったため、少し前の情報を表示しています。' : '');
      if (force) toast('最新の情報に更新しました');
    }, function (msg) { state.loading = false; setBusy(false); loadFailed(msg); });
  }
  function applyData(d) {
    state.data = d; state.fetchedAt = Date.now(); renderAll();
    if (!state.hashDone) { state.hashDone = true; applyHash(); }
  }

  /** QRコードなどから「…/#team=チーム名」「…/#tab=schedule」で開いたとき */
  function applyHash() {
    var h = String(location.hash || '').replace(/^#/, ''), params = {};
    h.split('&').forEach(function (kv) {
      var i = kv.indexOf('=');
      if (i > 0) { try { params[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); } catch (e) { /* 壊れたリンクは無視 */ } }
    });
    if (params.team && state.data.teams.some(function (t) { return t.name === params.team; })) {
      state.teamSel = params.team;
      switchTab('team');
    } else if (params.tab && /^(home|schedule|team|dist|budget|materials)$/.test(params.tab)) {
      switchTab(params.tab);
    }
  }
  function loadFailed(msg) {
    if (state.data) showNotice('更新できませんでした。' + clock(new Date(state.fetchedAt)) + ' 時点の情報を表示しています。');
    else { $('statusText').textContent = state.gate ? '合言葉の入力待ち' : '取得できません'; showNotice(state.gate ? '' : (msg || '読み込みに失敗しました。「更新」を押してください。')); }
  }
  function setBusy(on) {
    var b = $('refreshBtn'); b.disabled = on; b.textContent = on ? '更新中…' : '↻ 更新';
  }
  function showNotice(msg) { var n = $('notice'); n.textContent = msg || ''; n.hidden = !msg; }
  var toastTimer;
  function toast(msg, isErr) {
    var t = $('toast'); t.textContent = msg; t.className = 'toast' + (isErr ? ' err' : ''); t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, isErr ? 5000 : 2500);
  }

  /* ===== 共通部品 ===== */
  function teamColor(name) {
    var d = state.data;
    if (!d) return '#555555';
    if (name === d.allTeam) return '#111111';
    for (var i = 0; i < d.teams.length; i++) if (d.teams[i].name === name) return d.teams[i].color;
    return '#555555';
  }
  function teamTag(name) { return el('span', { cls: 'team-tag', text: name || '未設定', color: teamColor(name) }); }
  function taskStatusBadge(s) {
    var cls = { '候補': 'b-cand', '未着手': 'b-open', '進行中': 'b-doing', '保留': 'b-hold', '完了': 'b-done', '中止': 'b-done' }[s] || 'b-open';
    return el('span', { cls: 'badge ' + cls, text: s });
  }
  function schStatusBadge(s) {
    var cls = { '予定': 'b-open', '進行中': 'b-doing', '延期': 'b-hold', '完了': 'b-done', '中止': 'b-done' }[s] || 'b-open';
    return el('span', { cls: 'badge ' + cls, text: s });
  }
  function isTaskLate(t) { return TASK_OPEN[t.status] && t.due && dayDiff(t.due) < 0; }
  function isSchLate(s) { return !SCH_DONE[s.status] && s.date && dayDiff(s.date) < 0; }
  function btn(text, cls, onClick) { return el('button', { cls: 'btn btn-sm ' + (cls || ''), text: text, attrs: { type: 'button' }, on: { click: onClick } }); }

  function taskItem(t, opts) {
    opts = opts || {};
    var late = isTaskLate(t), diff = dayDiff(t.due), done = t.status === '完了' || t.status === '中止';
    var cls = 'item' + (late ? ' is-late' : done ? ' is-done' : t.status === '進行中' ? ' is-doing' : '');
    var dueText = t.due ? '締め切り ' + fmtDay(t.due) + (!done && diff >= 0 ? (diff === 0 ? '（今日）' : '（あと' + diff + '日）') : '') : '締め切りなし';
    if (t.start) dueText = '期間 ' + fmtDay(t.start) + '〜' + (t.due ? fmtDay(t.due) : '') + (t.due && !done && diff >= 0 ? (diff === 0 ? '（今日まで）' : '（締め切りまであと' + diff + '日）') : '');
    var sdiff = t.start ? dayDiff(t.start) : null;
    var notStarted = t.status === '未着手' && sdiff != null && sdiff <= 0 && !late;
    if (t.status === '候補') dueText = '';
    var head = el('div', { cls: 'item-head' }, [
      opts.hideTeam ? null : teamTag(t.team),
      taskStatusBadge(t.status),
      late ? el('span', { cls: 'badge b-late', text: '⚠ 期限切れ ' + (-diff) + '日' }) : null,
      !late && !done && diff != null && diff <= 3 ? el('span', { cls: 'badge b-soon', text: 'もうすぐ' }) : null,
      notStarted ? el('span', { cls: 'badge b-soon', text: sdiff === 0 ? '▶ 今日から開始' : '▶ 開始日を過ぎています' }) : null,
      el('span', { cls: 'muted', text: dueText })
    ]);
    var meta = [];
    if (t.owner) meta.push('担当：' + t.owner);
    if (t.source && t.status !== '候補') meta.push('出典：' + t.source);
    if (t.status === '候補' && /／/.test(t.memo || '')) meta.push(String(t.memo).replace(/^分類：[^／]*／/, ''));
    var actions = null;
    if (canEdit(t.team) && t.id && t.status === '候補') {
      actions = el('div', { cls: 'actions' }, [
        btn('採用する（担当・期限を決める）', 'btn-primary', function () {
          openForm('task', Object.assign({}, t, { status: '未着手' }));
        }),
        btn('不要にする', '', function () { quickStatus('task', t.id, '中止'); })
      ]);
    } else if (canEdit(t.team) && t.id) {
      actions = el('div', { cls: 'actions' }, [
        done ? btn('未着手に戻す', '', function () { quickStatus('task', t.id, '未着手'); })
             : btn('✓ 完了にする（結果を記録）', 'btn-primary', function () { openCompleteForm(t); }),
        !done && t.status !== '進行中' ? btn('進行中にする', '', function () { quickStatus('task', t.id, '進行中'); }) : null,
        btn('編集', '', function () { openForm('task', t); })
      ]);
    }
    return stripe(el('li', { cls: cls }, [
      head,
      el('p', { cls: 'item-title', text: t.title }),
      meta.length ? el('p', { cls: 'item-meta', text: meta.join('　') }) : null,
      t.detail && t.status !== '候補' ? el('p', { cls: 'task-detail', text: t.detail }) : null,
      t.result ? el('p', { cls: 'task-result', text: t.result + (t.doneDate ? '（' + fmtDay(t.doneDate) + ' 完了）' : '') }) : null,
      t.memo && opts.showMemo ? el('p', { cls: 'item-body', text: t.memo }) : null,
      actions
    ]), t.team);
  }

  /** 一覧の項目の左端をチームの色にする */
  function stripe(li, team) {
    li.style.borderLeftWidth = '10px';
    li.style.borderLeftStyle = 'solid';
    li.style.borderLeftColor = safeColor(teamColor(team));
    return li;
  }

  function schItem(s, opts) {
    opts = opts || {};
    var late = isSchLate(s), done = !!SCH_DONE[s.status];
    var cls = 'item' + (late ? ' is-late' : done ? ' is-done' : s.status === '進行中' ? ' is-doing' : '');
    var time = s.start ? s.start + (s.end ? '〜' + s.end : '') : '';
    var actions = null;
    if (canEdit(s.team) && s.id) {
      actions = el('div', { cls: 'actions' }, [
        done ? null : btn('✓ 完了にする', 'btn-primary', function () { quickStatus('schedule', s.id, '完了'); }),
        btn('編集', '', function () { openForm('schedule', s); })
      ]);
    }
    return stripe(el('li', { cls: cls }, [
      el('div', { cls: 'sch' }, [
        el('div', { cls: 'sch-date' }, [el('span', { cls: 'sch-day', text: fmtDay(s.date) }), time ? el('span', { cls: 'sch-time', text: time }) : null]),
        el('div', {}, [
          el('div', { cls: 'item-head' }, [
            opts.hideTeam ? null : teamTag(s.team), schStatusBadge(s.status),
            late ? el('span', { cls: 'badge b-late', text: '⚠ 日付を過ぎて未完了' }) : null
          ]),
          el('p', { cls: 'item-title', text: s.title }),
          s.place || s.note ? el('p', { cls: 'item-meta', text: [s.place ? '場所：' + s.place : '', s.note].filter(Boolean).join('　') }) : null,
          actions
        ])
      ])
    ]), s.team);
  }

  function noticeItem(n, opts) {
    opts = opts || {};
    var age = Date.now() - (n.updatedMs || 0);
    var isNew = n.updatedMs && age < 864e5 && age > -36e5;
    var imp = n.importance === '緊急' ? ' imp-urgent' : n.importance === '重要' ? ' imp-high' : '';
    return el('li', { cls: 'item' + imp }, [
      el('div', { cls: 'item-head' }, [
        opts.hideTeam ? null : teamTag(n.team),
        n.importance === '緊急' ? el('span', { cls: 'badge b-urgent', text: '緊急' }) : n.importance === '重要' ? el('span', { cls: 'badge b-high', text: '重要' }) : null,
        isNew ? el('span', { cls: 'badge b-new', text: 'NEW' }) : null,
        n.updated ? el('span', { cls: 'muted', text: n.updated + ' 更新' }) : null
      ]),
      el('p', { cls: 'item-title', text: n.title }),
      n.body ? el('p', { cls: 'item-body', text: n.body }) : null,
      n.files && n.files.length ? el('div', { cls: 'att-list' }, n.files.map(function (f) {
        return el('button', { cls: 'att', attrs: { type: 'button', 'aria-label': f.name + 'を開く' }, on: { click: function () { openAttachment(f); } } }, [
          el('span', { cls: 'att-icon', text: fileIcon(f.name) }), el('span', { cls: 'att-name', text: f.name }), el('span', { cls: 'att-size', text: fmtSize(f.size) })
        ]);
      })) : null,
      canEdit(n.team) && n.id ? el('div', { cls: 'actions' }, [btn('編集', '', function () { openForm('notice', n); })]) : null
    ]);
  }

  function requestItem(q, opts) {
    opts = opts || {};
    var open = !!REQ_OPEN[q.status], diff = dayDiff(q.due), late = open && q.due && diff < 0;
    var cls = { '未対応': 'b-ask-open', '対応中': 'b-doing', '完了': 'b-done', '見送り': 'b-done' }[q.status] || '';
    var kids = [
      el('div', { cls: 'item-head' }, [
        teamTag(q.from), el('span', { cls: 'req-arrow', text: '→', attrs: { 'aria-label': 'から' } }), teamTag(q.to),
        el('span', { cls: 'badge ' + cls, text: q.status }),
        late ? el('span', { cls: 'badge b-late', text: '⚠ 期限切れ' }) : null,
        q.due ? el('span', { cls: 'muted', text: '期限 ' + fmtDay(q.due) + (open && diff >= 0 ? (diff === 0 ? '（今日）' : '（あと' + diff + '日）') : '') }) : null
      ]),
      el('p', { cls: 'item-title', text: q.title })
    ];
    if (q.reply) kids.push(el('div', { cls: 'rep-reply' }, [el('h4', { text: '返事（' + q.to + '）' }), el('p', { text: q.reply })]));
    if (q.id && (canEdit(q.from) || canEdit(q.to))) {
      kids.push(el('div', { cls: 'actions' }, [
        canEdit(q.to) && q.status === '未対応' ? btn('対応中にする', '', function () { quickStatus('request', q.id, '対応中'); }) : null,
        canEdit(q.to) && open ? btn('✓ 完了にする', 'btn-primary', function () { quickStatus('request', q.id, '完了'); }) : null,
        btn(canEdit(q.to) ? '返事を書く・編集' : '編集', '', function () { openForm('request', q); })
      ]));
    }
    var li = el('li', { cls: 'item' + (late ? ' is-late' : !open ? ' is-done' : '') }, kids);
    return stripe(li, opts.stripeTeam || q.to);
  }

  function reportItem(r, opts) {
    opts = opts || {};
    var editable = canEdit(r.team) && r.id;
    var kids = [
      el('div', { cls: 'item-head' }, [
        opts.hideTeam ? null : teamTag(r.team),
        el('span', { cls: 'badge', text: (r.week ? fmtDay(r.week) : '日付なし') + 'の週' }),
        r.status === '未対応' ? el('span', { cls: 'badge b-ask-open', text: '相談：未対応' }) : r.status === '対応済み' ? el('span', { cls: 'badge b-ask-done', text: '相談：対応済み' }) : null,
        r.updated ? el('span', { cls: 'muted', text: r.updated + ' 更新' }) : null
      ])
    ];
    if (!opts.askOnly) {
      if (r.done) kids.push(el('div', { cls: 'rep-block' }, [el('h4', { text: '進んだこと' }), el('p', { text: r.done })]));
      if (r.next) kids.push(el('div', { cls: 'rep-block' }, [el('h4', { text: '次にやること' }), el('p', { text: r.next })]));
    }
    if (r.ask) kids.push(el('div', { cls: 'rep-ask' + (r.status === '未対応' ? ' is-open' : '') }, [el('h4', { text: '相談・困りごと' }), el('p', { text: r.ask })]));
    if (r.reply) kids.push(el('div', { cls: 'rep-reply' }, [el('h4', { text: '対応メモ' }), el('p', { text: r.reply })]));
    if (editable) {
      kids.push(el('div', { cls: 'actions' }, [
        r.status === '未対応' ? btn('✓ 対応済みにする', 'btn-primary', function () { quickStatus('report', r.id, '対応済み'); }) : null,
        btn(r.status === '未対応' ? '返事・対応メモを書く' : '編集', '', function () { openForm('report', r); })
      ]));
    }
    return el('li', { cls: 'item' }, kids);
  }

  function emptyLi(text) { return el('li', { cls: 'empty', text: text }); }

  function quickStatus(kind, id, status) {
    if (!state.auth) return openLogin();
    call('setStatus', [state.auth.token, kind, id, status], function (r) {
      if (r.data) applyData(r.data);
      toast(r.message || '更新しました');
    });
  }

  /* ===== 描画 ===== */
  function renderAll() {
    var d = state.data;
    if (!d) return;
    renderHeader(d);
    renderHome(d);
    renderSchedule(d);
    renderTeam(d);
    renderMaterials(d);
    renderBudget(d);
    renderMinutesOptions(d);
    renderAuth();
    $('fetchedAt').textContent = '取得 ' + clock(new Date(state.fetchedAt)) + '（画面を開いている間は約1分ごとに自動更新）';
  }

  function renderHeader(d) {
    var s = d.settings;
    $('eventName').textContent = s.eventName;
    var meta = [];
    if (s.eventDate) meta.push('開催日 ' + s.eventDate.replace(/-/g, '/') + ' ' + fmtDay(s.eventDate).replace(/^.*(\(.\))$/, '$1'));
    if (s.venue) meta.push('会場 ' + s.venue);
    if (s.lastUpdated) meta.push('最終更新 ' + s.lastUpdated);
    $('eventMeta').textContent = meta.join('　／　');
    var map = { '予定通り': ['st-ok', '● 予定通り'], '変更あり': ['st-change', '▲ 変更あり'], '中止・延期': ['st-cancel', '✕ 中止・延期'] };
    var st = map[s.status] || ['', s.status || '確認中'];
    $('band').className = 'band ' + st[0];
    $('statusText').textContent = st[1];
    var cd = $('countdown'), diff = dayDiff(s.eventDate);
    if (diff == null) cd.hidden = true;
    else { cd.hidden = false; cd.textContent = diff > 0 ? '本番まで あと ' + diff + ' 日' : diff === 0 ? '本日 本番！' : '開催済み'; }
    $('emergencyText').textContent = s.emergency || '';
    $('emergency').hidden = !s.emergency;
  }

  function renderAuth() {
    var a = state.auth;
    $('authBar').hidden = !a;
    $('authText').textContent = a ? (a.role === 'admin' ? '事務局として全チームを編集できます' : '「' + a.team + '」のリーダーとして編集できます') : '';
    $('loginBtn').textContent = a ? '編集中' : 'リーダー';
    $('distLogin').hidden = !!a;
    $('addSchBtn').hidden = !a;
  }

  /** 全体スケジュール（月ごとのテーマ）のうち、その月にかかるもの */
  function phasesFor(ym) {
    return ((state.data && state.data.phases) || []).filter(function (p) { return p.from <= ym && ym <= (p.to || p.from); });
  }
  function phaseBox(ym, label) {
    var list = phasesFor(ym);
    if (!list.length) return null;
    var box = el('section', { cls: 'phase' }, [el('p', { cls: 'phase-label', text: label })]);
    list.forEach(function (p) {
      box.appendChild(el('div', { cls: 'phase-item' }, [
        el('h3', { text: (list.length > 1 || /日|旬|〜/.test(p.period) ? p.period.replace(/^\d{4}年/, '') + '　' : '') + p.theme }),
        el('p', { cls: 'phase-meta', text: [p.deadline ? '目安：' + p.deadline : '', p.teams ? '主に動くチーム：' + p.teams : ''].filter(Boolean).join('　') }),
        p.todo ? el('p', { cls: 'phase-todo', text: p.todo }) : null,
        p.caution ? el('p', { cls: 'phase-caution', text: '確認・注意：' + p.caution }) : null
      ]));
    });
    return box;
  }

  function renderHome(d) {
    var hp = $('homePhase'); clear(hp);
    var nowYm = todayIso().slice(0, 7);
    var pbHome = phaseBox(nowYm, '今月の目標（全体スケジュール）');
    if (!pbHome) {
      var next = (d.phases || []).filter(function (p) { return p.from > nowYm; })[0];
      if (next) pbHome = phaseBox(next.from, '次の目標（全体スケジュール）');
    }
    if (pbHome) hp.appendChild(pbHome);

    var reports = d.reports || [];
    var asks = reports.filter(function (r) { return r.status === '未対応'; });
    $('askCount').textContent = asks.length;
    var al = $('askList'); clear(al);
    if (!asks.length) al.appendChild(emptyLi('未対応の相談はありません。'));
    asks.forEach(function (r) { al.appendChild(reportItem(r, { askOnly: true })); });

    var monday = mondayOf(todayIso());
    $('weekLabel').textContent = '（' + fmtDay(monday) + 'からの週）';
    var ws = $('weekReports'); clear(ws);
    d.teams.forEach(function (t) {
      var done = reports.some(function (r) { return r.team === t.name && r.week === monday; });
      var b = el('button', { cls: 'rs ' + (done ? 'is-done' : 'is-missing'), attrs: { type: 'button' }, on: { click: function () { state.teamSel = t.name; switchTab('team'); } } }, [
        el('span', { cls: 'rs-team', text: t.name }),
        el('span', { cls: 'rs-state', text: done ? '✓ 報告済み' : '未報告' })
      ]);
      b.style.borderLeft = '8px solid ' + safeColor(t.color);
      ws.appendChild(b);
    });

    var reqs = (d.requests || []).filter(function (q) { return REQ_OPEN[q.status]; });
    $('reqCount').textContent = reqs.length;
    var rq = $('reqList'); clear(rq);
    if (!reqs.length) rq.appendChild(emptyLi('対応待ちのお願いはありません。'));
    reqs.forEach(function (q) { rq.appendChild(requestItem(q)); });

    var grid = $('teamCards'); clear(grid);
    d.teams.forEach(function (t) {
      var ts = d.tasks.filter(function (x) { return x.team === t.name && x.status !== '中止' && x.status !== '候補'; });
      var nCand = d.tasks.filter(function (x) { return x.team === t.name && x.status === '候補'; }).length;
      var done = ts.filter(function (x) { return x.status === '完了'; }).length;
      var late = ts.filter(isTaskLate).length;
      var pct = ts.length ? Math.round(done * 100 / ts.length) : 0;
      var c = safeColor(t.color);
      var card = el('button', { cls: 'team-card', attrs: { type: 'button', 'aria-label': t.name + 'のページを開く' }, on: { click: function () { state.teamSel = t.name; switchTab('team'); } } }, [
        el('h3', { text: t.name }),
        el('p', { cls: 'leader', text: 'リーダー：' + (t.leader || '未定') + (t.scheduler ? '　スケジュール：' + t.scheduler : '') }),
        el('div', { cls: 'stats' }, [
          el('span', { text: '未完了 ' + (ts.length - done) }),
          nCand ? el('span', { text: '候補 ' + nCand }) : null,
          (function () {
            var s = sumBudget((d.budget || []).filter(function (b) { return b.team === t.name; }));
            return s.count - s.missing ? el('span', { text: '予算 ' + fmtRange(s.lo, s.hi) }) : null;
          })(),
          (function () {
            var n = (d.requests || []).filter(function (q) { return q.to === t.name && REQ_OPEN[q.status]; }).length;
            return n ? el('span', { cls: 'late', text: 'お願い ' + n }) : null;
          })(),
          late ? el('span', { cls: 'late', text: '⚠ 期限切れ ' + late }) : null,
          el('span', { text: '完了 ' + pct + '%' })
        ]),
        el('div', { cls: 'bar', attrs: { role: 'img', 'aria-label': '完了率 ' + pct + '%' } }, [el('span')])
      ]);
      card.style.borderTopColor = c;
      var fill = card.querySelector('.bar > span'); fill.style.width = pct + '%'; fill.style.background = c;
      grid.appendChild(card);
    });

    var urgent = d.tasks.filter(function (t) { return TASK_OPEN[t.status] && t.due && dayDiff(t.due) <= 7; });
    $('urgentCount').textContent = urgent.length;
    var ul = $('urgentList'); clear(ul);
    if (!urgent.length) ul.appendChild(emptyLi('期限が迫っているタスクはありません。'));
    urgent.forEach(function (t) { ul.appendChild(taskItem(t)); });

    var openSch = d.schedule.filter(function (s) { return !SCH_DONE[s.status]; });
    $('openSchCount').textContent = openSch.length;
    var sl = $('openSchList'); clear(sl);
    if (!openSch.length) sl.appendChild(emptyLi('未完了の予定はありません。'));
    openSch.slice(0, 6).forEach(function (s) { sl.appendChild(schItem(s)); });
    if (openSch.length > 6) sl.appendChild(el('li', {}, [btn('予定表をすべて見る（' + openSch.length + '件）', '', function () { switchTab('schedule'); })]));

    var hd = $('homeDecisions'); clear(hd);
    var recentDec = (d.decisions || []).slice(0, 3);
    if (!recentDec.length) hd.appendChild(emptyLi('まだ決定事項はありません。'));
    recentDec.forEach(function (x) { hd.appendChild(decisionItem(x)); });
    if ((d.decisions || []).length > 3) hd.appendChild(el('li', {}, [btn('決定事項をすべて見る', '', function () { switchTab('materials'); })]));

    var nl = $('homeNotices'); clear(nl);
    if (!d.notices.length) nl.appendChild(emptyLi('お知らせはありません。'));
    d.notices.slice(0, 8).forEach(function (n) { nl.appendChild(noticeItem(n)); });
  }

  function teamChipList(container, current, includeAll, onPick) {
    clear(container);
    var d = state.data;
    var opts = includeAll ? [{ v: '', label: 'すべて' }] : [];
    d.teams.forEach(function (t) { opts.push({ v: t.name, label: t.name }); });
    if (includeAll) opts.push({ v: d.allTeam, label: d.allTeam });
    opts.forEach(function (o) {
      var on = current === o.v;
      var chip = el('button', { cls: 'chip', attrs: { type: 'button', 'aria-pressed': String(on) }, on: { click: function () { onPick(o.v); } } });
      if (o.v) {
        var c = safeColor(teamColor(o.v));
        var dot = el('span', { cls: 'chip-dot' }); dot.style.background = c;
        chip.appendChild(dot);
        chip.style.borderColor = c;
        if (on) { chip.style.background = c; chip.style.color = textOn(c); }
      }
      chip.appendChild(document.createTextNode(o.label));
      container.appendChild(chip);
    });
  }

  function renderSchedule(d) {
    teamChipList($('schChips'), state.schTeam, true, function (v) { state.schTeam = v; renderSchedule(state.data); });
    $('tglOpen').setAttribute('aria-pressed', String(state.schOpenOnly));
    $('tglTasks').setAttribute('aria-pressed', String(state.schWithTasks));

    var rows = d.schedule.filter(function (s) {
      return (!state.schTeam || s.team === state.schTeam) && (!state.schOpenOnly || !SCH_DONE[s.status]);
    }).map(function (s) { return { kind: 'sch', date: s.date, time: s.start, obj: s }; });
    if (state.schWithTasks) {
      d.tasks.forEach(function (t) {
        if (!t.due) return;
        if (state.schTeam && t.team !== state.schTeam) return;
        if (state.schOpenOnly && !TASK_OPEN[t.status]) return;
        rows.push({ kind: 'task', date: t.due, time: '', obj: t });
      });
      // 開始日（締め切りと違う日のときだけ）
      d.tasks.forEach(function (t) {
        if (!t.start || t.start === t.due) return;
        if (state.schTeam && t.team !== state.schTeam) return;
        if (state.schOpenOnly && !TASK_OPEN[t.status]) return;
        rows.push({ kind: 'taskStart', date: t.start, time: '', obj: t });
      });
    }
    rows.sort(function (a, b) {
      var da = a.date || '9999', db = b.date || '9999';
      if (da !== db) return da < db ? -1 : 1;
      if (a.kind !== b.kind) return a.kind === 'sch' ? -1 : 1;
      return (('0' + (a.time || '99:99')).slice(-5)) < (('0' + (b.time || '99:99')).slice(-5)) ? -1 : 1;
    });

    Array.prototype.forEach.call(document.querySelectorAll('.view-seg button'), function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-view') === state.schView));
    });
    var isCal = state.schView === 'cal';
    $('schCal').hidden = !isCal;
    $('schList').hidden = isCal;
    if (isCal) { clear($('schList')); return renderCalendar(rows); }
    clear($('schCal'));

    var box = $('schList'); clear(box);
    if (!rows.length) { box.appendChild(el('p', { cls: 'empty', text: '該当する予定はありません。' })); return; }
    var today = todayIso(), month = null, list = null, todayShown = false;
    rows.forEach(function (r) {
      var m = fmtMonth(r.date);
      if (m !== month) {
        month = m;
        box.appendChild(el('div', { cls: 'month', text: m }));
        if (r.date) phasesFor(r.date.slice(0, 7)).forEach(function (p) {
          box.appendChild(el('p', { cls: 'month-theme', text: '全体スケジュール：' + p.theme + (p.deadline ? '（目安：' + p.deadline + '）' : '') }));
        });
        list = el('ul', { cls: 'items' }); box.appendChild(list);
      }
      if (!todayShown && r.date && r.date >= today) {
        todayShown = true;
        list.appendChild(el('li', { cls: 'today-line', text: '今日 ' + fmtDay(today) }));
      }
      list.appendChild(rowItem(r));
    });
  }

  function rowItem(r) {
    if (r.kind === 'sch') return schItem(r.obj);
    var li = taskItem(r.obj);
    li.classList.add('kind-task');
    li.firstChild.insertBefore(el('span', { cls: 'badge' + (r.kind === 'taskStart' ? ' b-start' : ''), text: r.kind === 'taskStart' ? '▶ 開始' : r.kind === 'taskSpan' ? '期間中' : '〆 締め切り' }), li.firstChild.firstChild);
    return li;
  }

  /* ===== カレンダー表示 ===== */
  function isoOf(dt) { return dt.getUTCFullYear() + '-' + pad(dt.getUTCMonth() + 1) + '-' + pad(dt.getUTCDate()); }
  function shiftMonth(ym, n) {
    var p = ym.split('-'), dt = new Date(Date.UTC(+p[0], +p[1] - 1 + n, 1));
    return dt.getUTCFullYear() + '-' + pad(dt.getUTCMonth() + 1);
  }

  function renderCalendar(rows) {
    var box = $('schCal'); clear(box);
    var today = todayIso();
    if (!state.calMonth) state.calMonth = today.slice(0, 7);
    if (!state.calDay) state.calDay = today;

    var byDay = {}, undated = 0;
    rows.forEach(function (r) {
      if (!r.date) { undated++; return; }
      (byDay[r.date] = byDay[r.date] || []).push(r);
    });

    // 月の切り替え
    var p = state.calMonth.split('-');
    var go = function (n) { return function () { state.calMonth = shiftMonth(state.calMonth, n); state.calDay = state.calMonth + '-01'; renderSchedule(state.data); }; };
    box.appendChild(el('div', { cls: 'cal-nav' }, [
      btn('‹ 前の月', '', go(-1)),
      el('h2', { cls: 'cal-title', text: p[0] + '年' + (+p[1]) + '月' }),
      btn('次の月 ›', '', go(1))
    ]));
    if (state.calMonth !== today.slice(0, 7)) {
      box.appendChild(el('div', { cls: 'actions' }, [btn('今日に戻る', '', function () { state.calMonth = today.slice(0, 7); state.calDay = today; renderSchedule(state.data); })]));
    }

    // この月の全体スケジュール（テーマ・整えること）
    var pb = phaseBox(state.calMonth, p[0] + '年' + (+p[1]) + '月の全体スケジュール');
    if (pb) box.appendChild(pb);

    // マス目（日曜はじまり・6週固定）
    var grid = el('div', { cls: 'cal', attrs: { role: 'grid', 'aria-label': p[0] + '年' + (+p[1]) + '月のカレンダー' } });
    WEEK.forEach(function (w, i) { grid.appendChild(el('div', { cls: 'cal-wd' + (i === 0 ? ' sun' : i === 6 ? ' sat' : ''), text: w, attrs: { role: 'columnheader' } })); });
    var first = new Date(Date.UTC(+p[0], +p[1] - 1, 1));
    var start = new Date(first.getTime() - first.getUTCDay() * 864e5);
    for (var i = 0; i < 42; i++) {
      var dt = new Date(start.getTime() + i * 864e5), iso = isoOf(dt), list = byDay[iso] || [];
      var wd = dt.getUTCDay();
      var late = list.some(function (r) { return r.kind === 'sch' ? isSchLate(r.obj) : isTaskLate(r.obj); });
      var cls = 'cal-day' + (wd === 0 ? ' sun' : wd === 6 ? ' sat' : '') +
        (iso.slice(0, 7) !== state.calMonth ? ' is-other' : '') + (iso === today ? ' is-today' : '') +
        (iso === state.calDay ? ' is-sel' : '') + (late ? ' has-late' : '');
      var kids = [el('span', { cls: 'cal-num', text: dt.getUTCDate() })];
      var max = 3;
      list.slice(0, list.length > max ? max - 1 : max).forEach(function (r) { kids.push(calChip(r)); });
      if (list.length > max) kids.push(el('span', { cls: 'cal-more', text: '＋' + (list.length - (max - 1)) + '件' }));
      grid.appendChild(el('button', {
        cls: cls,
        attrs: { type: 'button', role: 'gridcell', 'aria-selected': String(iso === state.calDay), 'aria-label': fmtDay(iso) + (list.length ? '　' + list.length + '件' : '　なし') + (late ? '　期限切れあり' : '') },
        on: { click: (function (d) { return function () { state.calDay = d; if (d.slice(0, 7) !== state.calMonth) state.calMonth = d.slice(0, 7); renderSchedule(state.data); }; })(iso) }
      }, kids));
    }
    box.appendChild(grid);
    box.appendChild(el('p', { cls: 'cal-legend' }, [
      el('span', { cls: 'lg-sch', text: '予定（チームの色）' }),
      el('span', { cls: 'lg-task', text: 'タスク（▶開始日・〆締め切り）' }),
      el('span', { cls: 'lg-late', text: '期限切れ・未完了' })
    ]));
    if (undated) box.appendChild(el('p', { cls: 'muted', text: '日付未定の予定が ' + undated + ' 件あります（「一覧」で確認できます）。' }));

    // 選んだ日の中身
    var dayList = byDay[state.calDay] || [];
    var detail = el('section', { cls: 'cal-detail' }, [
      el('h2', { cls: 'sec' }, [document.createTextNode(fmtDay(state.calDay) + ' の予定・タスク'), el('span', { cls: 'count', text: dayList.length })])
    ]);
    if (state.auth && editableTeams().length) {
      var defTeam = state.schTeam || (state.auth.role === 'team' ? state.auth.team : '');
      detail.appendChild(el('div', { cls: 'actions' }, [
        btn('＋ この日に予定', 'btn-primary', function () { openForm('schedule', { team: defTeam, date: state.calDay }); }),
        btn('＋ この日から始めるタスク', '', function () { openForm('task', { team: defTeam, start: state.calDay }); }),
        btn('＋ この日が締め切りのタスク', '', function () { openForm('task', { team: defTeam, due: state.calDay }); })
      ]));
    }
    var ul = el('ul', { cls: 'items' }); ul.style.marginTop = '8px';
    if (!dayList.length) ul.appendChild(emptyLi('この日が開始日・締め切りのものや、この日の予定はありません。'));
    dayList.forEach(function (r) { ul.appendChild(rowItem(r)); });
    detail.appendChild(ul);
    // この日が期間中（開始日の翌日〜締め切りの前日）のタスク
    var span = state.schWithTasks ? state.data.tasks.filter(function (t) {
      return t.start && t.due && t.start < state.calDay && state.calDay < t.due && TASK_OPEN[t.status] &&
        (!state.schTeam || t.team === state.schTeam);
    }) : [];
    if (span.length) {
      detail.appendChild(el('h2', { cls: 'sec' }, [document.createTextNode('この日が期間中のタスク'), el('span', { cls: 'count', text: span.length })]));
      var su = el('ul', { cls: 'items' });
      span.forEach(function (t) { su.appendChild(rowItem({ kind: 'taskSpan', obj: t })); });
      detail.appendChild(su);
    }
    box.appendChild(detail);
  }

  function calChip(r) {
    var o = r.obj, isTask = r.kind === 'task' || r.kind === 'taskStart';
    var late = isTask ? isTaskLate(o) : isSchLate(o);
    var done = isTask ? !TASK_OPEN[o.status] : !!SCH_DONE[o.status];
    var chip = el('span', {
      cls: 'cal-ev' + (isTask ? ' is-task' : '') + (late ? ' is-late' : '') + (done ? ' is-done' : ''),
      text: (isTask ? (r.kind === 'taskStart' ? '▶' : '〆') : (o.start ? o.start + ' ' : '')) + o.title,
      color: isTask ? null : teamColor(o.team)
    });
    if (isTask) chip.style.borderLeftColor = safeColor(teamColor(o.team));
    return chip;
  }

  function renderTeam(d) {
    if (!state.teamSel || !d.teams.some(function (t) { return t.name === state.teamSel; })) {
      state.teamSel = (state.auth && state.auth.role === 'team') ? state.auth.team : (d.teams[0] ? d.teams[0].name : '');
    }
    teamChipList($('teamChips'), state.teamSel, false, function (v) { state.teamSel = v; renderTeam(state.data); });
    var page = $('teamPage'); clear(page);
    var t = d.teams.filter(function (x) { return x.name === state.teamSel; })[0];
    if (!t) { page.appendChild(el('p', { cls: 'empty', text: 'チームが登録されていません。' })); return; }

    var tasks = d.tasks.filter(function (x) { return x.team === t.name; });
    var open = tasks.filter(function (x) { return TASK_OPEN[x.status]; });
    var closed = tasks.filter(function (x) { return x.status === '完了' || x.status === '中止'; });
    var cands = tasks.filter(function (x) { return x.status === '候補'; });
    var editable = canEdit(t.name);

    var head = el('div', { cls: 'team-head' }, [
      el('h2', { text: t.name }),
      t.role ? el('p', { cls: 'team-role', text: t.role }) : null,
      el('dl', { cls: 'team-info' }, [
        el('dt', { text: 'リーダー' }), el('dd', { text: t.leader || '未定' }),
        el('dt', { text: '会計' }), el('dd', { text: t.treasurer || '未定' }),
        el('dt', { text: 'スケジュール管理' }), el('dd', { text: t.scheduler || '未定' }),
        el('dt', { text: 'メンバー' }), el('dd', { text: t.members || '未登録' })
      ]),
      el('div', { cls: 'actions' }, editable ? [
        btn('＋ 今週の報告', 'btn-accent', function () { openForm('report', { team: t.name, week: mondayOf(todayIso()) }); }),
        btn('＋ 他のチームにお願い', 'btn-primary', function () { openForm('request', { from: t.name }); }),
        btn('チーム情報を編集', '', function () { openTeamInfoForm(t); }),
        btn('＋ タスク', 'btn-primary', function () { openForm('task', { team: t.name }); }),
        btn('＋ 予定', '', function () { openForm('schedule', { team: t.name }); }),
        btn('＋ お知らせ', '', function () { openForm('notice', { team: t.name }); }),
        btn('＋ 予算', '', function () { openForm('budget', { team: t.name }); }),
        btn('＋ 決定事項', '', function () { openForm('decision', { team: t.name, date: todayIso() }); })
      ] : [btn('このチームのリーダーとしてログイン', '', function () { openLogin(t.name); })])
    ]);
    head.style.borderLeftColor = safeColor(t.color);
    page.appendChild(head);

    var notices = d.notices.filter(function (n) { return n.team === t.name; });
    if (notices.length) {
      page.appendChild(el('h2', { cls: 'sec', text: 'お知らせ' }));
      var nl = el('ul', { cls: 'items' }); notices.forEach(function (n) { nl.appendChild(noticeItem(n, { hideTeam: true })); }); page.appendChild(nl);
    }

    var reqs = d.requests || [];
    var incoming = reqs.filter(function (q) { return q.to === t.name; });
    var inOpen = incoming.filter(function (q) { return REQ_OPEN[q.status]; });
    page.appendChild(el('h2', { cls: 'sec' }, [document.createTextNode('このチームへのお願い'), el('span', { cls: 'count', text: inOpen.length })]));
    var il = el('ul', { cls: 'items' });
    if (!inOpen.length) il.appendChild(emptyLi('対応待ちのお願いはありません。'));
    inOpen.forEach(function (q) { il.appendChild(requestItem(q, { stripeTeam: q.from })); });
    page.appendChild(il);
    var outgoing = reqs.filter(function (q) { return q.from === t.name; });
    if (outgoing.length) {
      page.appendChild(el('h2', { cls: 'sec' }, [document.createTextNode('このチームから出したお願い'), el('span', { cls: 'count', text: outgoing.filter(function (q) { return REQ_OPEN[q.status]; }).length })]));
      var ol = el('ul', { cls: 'items' });
      outgoing.forEach(function (q) { ol.appendChild(requestItem(q)); });
      page.appendChild(ol);
    }
    var inDone = incoming.filter(function (q) { return !REQ_OPEN[q.status]; });
    if (inDone.length) {
      page.appendChild(el('div', { cls: 'actions' }, [btn((state.showDoneReq ? '対応済みのお願いを隠す' : '対応済みのお願いを表示') + '（' + inDone.length + '）', '', function () { state.showDoneReq = !state.showDoneReq; renderTeam(state.data); })]));
      if (state.showDoneReq) {
        var dl = el('ul', { cls: 'items' }); dl.style.marginTop = '8px';
        inDone.forEach(function (q) { dl.appendChild(requestItem(q, { stripeTeam: q.from })); });
        page.appendChild(dl);
      }
    }

    var reps = (d.reports || []).filter(function (r) { return r.team === t.name; });
    page.appendChild(el('h2', { cls: 'sec', text: '週の報告' }));
    var rl = el('ul', { cls: 'items' });
    if (!reps.length) rl.appendChild(emptyLi(editable ? 'まだ報告がありません。「＋ 今週の報告」から書けます。' : 'まだ報告がありません。'));
    reps.slice(0, state.showAllReports ? 50 : 3).forEach(function (r) { rl.appendChild(reportItem(r, { hideTeam: true })); });
    page.appendChild(rl);
    if (reps.length > 3) page.appendChild(el('div', { cls: 'actions' }, [btn(state.showAllReports ? '最新3件だけ表示' : '過去の報告をすべて表示（' + reps.length + '）', '', function () { state.showAllReports = !state.showAllReports; renderTeam(state.data); })]));

    page.appendChild(el('h2', { cls: 'sec' }, [document.createTextNode('未完了のタスク'), el('span', { cls: 'count', text: open.length })]));
    var tl = el('ul', { cls: 'items' });
    if (!open.length) tl.appendChild(emptyLi('未完了のタスクはありません。'));
    open.forEach(function (x) { tl.appendChild(taskItem(x, { hideTeam: true, showMemo: true })); });
    page.appendChild(tl);
    if (closed.length) {
      page.appendChild(el('div', { cls: 'actions' }, [btn((state.showDone ? '完了・中止を隠す' : '完了・中止を表示') + '（' + closed.length + '）', '', function () { state.showDone = !state.showDone; renderTeam(state.data); })]));
      if (state.showDone) {
        var cl = el('ul', { cls: 'items' }); cl.style.marginTop = '8px';
        closed.forEach(function (x) { cl.appendChild(taskItem(x, { hideTeam: true })); }); page.appendChild(cl);
      }
    }

    // やること候補（期限・担当なし。話し合って採用する）
    page.appendChild(el('h2', { cls: 'sec' }, [document.createTextNode('やること候補'), el('span', { cls: 'count', text: cands.length })]));
    if (!cands.length) {
      page.appendChild(el('ul', { cls: 'items' }, [emptyLi('候補はありません。')]));
    } else {
      page.appendChild(el('p', { cls: 'muted', text: 'チーム別年間計画の候補です。話し合って「やる」と決めたら' + (editable ? '「採用する」を押し、担当と期限を入れてください。' : '、リーダーが採用して担当と期限を入れます。') }));
      page.appendChild(el('div', { cls: 'actions' }, [btn((state.showCands ? '候補を隠す' : '候補を見る') + '（' + cands.length + '件）', state.showCands ? '' : 'btn-primary', function () { state.showCands = !state.showCands; renderTeam(state.data); })]));
      if (state.showCands) {
        var groups = {}, order = [];
        cands.forEach(function (x) {
          var m = String(x.memo || '').match(/^分類：([^／\n]+)/), g = m ? m[1] : 'その他';
          if (!groups[g]) { groups[g] = []; order.push(g); }
          groups[g].push(x);
        });
        order.forEach(function (g) {
          page.appendChild(el('h3', { cls: 'cand-group', text: g + '（' + groups[g].length + '）' }));
          var cu = el('ul', { cls: 'items' });
          groups[g].forEach(function (x) { cu.appendChild(taskItem(x, { hideTeam: true, cand: true })); });
          page.appendChild(cu);
        });
      }
    }

    var sch = d.schedule.filter(function (s) { return s.team === t.name && !SCH_DONE[s.status]; });
    page.appendChild(el('h2', { cls: 'sec' }, [document.createTextNode('このチームの未完了の予定'), el('span', { cls: 'count', text: sch.length })]));
    var sl = el('ul', { cls: 'items' });
    if (!sch.length) sl.appendChild(emptyLi('未完了の予定はありません。'));
    sch.forEach(function (s) { sl.appendChild(schItem(s, { hideTeam: true })); });
    page.appendChild(sl);

    var decs = (d.decisions || []).filter(function (x) { return x.team === t.name; });
    page.appendChild(el('h2', { cls: 'sec' }, [document.createTextNode('決定事項'), el('span', { cls: 'count', text: decs.length })]));
    var dl2 = el('ul', { cls: 'items' });
    if (!decs.length) dl2.appendChild(emptyLi('まだ決定事項はありません。'));
    decs.slice(0, 5).forEach(function (x) { dl2.appendChild(decisionItem(x, { hideTeam: true })); });
    page.appendChild(dl2);
    if (decs.length > 5) page.appendChild(el('div', { cls: 'actions' }, [btn('すべて見る（記録・資料タブ）', '', function () { state.decTeam = t.name; switchTab('materials'); })]));

    var tb = (d.budget || []).filter(function (b) { return b.team === t.name; });
    page.appendChild(el('h2', { cls: 'sec', text: '予算（だいたいかかりそうな金額）' }));
    page.appendChild(budgetSummaryBox(tb, 'このチームの見込み'));
    var bl = el('ul', { cls: 'items' });
    if (!tb.length) bl.appendChild(emptyLi(editable ? 'まだ項目がありません。「＋ 予算」から追加できます。' : 'まだ項目がありません。'));
    tb.forEach(function (b) { bl.appendChild(budgetItem(b, { hideTeam: true })); });
    page.appendChild(bl);

    var mats = d.materials.filter(function (m) { return m.team === t.name; });
    if (mats.length) {
      page.appendChild(el('h2', { cls: 'sec', text: '資料' }));
      var ml = el('ul', { cls: 'items' }); mats.forEach(function (m) { ml.appendChild(el('li', {}, [matCard(m)])); }); page.appendChild(ml);
    }
  }

  function matCard(m) {
    var href = m.url ? safeUrl(m.url) : null;
    var kids = [
      el('div', { cls: 'item-head' }, [teamTag(m.team), m.type ? el('span', { cls: 'badge', text: m.type }) : null]),
      el('p', { cls: 'mat-name', text: m.name || '（名称未設定）' }),
      m.desc ? el('p', { cls: 'item-meta', text: m.desc }) : null,
      el('span', { cls: 'mat-open', text: href ? '開く ↗' : 'リンク未設定' })
    ];
    return href ? el('a', { cls: 'mat', attrs: { href: href, target: '_blank', rel: 'noopener noreferrer' } }, kids)
                : el('div', { cls: 'mat is-disabled' }, kids);
  }

  function renderMaterials(d) {
    renderHandoutOpts(d);
    renderDecisions(d);
    teamChipList($('matChips'), state.matTeam, true, function (v) { state.matTeam = v; renderMaterials(state.data); });
    var ul = $('matList'); clear(ul);
    var mats = d.materials.filter(function (m) { return !state.matTeam || m.team === state.matTeam; });
    if (!mats.length) ul.appendChild(emptyLi('資料はありません。'));
    mats.forEach(function (m) { ul.appendChild(el('li', {}, [matCard(m)])); });
    var cb = $('contactBox'); clear(cb);
    if (d.settings.contact) cb.appendChild(el('div', { cls: 'contact' }, [el('h2', { cls: 'sec', text: '問い合わせ先' }), el('p', { text: d.settings.contact })]));
  }

  /* ===== 予算 ===== */
  function fmtYen(n) {
    if (n == null) return '';
    return Math.round(n).toLocaleString('ja-JP') + '円';
  }
  function fmtRange(lo, hi) {
    if (lo == null && hi == null) return '';
    if (lo == null || hi == null || lo === hi) return fmtYen(lo != null ? lo : hi);
    return fmtYen(lo).replace(/円$/, '') + '〜' + fmtYen(hi);
  }
  /** 1項目の見込み：実際の金額があればそれ、なければ少なめ〜多め */
  function itemRange(b) {
    if (b.actual != null) return { lo: b.actual, hi: b.actual };
    var lo = b.low != null ? b.low : b.high, hi = b.high != null ? b.high : b.low;
    return lo == null ? null : { lo: lo, hi: hi };
  }
  /** 支出の合計（収入は除く。「検討中」は withPending のときだけ入れる） */
  function sumBudget(list, withPending) {
    list = list.filter(function (b) { return b.kind !== '収入' && (withPending || b.status !== '検討中'); });
    var s = { lo: 0, hi: 0, missing: 0, fixed: 0, paid: 0, count: list.length };
    list.forEach(function (b) {
      var r = itemRange(b);
      if (!r) { s.missing++; return; }
      s.lo += r.lo; s.hi += r.hi;
      if (b.status === '確定') s.fixed += r.hi;
      if (b.status === '支払済') s.paid += (b.actual != null ? b.actual : r.hi);
    });
    return s;
  }

  function sumIncome(list, withPending) {
    var s = { lo: 0, hi: 0, count: 0 };
    list.forEach(function (b) {
      if (b.kind !== '収入' || (!withPending && b.status === '検討中')) return;
      var r = itemRange(b); s.count++;
      if (r) { s.lo += r.lo; s.hi += r.hi; }
    });
    return s;
  }
  function fmtDiff(lo, hi) {
    var f = function (n) { return (n >= 0 ? '+' : '−') + fmtYen(Math.abs(n)); };
    return lo === hi ? f(lo) : f(lo) + ' 〜 ' + f(hi);
  }

  function budgetItem(b, opts) {
    opts = opts || {};
    var r = itemRange(b);
    var badge = { '検討中': 'b-cand', '見込み': 'b-open', '確定': 'b-fixed', '支払済': 'b-paid' }[b.status] || 'b-open';
    var isIncome = b.kind === '収入';
    var kids = [
      el('div', { cls: 'item-head' }, [opts.hideTeam ? null : teamTag(b.team), isIncome ? el('span', { cls: 'badge b-income', text: '収入' }) : null, el('span', { cls: 'badge ' + badge, text: b.status })]),
      el('p', { cls: 'item-title', text: b.title }),
      r ? el('p', { cls: 'amount' + (isIncome ? ' income' : ''), text: (isIncome ? '収入 +' : '') + (b.actual != null ? '実際 ' + fmtYen(b.actual) : fmtRange(b.low, b.high)) + (b.status === '検討中' ? '（検討中・合計に入れていません）' : '') })
        : el('p', { cls: 'amount none', text: '金額未入力' }),
      b.actual != null && (b.low != null || b.high != null) ? el('p', { cls: 'item-meta', text: '見込み ' + fmtRange(b.low, b.high) }) : null,
      b.memo ? el('p', { cls: 'item-body', text: b.memo }) : null
    ];
    if (canEdit(b.team) && b.id) {
      kids.push(el('div', { cls: 'actions' }, [
        btn(r ? '編集' : '金額を入れる', r ? '' : 'btn-primary', function () { openForm('budget', b); }),
        b.status === '見込み' && r ? btn('確定にする', '', function () { quickStatus('budget', b.id, '確定'); }) : null,
        b.status !== '支払済' && r ? btn('支払済にする', '', function () { quickStatus('budget', b.id, '支払済'); }) : null
      ]));
    }
    return stripe(el('li', { cls: 'item' + (b.status === '支払済' ? ' is-done' : '') }, kids), b.team);
  }

  function budgetSummaryBox(list, title) {
    var s = sumBudget(list, false), sp = sumBudget(list, true);
    var inc = sumIncome(list, false);
    var hasPending = sp.hi !== s.hi || sp.lo !== s.lo;
    var kids = [el('p', { cls: 'bsum-label', text: title })];
    if (inc.count) {
      kids.push(el('div', { cls: 'bsum-grid' }, [
        el('span', { text: '収入' }), el('strong', { text: fmtRange(inc.lo, inc.hi) || '0円' }),
        el('span', { text: '支出' }), el('strong', { text: s.count - s.missing ? fmtRange(s.lo, s.hi) : '0円' }),
        el('span', { text: '収支差額' }), el('strong', { cls: 'bsum-diff' + (inc.lo - s.hi < 0 ? ' minus' : ''), text: fmtDiff(inc.lo - s.hi, inc.hi - s.lo) })
      ]));
      if (hasPending) kids.push(el('p', { cls: 'bsum-pending', text: '検討中の項目も入れると：支出 ' + fmtRange(sp.lo, sp.hi) + '／収支差額 ' + fmtDiff(inc.lo - sp.hi, inc.hi - sp.lo) }));
    } else {
      kids.push(el('p', { cls: 'bsum-total', text: s.count - s.missing ? fmtRange(s.lo, s.hi) : 'まだ金額が入っていません' }));
      if (hasPending) kids.push(el('p', { cls: 'bsum-pending', text: '検討中の項目も入れると ' + fmtRange(sp.lo, sp.hi) }));
    }
    kids.push(el('div', { cls: 'bsum-sub' }, [
      el('span', { text: '支出の項目 ' + s.count }),
      s.missing ? el('span', { cls: 'warn-text', text: '金額未入力 ' + s.missing }) : null,
      s.fixed ? el('span', { text: '確定 ' + fmtYen(s.fixed) }) : null,
      s.paid ? el('span', { text: '支払済 ' + fmtYen(s.paid) }) : null
    ]));
    return el('div', { cls: 'bsum' }, kids);
  }

  function renderBudget(d) {
    var all = d.budget || [];
    var box = $('budgetSummary'); clear(box);
    // 状況に合わせた案内（金額を入れるには、そのチームのリーダーとしてログインが必要）
    var guide;
    if (d.budget === undefined) {
      guide = 'Apps Script がまだ古いため、予算のデータが届いていません。事務局の方は、Code.gs を最新に貼り直して「デプロイを管理」→「新バージョン」でデプロイし、メニュー「運営ボード」→「予算の項目候補を入れる」を押してください。';
    } else if (!state.auth) {
      guide = '金額を入れるには、右上の「リーダー」から自分のチームの合言葉でログインしてください。ログインすると、自分のチームの項目に「金額を入れる」ボタンが出ます。';
    } else if (isAdmin()) {
      guide = '事務局としてログイン中：すべてのチームの項目に「金額を入れる」「編集」ボタンが出ます。';
    } else {
      guide = '「' + state.auth.team + '」のリーダーとしてログイン中：「' + state.auth.team + '」の項目に「金額を入れる」ボタンが出ます（他のチームの項目は見るだけです）。';
    }
    var g = el('div', { cls: 'callout' }, [el('p', { text: guide, attrs: { style: null } })]);
    g.firstChild.style.margin = '0';
    if (!state.auth && d.budget !== undefined) g.appendChild(el('div', { cls: 'actions' }, [btn('リーダーとしてログイン', 'btn-primary', function () { openLogin(); })]));
    box.appendChild(g);
    if (!state.auth || isAdmin() || d.budget === undefined) { /* 絞り込みはそのまま */ }
    else if (state.budgetTeam === '' && !state.budgetTeamAuto) { state.budgetTeam = state.auth.team; state.budgetTeamAuto = true; }
    if (d.settings.budgetNote) box.appendChild(el('div', { cls: 'callout budget-note' }, [el('p', { text: d.settings.budgetNote })]));
    var summary = budgetSummaryBox(all, '2027年の予算（全体）');
    // チーム別のグラフ：濃い部分＝少なめ、薄い部分＝多めまでの幅
    var groups = d.teams.map(function (t) { return t.name; }).concat([d.allTeam]).map(function (name) {
      var items = all.filter(function (b) { return b.team === name; });
      return { name: name, s: sumBudget(items), n: items.length };
    }).filter(function (g) { return g.n; });
    var max = Math.max.apply(null, groups.map(function (g) { return g.s.hi; }).concat([1]));
    var chart = el('div', { cls: 'bchart', attrs: { role: 'img', 'aria-label': 'チーム別の見込み金額' } });
    groups.forEach(function (g) {
      var c = safeColor(teamColor(g.name));
      var lo = el('span', { cls: 'lo' }), hi = el('span', { cls: 'hi' });
      lo.style.left = '0'; lo.style.width = (g.s.lo / max * 100) + '%'; lo.style.background = c;
      hi.style.left = (g.s.lo / max * 100) + '%'; hi.style.width = ((g.s.hi - g.s.lo) / max * 100) + '%'; hi.style.background = c;
      var label = !g.s.count ? '支出なし' : g.s.count - g.s.missing ? fmtRange(g.s.lo, g.s.hi) : '未入力';
      if (g.s.missing && g.s.count - g.s.missing) label += '（未入力' + g.s.missing + '）';
      chart.appendChild(el('div', { cls: 'brow' }, [
        el('span', { cls: 'brow-name', text: g.name }),
        el('div', { cls: 'bbar' }, [lo, hi]),
        el('span', { cls: 'brow-amt', text: label })
      ]));
    });
    summary.appendChild(chart);
    box.insertBefore(summary, box.firstChild);   // 合計をいちばん上に

    teamChipList($('budgetChips'), state.budgetTeam, true, function (v) { state.budgetTeam = v; renderBudget(state.data); });
    $('addBudgetBtn').hidden = !(state.auth && editableTeams().length);

    var list = $('budgetList'); clear(list);
    groups.filter(function (g) { return !state.budgetTeam || g.name === state.budgetTeam; }).forEach(function (g) {
      var head = el('div', { cls: 'bgroup-head', color: teamColor(g.name) }, [
        el('span', { text: g.name }),
        el('span', { cls: 'sum', text: !g.s.count ? '' : '支出 ' + (g.s.count - g.s.missing ? fmtRange(g.s.lo, g.s.hi) : '未入力') })
      ]);
      list.appendChild(head);
      var ul = el('ul', { cls: 'items' });
      all.filter(function (b) { return b.team === g.name; })
        .sort(function (a, b) { return (itemRange(a) ? 1 : 0) - (itemRange(b) ? 1 : 0); })   // 未入力を上に
        .forEach(function (b) { ul.appendChild(budgetItem(b, { hideTeam: true })); });
      list.appendChild(ul);
    });
    if (!groups.length) list.appendChild(el('p', { cls: 'empty', text: '予算の項目がまだありません。' }));
  }

  /* ===== 議事録の振り分け ===== */
  function renderMinutesOptions(d) {
    var sel = $('minutesSel'), cur = sel.value; clear(sel);
    var list = d.minutes.slice().sort(function (a, b) {
      var ua = a.status === '振り分け済' ? 1 : 0, ub = b.status === '振り分け済' ? 1 : 0;
      return ua - ub || (b.date || '').localeCompare(a.date || '');
    });
    if (!list.length) sel.appendChild(el('option', { text: '（議事録シートに登録がありません）', attrs: { value: '' } }));
    list.forEach(function (m) {
      sel.appendChild(el('option', { text: '【' + m.status + '】' + (m.date ? fmtDay(m.date) + ' ' : '') + m.title, attrs: { value: m.id } }));
    });
    if (cur && list.some(function (m) { return m.id === cur; })) sel.value = cur;
  }

  function setDistMode(mode) {
    state.dist.mode = mode;
    Array.prototype.forEach.call(document.querySelectorAll('#panel-dist .seg button'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-mode') === mode)); });
    $('distSheet').hidden = mode !== 'sheet';
    $('distPaste').hidden = mode !== 'paste';
  }

  function analyze() {
    if (!state.auth) return openLogin();
    var req;
    if (state.dist.mode === 'sheet') {
      if (!$('minutesSel').value) return toast('議事録を選んでください', true);
      req = { minutesId: $('minutesSel').value };
    } else {
      var text = $('pasteText').value;
      if (!text.trim()) return toast('文章を貼り付けてください', true);
      req = { text: text, title: $('pasteTitle').value, date: $('pasteDate').value };
    }
    var b = $('analyzeBtn'); b.disabled = true; b.textContent = '読み取り中…';
    call('analyzeMinutes', [state.auth.token, req], function (r) {
      b.disabled = false; b.textContent = '振り分け候補を作る';
      // 登録済み・権限のないチームの行は最初から外しておく（リーダーは自分のチーム分だけ選ばれた状態になる）
      r.items.forEach(function (it) { if (it.exists || (it.team && !canEdit(it.team))) it.checked = false; });
      r.req = req;
      state.dist.result = r; state.dist.lastAdded = null;
      renderDistResult();
      $('distResult').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, function (msg) { b.disabled = false; b.textContent = '振り分け候補を作る'; toast(msg, true); });
  }

  function candProblem(it) {
    if (!it.team) return 'チームを選んでください（自動では判定できませんでした）';
    if (!canEdit(it.team)) return '「' + it.team + '」の登録は、そのチームのリーダーか事務局が行います';
    if (!it.title.trim()) return '内容が空です';
    if (it.kind === 'schedule' && !it.due) return '予定として登録するには日付が必要です';
    return '';
  }

  function renderDistResult() {
    var box = $('distResult'); clear(box);
    var r = state.dist.result;
    if (state.dist.lastAdded) box.appendChild(el('div', { cls: 'result', text: state.dist.lastAdded }));
    if (!r) return;
    var d = state.data, items = r.items;

    box.appendChild(el('h2', { cls: 'sec', text: '「' + r.title + '」の振り分け候補（' + items.length + '行）' }));
    if (!items.length) { box.appendChild(el('p', { cls: 'empty', text: '読み取れる行がありませんでした。' })); return; }

    // チームごとの件数
    var counts = {};
    items.forEach(function (it) { if (it.checked) counts[it.team || '未分類'] = (counts[it.team || '未分類'] || 0) + 1; });
    box.appendChild(el('div', { cls: 'actions' }, Object.keys(counts).map(function (k) {
      return el('span', { cls: 'team-tag', text: k + ' ' + counts[k] + '件', color: k === '未分類' ? '#c4001a' : teamColor(k) });
    })));
    box.appendChild(el('div', { cls: 'actions' }, [
      btn('登録できる行をすべて選ぶ', '', function () { items.forEach(function (it) { it.checked = !candProblem(it) && !it.exists; }); renderDistResult(); }),
      btn('すべて外す', '', function () { items.forEach(function (it) { it.checked = false; }); renderDistResult(); })
    ]));

    var teamOpts = [''].concat(d.teams.map(function (t) { return t.name; }), [d.allTeam]);
    var list = el('div', { cls: 'items' }); list.style.marginTop = '10px';
    items.forEach(function (it) {
      var problem = candProblem(it);
      var howLabel = { tag: '印で判定', section: '見出しで判定', keyword: 'キーワードで判定', none: '未分類' }[it.how] || '';
      var cb = el('input', { attrs: { type: 'checkbox', 'aria-label': '登録する' } });
      cb.checked = !!it.checked;
      cb.addEventListener('change', function () { it.checked = cb.checked; renderDistResult(); });

      var kindSel = el('select', {}, [el('option', { text: 'タスク', attrs: { value: 'task' } }), el('option', { text: '予定', attrs: { value: 'schedule' } }), el('option', { text: '決定事項', attrs: { value: 'decision' } })]);
      kindSel.value = it.kind;
      kindSel.addEventListener('change', function () { it.kind = kindSel.value; renderDistResult(); });

      var teamSel = el('select', {}, teamOpts.map(function (v) { return el('option', { text: v || '（未分類）', attrs: { value: v } }); }));
      teamSel.value = it.team || '';
      teamSel.addEventListener('change', function () { it.team = teamSel.value; if (it.team && !candProblem(it)) it.checked = true; renderDistResult(); });

      var titleIn = el('input', { attrs: { type: 'text', maxlength: '200' } }); titleIn.value = it.title;
      titleIn.addEventListener('input', function () { it.title = titleIn.value; });
      var ownerIn = el('input', { attrs: { type: 'text', maxlength: '40', placeholder: '未定' } }); ownerIn.value = it.owner;
      ownerIn.addEventListener('input', function () { it.owner = ownerIn.value; });
      var dueIn = el('input', { attrs: { type: 'date' } }); dueIn.value = it.due;
      dueIn.addEventListener('change', function () { it.due = dueIn.value; renderDistResult(); });

      list.appendChild(el('div', { cls: 'cand ' + (it.checked ? 'is-on' : 'is-off') }, [
        el('div', { cls: 'cand-top' }, [
          el('label', {}, [cb, document.createTextNode('登録する')]),
          el('span', { cls: 'badge how-' + it.how, text: howLabel }),
          it.team ? teamTag(it.team) : null,
          el('span', { cls: 'muted', text: it.reason })
        ]),
        el('p', { cls: 'cand-orig', text: '原文（' + it.line + '行目）：' + it.original }),
        el('div', { cls: 'cand-grid' }, [
          el('label', { cls: 'field' }, [el('span', { text: '種類' }), kindSel]),
          el('label', { cls: 'field' }, [el('span', { text: 'チーム' }), teamSel]),
          el('label', { cls: 'field wide' }, [el('span', { text: it.kind === 'schedule' ? '予定の内容' : it.kind === 'decision' ? '決まったこと' : 'タスクの内容' }), titleIn]),
          el('label', { cls: 'field' }, [el('span', { text: '担当' }), ownerIn]),
          el('label', { cls: 'field' }, [el('span', { text: it.kind === 'task' ? '締め切り' : '日付' }), dueIn])
        ]),
        it.exists ? el('p', { cls: 'warn', text: '同じ内容がすでに登録されています（二重登録に注意）' }) : null,
        it.checked && problem ? el('p', { cls: 'warn', text: problem }) : null
      ]));
    });
    box.appendChild(list);

    var ready = items.filter(function (it) { return it.checked && !candProblem(it); });
    var blocked = items.filter(function (it) { return it.checked && candProblem(it); }).length;
    var regBtn = el('button', { cls: 'btn btn-accent', text: '選んだ ' + ready.length + ' 件を登録', attrs: { type: 'button', disabled: !ready.length } });
    regBtn.addEventListener('click', function () { register(ready, regBtn); });
    box.appendChild(el('div', { cls: 'sticky-foot' }, [
      regBtn,
      blocked ? el('span', { cls: 'muted', text: '※ 赤い注意がある ' + blocked + ' 件は登録されません' }) : null
    ]));
  }

  function register(ready, b) {
    var r = state.dist.result;
    b.disabled = true; b.textContent = '登録中…';
    var payload = {
      minutesId: r.minutesId || '',
      title: r.title, date: r.date || '',
      text: r.minutesId ? '' : (r.req && r.req.text) || '',
      items: ready.map(function (it) { return { kind: it.kind, team: it.team, title: it.title, owner: it.owner, due: it.due, original: it.original }; })
    };
    call('registerFromMinutes', [state.auth.token, payload], function (res) {
      ready.forEach(function (it) { it.checked = false; it.exists = true; });
      var msg = 'タスク' + res.tasks + '件・予定' + res.schedules + '件・決定事項' + (res.decisions || 0) + '件を登録しました。';
      if (res.skipped && res.skipped.length) msg += '（登録できなかった行：' + res.skipped.length + '件）';
      state.dist.lastAdded = msg;
      if (r.req && r.req.text) { r.minutesId = ''; r.req.text = ''; } // 貼り付け分は議事録シートにも保存済み
      if (res.data) applyData(res.data);
      renderDistResult();
      toast(msg);
    }, function (msg) { b.disabled = false; b.textContent = '登録'; toast(msg, true); });
  }

  /* ===== フォーム（追加・編集） ===== */
  var FORMS = {
    task: { title: 'タスク', fields: [
      { k: 'team', label: 'チーム', type: 'team' },
      { k: 'title', label: 'タスクの内容', type: 'text', req: true, max: 200 },
      { k: 'detail', label: '内容・詳細（何を・どこまでやるか）', type: 'textarea', max: 1000 },
      { k: 'owner', label: '担当', type: 'text', max: 40 },
      { k: 'start', label: '開始日（取りかかる日）', type: 'date' },
      { k: 'due', label: '締め切り', type: 'date' },
      { k: 'status', label: '状態', type: 'select', opts: TASK_STATUS, def: '未着手' },
      { k: 'result', label: '結果・決まったこと（完了したら）', type: 'textarea', max: 1000 },
      { k: 'memo', label: 'メモ', type: 'textarea', max: 1000 }
    ] },
    decision: { title: '決定事項', fields: [
      { k: 'date', label: '決まった日', type: 'date', req: true },
      { k: 'team', label: 'チーム', type: 'team' },
      { k: 'title', label: '決まったこと（例：ポスターはA2サイズ・50枚）', type: 'textarea', req: true, max: 500 },
      { k: 'place', label: '決めた場（例：第2回全体会議、デザイン会議）', type: 'text', max: 80 },
      { k: 'related', label: '関連するタスク（あれば）', type: 'text', max: 200 }
    ] },
    schedule: { title: '予定', fields: [
      { k: 'date', label: '日付', type: 'date', req: true },
      { k: 'start', label: '開始', type: 'time' },
      { k: 'end', label: '終了', type: 'time' },
      { k: 'title', label: '内容', type: 'text', req: true, max: 200 },
      { k: 'team', label: 'チーム', type: 'team' },
      { k: 'place', label: '場所', type: 'text', max: 80 },
      { k: 'status', label: '状態', type: 'select', opts: SCH_STATUS, def: '予定' },
      { k: 'note', label: '備考', type: 'textarea', max: 500 }
    ] },
    notice: { title: 'お知らせ', fields: [
      { k: 'team', label: 'チーム', type: 'team' },
      { k: 'importance', label: '重要度', type: 'select', opts: ['通常', '重要', '緊急'], def: '通常' },
      { k: 'title', label: '見出し', type: 'text', req: true, max: 120 },
      { k: 'body', label: '本文', type: 'textarea', max: 2000 },
      { k: 'files', label: '添付ファイル（PDF・画像・Word・Excelなど。5ファイル・各10MBまで）', type: 'files' },
      { k: 'visible', label: 'ボードに表示する（外すと非表示）', type: 'check', def: true }
    ] },
    budget: { title: '予算の項目', fields: [
      { k: 'team', label: 'チーム', type: 'team' },
      { k: 'title', label: '項目（例：ポスターの印刷）', type: 'text', req: true, max: 120 },
      { k: 'kind', label: '区分', type: 'select', opts: BUDGET_KIND, def: '支出' },
      { k: 'low', label: '見込み・少なめ（円。「3万」「30000」どちらでも）', type: 'yen' },
      { k: 'high', label: '見込み・多め（円。だいたいの上限。分からなければ空欄）', type: 'yen' },
      { k: 'actual', label: '実際の金額（確定・支払ったら）', type: 'yen' },
      { k: 'status', label: '状態', type: 'select', opts: BUDGET_STATUS, def: '見込み' },
      { k: 'memo', label: 'メモ（数量・見積もり先など）', type: 'textarea', max: 500 }
    ] },
    request: { title: '他のチームへのお願い', fields: [
      { k: 'from', label: 'お願いするチーム', type: 'team', fixedOnEdit: true },
      { k: 'to', label: 'お願いされるチーム', type: 'teamAll', fixedOnEdit: true },
      { k: 'title', label: 'お願いの内容（例：出演者が決まったら名前と写真を共有してほしい）', type: 'textarea', req: true, max: 300 },
      { k: 'due', label: 'いつまでに', type: 'date' },
      { k: 'status', label: '状態', type: 'select', opts: REQ_STATUS, def: '未対応' },
      { k: 'reply', label: '返事（お願いされた側が書く）', type: 'textarea', max: 1000 }
    ] },
    report: { title: '週の報告', fields: [
      { k: 'team', label: 'チーム', type: 'team' },
      { k: 'week', label: '週（その週の月曜日の日付）', type: 'date', req: true },
      { k: 'done', label: '進んだこと', type: 'textarea', max: 1000 },
      { k: 'next', label: '次にやること', type: 'textarea', max: 1000 },
      { k: 'ask', label: '相談・困りごと（主催・他チームに相談したいこと、決めてほしいこと）', type: 'textarea', max: 1000 },
      { k: 'status', label: '相談の対応状況', type: 'select', opts: ASK_STATUS, def: 'なし' },
      { k: 'reply', label: '対応メモ（返事・決まったこと）', type: 'textarea', max: 1000 }
    ] }
  };

  /* ===== 添付ファイル ===== */
  var ATTACH_EXT = ['pdf', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'txt', 'csv', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'zip'];
  var INLINE_TYPES = { 'application/pdf': 1, 'image/jpeg': 1, 'image/png': 1, 'image/gif': 1, 'image/webp': 1 };
  var ATTACH_MAX = 10 * 1024 * 1024, ATTACH_FILES = 5;
  function extOf(name) { var m = String(name).toLowerCase().match(/\.([a-z0-9]{1,5})$/); return m ? m[1] : ''; }
  function fmtSize(n) { return n >= 1048576 ? (Math.round(n / 104857.6) / 10) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB'; }
  function fileIcon(name) {
    var e = extOf(name);
    return e === 'pdf' ? 'PDF' : /^(jpe?g|png|gif|webp|heic|heif)$/.test(e) ? '画像' : /^(xlsx?|csv)$/.test(e) ? '表' : /^(docx?|txt)$/.test(e) ? '文書' : /^pptx?$/.test(e) ? 'スライド' : 'ファイル';
  }

  /** お知らせの入力画面の添付欄。選んだらすぐアップロードし、IDの一覧を値にする */
  function fileField(initial) {
    var list = initial.map(function (f) { return { id: f.id, name: f.name, size: f.size }; });
    var input = { uploading: 0 };
    Object.defineProperty(input, 'value', { get: function () { return list.map(function (f) { return { id: f.id }; }); } });
    var node = el('div', { cls: 'att-field' });
    var picker = el('input', { attrs: { type: 'file', multiple: true, accept: ATTACH_EXT.map(function (e) { return '.' + e; }).join(',') } });
    picker.className = 'visually-hidden';
    picker.addEventListener('change', function () {
      Array.prototype.forEach.call(picker.files, upload);
      picker.value = '';
    });
    function upload(file) {
      if (list.length + input.uploading >= ATTACH_FILES) return toast('添付は' + ATTACH_FILES + 'ファイルまでです', true);
      if (ATTACH_EXT.indexOf(extOf(file.name)) < 0) return toast('「' + file.name + '」はこの種類のため添付できません', true);
      if (file.size > ATTACH_MAX) return toast('「' + file.name + '」は10MBを超えています', true);
      input.uploading++; render();
      var reader = new FileReader();
      reader.onload = function () {
        call('uploadAttachment', [state.auth.token, { name: file.name, data: reader.result }], function (r) {
          input.uploading--; list.push(r.file); render();
        }, function (msg) { input.uploading--; render(); toast(msg, true); });
      };
      reader.onerror = function () { input.uploading--; render(); toast('ファイルを読み込めませんでした', true); };
      reader.readAsDataURL(file);
    }
    function render() {
      clear(node);
      list.forEach(function (f, i) {
        node.appendChild(el('div', { cls: 'att att-edit' }, [
          el('span', { cls: 'att-icon', text: fileIcon(f.name) }), el('span', { cls: 'att-name', text: f.name }), el('span', { cls: 'att-size', text: fmtSize(f.size) }),
          el('button', { cls: 'att-remove', text: '外す', attrs: { type: 'button', 'aria-label': f.name + 'を外す' }, on: { click: function () { list.splice(i, 1); render(); } } })
        ]));
      });
      if (input.uploading) node.appendChild(el('p', { cls: 'muted', text: 'アップロード中…（' + input.uploading + '件）' }));
      if (list.length + input.uploading < ATTACH_FILES) {
        node.appendChild(el('button', { cls: 'btn btn-sm', text: '＋ ファイルを選ぶ', attrs: { type: 'button' }, on: { click: function () { picker.click(); } } }));
      }
      node.appendChild(picker);
      if (list.length) node.appendChild(el('p', { cls: 'muted', text: '「外す」を押して保存すると、そのファイルは削除されます（ドライブのゴミ箱に30日間残ります）。' }));
    }
    render();
    return { node: node, input: input };
  }

  /** 添付を開く：閲覧合言葉の確認を通してファイルを取り出し、画像は表示・それ以外は開く／保存 */
  function openAttachment(f) {
    toast('「' + f.name + '」を読み込んでいます…');
    call('getAttachment', [f.id], function (r) {
      var bin = atob(r.data), bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var inline = !!INLINE_TYPES[r.type];
      var blob = new Blob([bytes], { type: inline ? r.type : 'application/octet-stream' });
      var url = URL.createObjectURL(blob);
      $('toast').hidden = true;
      openModal(r.name);
      var form = $('modalForm');
      if (/^image\//.test(r.type) && inline) {
        var img = document.createElement('img');
        img.src = url; img.alt = r.name; img.className = 'att-preview';
        form.appendChild(img);
      } else {
        form.appendChild(el('p', { text: fileIcon(r.name) + '（' + fmtSize(bytes.length) + '）' }));
      }
      var acts = el('div', { cls: 'actions' });
      if (inline) {
        var openA = document.createElement('a');
        openA.href = url; openA.target = '_blank'; openA.rel = 'noopener'; openA.className = 'btn btn-primary'; openA.textContent = '別の画面で開く';
        acts.appendChild(openA);
      }
      var saveA = document.createElement('a');
      saveA.href = url; saveA.download = r.name; saveA.className = 'btn'; saveA.textContent = '端末に保存';
      acts.appendChild(saveA);
      acts.appendChild(el('button', { cls: 'btn', text: '閉じる', attrs: { type: 'button' }, on: { click: function () { closeModal(); } } }));
      form.appendChild(acts);
      setTimeout(function () { URL.revokeObjectURL(url); }, 10 * 60 * 1000);
    });
  }

  /* ===== 日付の選択（大きなカレンダー） ===== */
  function isoFromParts(y, m, d) { return y + '-' + pad(m) + '-' + pad(d); }
  function addDays(iso, n) {
    var p = iso.split('-'), dt = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]) + n * 864e5);
    return isoFromParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
  function monthEnd(iso, plus) {
    var p = iso.split('-'), dt = new Date(Date.UTC(+p[0], +p[1] - 1 + plus + 1, 0));
    return isoFromParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }

  /** 値は hidden の input に入る（フォームの送信は今までと同じ） */
  function datePicker(value, allowEmpty) {
    var input = el('input', { attrs: { type: 'hidden' } });
    input.value = /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value : '';
    var view = (input.value || todayIso()).slice(0, 7);
    var open = !input.value;           // 未設定なら最初から開いておく
    var node = el('div', { cls: 'dp' });

    function set(iso) { input.value = iso; if (iso) view = iso.slice(0, 7); open = false; render(); }
    function render() {
      clear(node);
      var shown = input.value ? input.value.replace(/-/g, '/') + ' ' + fmtDay(input.value).replace(/^.*(\(.\))$/, '$1') : '未設定';
      node.appendChild(el('button', { cls: 'dp-display' + (input.value ? '' : ' is-empty'), text: shown + (open ? '　▲' : '　▼ カレンダー'), attrs: { type: 'button', 'aria-expanded': String(open) },
        on: { click: function () { open = !open; render(); } } }));
      var t = todayIso();
      var quick = [['今日', t], ['明日', addDays(t, 1)], ['1週間後', addDays(t, 7)], ['今月末', monthEnd(t, 0)], ['来月末', monthEnd(t, 1)]];
      var qs = el('div', { cls: 'dp-quick' });
      quick.forEach(function (q) { qs.appendChild(el('button', { cls: 'chip', text: q[0], attrs: { type: 'button' }, on: { click: function () { set(q[1]); } } })); });
      if (allowEmpty && input.value) qs.appendChild(el('button', { cls: 'chip', text: '期限なし', attrs: { type: 'button' }, on: { click: function () { set(''); } } }));
      node.appendChild(qs);
      if (!open) return;

      var p = view.split('-'), y = +p[0], m = +p[1];
      var nav = el('div', { cls: 'dp-nav' }, [
        el('button', { cls: 'btn btn-sm', text: '‹ 前の月', attrs: { type: 'button' }, on: { click: function () { view = shiftMonth(view, -1); render(); } } }),
        el('strong', { text: y + '年' + m + '月' }),
        el('button', { cls: 'btn btn-sm', text: '次の月 ›', attrs: { type: 'button' }, on: { click: function () { view = shiftMonth(view, 1); render(); } } })
      ]);
      node.appendChild(nav);
      var grid = el('div', { cls: 'dp-grid', attrs: { role: 'grid', 'aria-label': y + '年' + m + '月' } });
      WEEK.forEach(function (w, i) { grid.appendChild(el('span', { cls: 'dp-wd' + (i === 0 ? ' sun' : i === 6 ? ' sat' : ''), text: w })); });
      var first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
      var days = new Date(Date.UTC(y, m, 0)).getUTCDate();
      for (var i = 0; i < first; i++) grid.appendChild(el('span', { cls: 'dp-blank' }));
      for (var d = 1; d <= days; d++) {
        var iso = isoFromParts(y, m, d), wd = (first + d - 1) % 7;
        grid.appendChild(el('button', {
          cls: 'dp-day' + (wd === 0 ? ' sun' : wd === 6 ? ' sat' : '') + (iso === t ? ' is-today' : '') + (iso === input.value ? ' is-sel' : ''),
          text: d,
          attrs: { type: 'button', 'aria-label': fmtDay(iso), 'aria-pressed': String(iso === input.value) },
          on: { click: (function (v) { return function () { set(v); }; })(iso) }
        }));
      }
      node.appendChild(grid);
    }
    render();
    return { node: node, input: input };
  }

  var lastFocus = null;
  function openModal(title) {
    lastFocus = document.activeElement;
    $('modalTitle').textContent = title;
    clear($('modalForm'));
    $('modal').hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeModal() {
    if (state.gate) return;
    $('modal').hidden = true;
    document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function openForm(kind, rec) {
    if (!state.auth) return openLogin(rec && rec.team);
    var def = FORMS[kind], isEdit = !!(rec && rec.id);
    var teams = editableTeams();
    if (!teams.length) return toast('編集できるチームがありません', true);
    openModal(def.title + (isEdit ? 'を編集' : 'を追加'));
    var form = $('modalForm'), inputs = {};

    def.fields.forEach(function (f) {
      var v = rec && rec[f.k] != null ? rec[f.k] : (f.def != null ? f.def : '');
      var input;
      if (isEdit && f.fixedOnEdit) {
        input = el('select', {}, [el('option', { text: v, attrs: { value: v } })]);
        input.disabled = true;
      } else if (f.type === 'team') {
        input = el('select', {}, teams.map(function (t) { return el('option', { text: t, attrs: { value: t } }); }));
        input.value = teams.indexOf(v) >= 0 ? v : teams[0];
        if (teams.length === 1) input.disabled = true;
      } else if (f.type === 'teamAll') {
        var all = state.data.teams.map(function (t) { return t.name; }).concat([state.data.allTeam]);
        input = el('select', {}, all.map(function (t) { return el('option', { text: t, attrs: { value: t } }); }));
        input.value = all.indexOf(v) >= 0 ? v : all.filter(function (x) { return editableTeams().indexOf(x) < 0; })[0] || all[0];
      } else if (f.type === 'select') {
        input = el('select', {}, f.opts.map(function (o) { return el('option', { text: o, attrs: { value: o } }); }));
        input.value = f.opts.indexOf(v) >= 0 ? v : f.def;
      } else if (f.type === 'textarea') {
        input = el('textarea', { attrs: { maxlength: String(f.max), rows: '4' } }); input.value = v; input.style.minHeight = '110px';
      } else if (f.type === 'check') {
        input = el('input', { attrs: { type: 'checkbox' } }); input.checked = v !== false;
        inputs[f.k] = input;
        form.appendChild(el('label', { cls: 'field-check' }, [input, document.createTextNode(f.label)]));
        return;
      } else if (f.type === 'yen') {
        input = el('input', { attrs: { type: 'text', inputmode: 'decimal', maxlength: '20', placeholder: '例：30000 / 3万' } });
        input.value = v === null || v === undefined ? '' : String(v);
      } else if (f.type === 'files') {
        var ff = fileField(v || []);
        inputs[f.k] = ff.input;
        form.appendChild(el('div', { cls: 'field' }, [el('span', { text: f.label }), ff.node]));
        return;
      } else if (f.type === 'date') {
        // 大きなボタンで選べる独自のカレンダー（<label>で囲むとボタンが誤反応するので div にする）
        var dp = datePicker(v, !f.req);
        inputs[f.k] = dp.input;
        form.appendChild(el('div', { cls: 'field' }, [el('span', { text: f.label + (f.req ? '（必須）' : '') }), dp.node]));
        return;
      } else {
        input = el('input', { attrs: { type: f.type, maxlength: f.max ? String(f.max) : null } });
        input.value = f.type === 'time' && v ? ('0' + v).slice(-5) : v;
      }
      if (f.req) input.required = true;
      inputs[f.k] = input;
      form.appendChild(el('label', { cls: 'field' }, [el('span', { text: f.label + (f.req ? '（必須）' : '') }), input]));
    });

    var err = el('p', { cls: 'form-error', attrs: { role: 'alert' } }); err.hidden = true;
    var submit = el('button', { cls: 'btn btn-accent', text: isEdit ? '保存する' : '追加する', attrs: { type: 'submit' } });
    form.appendChild(err);
    form.appendChild(el('div', { cls: 'actions' }, [submit, el('button', { cls: 'btn', text: 'キャンセル', attrs: { type: 'button' }, on: { click: closeModal } })]));

    form.onsubmit = function (e) {
      e.preventDefault();
      var payload = isEdit ? { id: rec.id } : {};
      var missing = [];
      if (Object.keys(inputs).some(function (k) { return inputs[k].uploading; })) {
        err.textContent = 'ファイルのアップロードが終わるまでお待ちください。'; err.hidden = false; return;
      }
      def.fields.forEach(function (f) {
        var inp = inputs[f.k];
        payload[f.k] = f.type === 'check' ? inp.checked : inp.value;
        if (f.req && !String(inp.value).trim()) missing.push(f.label);
      });
      if (missing.length) { err.textContent = missing.join('・') + 'を入力してください。'; err.hidden = false; return; }
      submit.disabled = true; submit.textContent = '保存中…';
      call('saveRecord', [state.auth.token, kind, payload], function (r) {
        closeModal();
        if (r.data) applyData(r.data);
        toast(r.message || '保存しました');
      }, function (msg) { submit.disabled = false; submit.textContent = isEdit ? '保存する' : '追加する'; err.textContent = msg; err.hidden = false; });
    };
    var first = form.querySelector('input:not([disabled]),select:not([disabled]),textarea');
    if (first) first.focus();
  }

  /** 「完了にする」：結果を書いて、決定事項にも残せる */
  function openCompleteForm(t) {
    if (!canEdit(t.team)) return openLogin(t.team);
    openModal('完了の記録');
    var form = $('modalForm');
    form.appendChild(el('p', { cls: 'complete-title', text: t.title }));
    var result = el('textarea', { attrs: { maxlength: '1000', rows: '4', placeholder: '例：B案に決定。A2サイズ50枚を〇〇印刷に依頼（1/20納品）' } });
    result.value = t.result || '';
    result.style.minHeight = '110px';
    form.appendChild(el('label', { cls: 'field' }, [el('span', { text: '結果・決まったこと（あとから見返せるように）' }), result]));
    var toDec = el('input', { attrs: { type: 'checkbox' } }); toDec.checked = true;
    form.appendChild(el('label', { cls: 'field-check' }, [toDec, document.createTextNode('決定事項の一覧にも記録する')]));
    var place = el('input', { attrs: { type: 'text', maxlength: '80', placeholder: '例：デザイン会議（なくてもOK）' } });
    form.appendChild(el('label', { cls: 'field' }, [el('span', { text: '決めた場' }), place]));
    var err = el('p', { cls: 'form-error', attrs: { role: 'alert' } }); err.hidden = true;
    var submit = el('button', { cls: 'btn btn-accent', text: '✓ 完了にする', attrs: { type: 'submit' } });
    form.appendChild(err);
    form.appendChild(el('div', { cls: 'actions' }, [submit, el('button', { cls: 'btn', text: 'キャンセル', attrs: { type: 'button' }, on: { click: closeModal } })]));
    form.onsubmit = function (e) {
      e.preventDefault();
      var text = result.value.trim();
      submit.disabled = true; submit.textContent = '保存中…';
      call('saveRecord', [state.auth.token, 'task', { id: t.id, status: '完了', result: text }], function (r) {
        if (toDec.checked && text) {
          call('saveRecord', [state.auth.token, 'decision', { date: todayIso(), team: t.team, title: text, place: place.value, related: t.title }], function (r2) {
            closeModal(); if (r2.data) applyData(r2.data); toast('完了にして、決定事項にも記録しました');
          }, function (msg) {
            closeModal(); if (r.data) applyData(r.data); toast('完了にしましたが、決定事項の記録に失敗しました：' + msg, true);
          });
        } else {
          closeModal(); if (r.data) applyData(r.data); toast('完了にしました');
        }
      }, function (msg) { submit.disabled = false; submit.textContent = '✓ 完了にする'; err.textContent = msg; err.hidden = false; });
    };
    result.focus();
  }

  function decisionItem(dc, opts) {
    opts = opts || {};
    var meta = [];
    if (dc.place) meta.push('決めた場：' + dc.place);
    if (dc.related) meta.push('関連タスク：' + dc.related);
    return stripe(el('li', { cls: 'item' }, [
      el('div', { cls: 'item-head' }, [el('span', { cls: 'dec-date', text: dc.date ? fmtDay(dc.date) : '日付なし' }), opts.hideTeam ? null : teamTag(dc.team)]),
      el('p', { cls: 'item-title', text: dc.title }),
      meta.length ? el('p', { cls: 'dec-meta', text: meta.join('　') }) : null,
      canEdit(dc.team) && dc.id ? el('div', { cls: 'actions' }, [btn('編集', '', function () { openForm('decision', dc); })]) : null
    ]), dc.team);
  }

  function renderDecisions(d) {
    var all = d.decisions || [];
    var q = String(state.decQuery || '').trim().toLowerCase();
    teamChipList($('decChips'), state.decTeam, true, function (v) { state.decTeam = v; renderDecisions(state.data); });
    $('addDecBtn').hidden = !(state.auth && editableTeams().length);
    var list = all.filter(function (x) {
      if (state.decTeam && x.team !== state.decTeam) return false;
      if (!q) return true;
      return (x.title + ' ' + x.place + ' ' + x.related + ' ' + x.team).toLowerCase().indexOf(q) >= 0;
    });
    $('decCount').textContent = list.length;
    var box = $('decList'); clear(box);
    if (!list.length) { box.appendChild(el('p', { cls: 'empty', text: all.length ? '条件に合う決定事項はありません。' : 'まだ決定事項はありません。' })); return; }
    var month = null, ul = null;
    list.forEach(function (x) {
      var m = fmtMonth(x.date);
      if (m !== month) { month = m; box.appendChild(el('div', { cls: 'month', text: m })); ul = el('ul', { cls: 'items' }); box.appendChild(ul); }
      ul.appendChild(decisionItem(x));
    });
  }

  function openTeamInfoForm(t) {
    if (!canEdit(t.name)) return openLogin(t.name);
    openModal('「' + t.name + '」のチーム情報');
    var form = $('modalForm'), inputs = {};
    [['leader', 'リーダー', 40], ['treasurer', '会計', 40], ['scheduler', 'スケジュール管理者', 40], ['members', 'メンバー（「、」で区切る）', 300]].forEach(function (f) {
      var inp = el(f[0] === 'members' ? 'textarea' : 'input', { attrs: { type: f[0] === 'members' ? null : 'text', maxlength: String(f[2]) } });
      inp.value = t[f[0]] || '';
      if (f[0] === 'members') inp.style.minHeight = '90px';
      inputs[f[0]] = inp;
      form.appendChild(el('label', { cls: 'field' }, [el('span', { text: f[1] }), inp]));
    });
    form.appendChild(el('p', { cls: 'muted', text: 'スケジュール管理者は、予定や期限について他のチームが連絡する窓口になります。' }));
    var err = el('p', { cls: 'form-error', attrs: { role: 'alert' } }); err.hidden = true;
    var submit = el('button', { cls: 'btn btn-accent', text: '保存する', attrs: { type: 'submit' } });
    form.appendChild(err);
    form.appendChild(el('div', { cls: 'actions' }, [submit, el('button', { cls: 'btn', text: 'キャンセル', attrs: { type: 'button' }, on: { click: closeModal } })]));
    form.onsubmit = function (e) {
      e.preventDefault();
      submit.disabled = true; submit.textContent = '保存中…';
      call('saveTeamInfo', [state.auth.token, { team: t.name, leader: inputs.leader.value, treasurer: inputs.treasurer.value, scheduler: inputs.scheduler.value, members: inputs.members.value }], function (r) {
        closeModal();
        if (r.data) applyData(r.data);
        toast(r.message || '保存しました');
      }, function (msg) { submit.disabled = false; submit.textContent = '保存する'; err.textContent = msg; err.hidden = false; });
    };
    inputs.leader.focus();
  }

  function openLogin(team) {
    if (!state.data) return toast('読み込みが終わってから操作してください', true);
    if (state.auth) {
      if (confirm('ログアウトしますか？')) doLogout();
      return;
    }
    openModal('リーダーとしてログイン');
    var form = $('modalForm');
    var names = state.data.teams.map(function (t) { return t.name; }).concat([state.data.adminLabel]);
    var sel = el('select', {}, names.map(function (n) { return el('option', { text: n, attrs: { value: n } }); }));
    if (team && names.indexOf(team) >= 0) sel.value = team;
    var pass = el('input', { attrs: { type: 'password', autocomplete: 'off', maxlength: '100' } });
    var err = el('p', { cls: 'form-error', attrs: { role: 'alert' } }); err.hidden = true;
    var submit = el('button', { cls: 'btn btn-accent', text: 'ログイン', attrs: { type: 'submit' } });
    form.appendChild(el('label', { cls: 'field' }, [el('span', { text: 'チーム' }), sel]));
    form.appendChild(el('label', { cls: 'field' }, [el('span', { text: '合言葉' }), pass]));
    form.appendChild(el('p', { cls: 'muted', text: '合言葉はチームリーダーに伝えられているものです。ログインはこの画面を閉じるか6時間たつと切れます。' }));
    form.appendChild(err);
    form.appendChild(el('div', { cls: 'actions' }, [submit]));
    form.onsubmit = function (e) {
      e.preventDefault();
      if (!pass.value.trim()) { err.textContent = '合言葉を入力してください。'; err.hidden = false; return; }
      submit.disabled = true; submit.textContent = '確認中…';
      call('login', [sel.value, pass.value], function (r) {
        pass.value = '';
        closeModal();
        setAuth({ token: r.token, role: r.role, team: r.team });
        if (r.role === 'team') state.teamSel = r.team;
        renderAll();
        toast(r.role === 'admin' ? '事務局としてログインしました' : '「' + r.team + '」のリーダーとしてログインしました');
      }, function (msg) { submit.disabled = false; submit.textContent = 'ログイン'; err.textContent = msg; err.hidden = false; });
    };
    pass.focus();
  }

  function doLogout() {
    var a = state.auth;
    setAuth(null);
    if (a) call('logout', [a.token], function () {}, function () {});
    toast('ログアウトしました');
  }

  /* ===== 印刷（未完了一覧） ===== */
  function renderPrint() {
    var d = state.data, p = $('printSheet'); clear(p);
    if (!d) return;
    var s = d.settings, diff = dayDiff(s.eventDate);
    p.appendChild(el('h1', { cls: 'p-title', text: s.eventName + '　未完了一覧' }));
    p.appendChild(el('p', { cls: 'p-sub', text: [s.eventDate ? '開催日 ' + s.eventDate.replace(/-/g, '/') : '', diff > 0 ? '本番まであと' + diff + '日' : '', '全体ステータス：' + (s.status || '—'), s.emergency ? '運営から：' + s.emergency : ''].filter(Boolean).join('　') }));

    var tasks = d.tasks.filter(function (t) { return TASK_OPEN[t.status]; });
    var tbody = el('tbody');
    d.teams.map(function (t) { return t.name; }).concat([d.allTeam]).forEach(function (team) {
      tasks.filter(function (t) { return t.team === team; }).forEach(function (t) {
        tbody.appendChild(el('tr', { cls: isTaskLate(t) ? 'p-late' : '' }, [team, (isTaskLate(t) ? '⚠ ' : '') + (t.due ? fmtDay(t.due) : '—'), t.title, t.owner || '', t.status].map(function (c) { return el('td', { text: c }); })));
      });
    });
    p.appendChild(el('section', { cls: 'p-section' }, [
      el('h2', { text: '未完了のタスク（' + tasks.length + '件）' }),
      el('table', { cls: 'p-table' }, [el('thead', {}, [el('tr', {}, ['チーム', '締め切り', 'タスク', '担当', '状態'].map(function (h) { return el('th', { text: h }); }))]), tbody])
    ]));

    var sch = d.schedule.filter(function (x) { return !SCH_DONE[x.status]; });
    var sb = el('tbody');
    sch.forEach(function (x) {
      sb.appendChild(el('tr', { cls: isSchLate(x) ? 'p-late' : '' }, [(isSchLate(x) ? '⚠ ' : '') + fmtDay(x.date), x.start ? x.start + (x.end ? '〜' + x.end : '') : '', x.title, x.team, x.place || '', x.status].map(function (c) { return el('td', { text: c }); })));
    });
    p.appendChild(el('section', { cls: 'p-section' }, [
      el('h2', { text: '未完了の予定（' + sch.length + '件）' }),
      el('table', { cls: 'p-table' }, [el('thead', {}, [el('tr', {}, ['日付', '時間', '内容', 'チーム', '場所', '状態'].map(function (h) { return el('th', { text: h }); }))]), sb])
    ]));
    var now = new Date();
    p.appendChild(el('p', { cls: 'p-foot', text: '印刷 ' + (now.getMonth() + 1) + '/' + now.getDate() + ' ' + clock(now) + '　⚠＝期限・日付を過ぎて未完了' }));
  }

  /* ===== 配布用シート（QRコード付き） ===== */
  function boardBaseUrl() { return location.origin + location.pathname; }
  function teamUrl(name) { return boardBaseUrl() + '#team=' + encodeURIComponent(name); }

  /** QRコードをSVG要素として作る（外部サービス不使用） */
  function qrSvg(text) {
    var q = qrcode(0, 'M'); q.addData(text); q.make();
    var n = q.getModuleCount(), m = 4, size = n + m * 2, NS = 'http://www.w3.org/2000/svg', d = '';
    for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) if (q.isDark(r, c)) d += 'M' + (c + m) + ' ' + (r + m) + 'h1v1h-1z';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + size + ' ' + size);
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'QRコード');
    var bg = document.createElementNS(NS, 'rect');
    bg.setAttribute('width', size); bg.setAttribute('height', size); bg.setAttribute('fill', '#fff');
    var path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d); path.setAttribute('fill', '#000');
    svg.appendChild(bg); svg.appendChild(path);
    return svg;
  }

  function renderHandoutOpts(d) {
    var box = $('handoutOpts'); clear(box);
    var ho = state.handout;
    function check(label, checked, onChange) {
      var cb = el('input', { attrs: { type: 'checkbox' } }); cb.checked = checked;
      cb.addEventListener('change', function () { onChange(cb.checked); });
      return el('label', { cls: 'field-check' }, [cb, document.createTextNode(label)]);
    }
    function count(label, value, max, onChange) {
      var sel = el('select', {});
      for (var i = 0; i <= max; i++) sel.appendChild(el('option', { text: i + '枚', attrs: { value: String(i) } }));
      sel.value = String(value);
      sel.addEventListener('change', function () { onChange(Number(sel.value)); });
      return el('label', { cls: 'field ho-count' }, [el('span', { text: label }), sel]);
    }
    box.appendChild(count('メンバー用カード（見るだけ）', ho.members, 50, function (v) { ho.members = v; }));
    box.appendChild(count('リーダー用カード（1チームあたり）', ho.perLeader, 10, function (v) { ho.perLeader = v; }));
    var group = el('div', { cls: 'ho-group' });
    d.teams.forEach(function (t) {
      if (ho.teams[t.name] === undefined) ho.teams[t.name] = true;
      group.appendChild(check(t.name, ho.teams[t.name], function (v) { ho.teams[t.name] = v; }));
    });
    box.appendChild(el('p', { cls: 'muted', text: 'リーダー用カードを作るチーム：' }));
    box.appendChild(group);
    box.appendChild(check('切り取り線を付ける（普通紙に印刷するとき）', ho.cutLines, function (v) { ho.cutLines = v; }));
    if (isAdmin()) {
      box.appendChild(check('合言葉を印刷する（事務局のみ。カードの扱いに注意）', ho.withPass, function (v) { ho.withPass = v; }));
    } else {
      box.appendChild(el('p', { cls: 'muted', text: '合言葉の欄は空欄（手書き用）になります。事務局としてログインすると、合言葉も印刷できます。' }));
    }
  }

  function makeHandouts() {
    if (!state.data) return;
    var ho = state.handout;
    var teams = state.data.teams.filter(function (t) { return ho.teams[t.name]; });
    if (!ho.members && !(ho.perLeader && teams.length)) return toast('作るカードの枚数を選んでください', true);
    if (isAdmin() && ho.withPass) {
      var b = $('handoutBtn'); b.disabled = true;
      call('getLeaderSecrets', [state.auth.token], function (r) {
        b.disabled = false; buildHandouts(teams, r);
      }, function (msg) {
        b.disabled = false;
        toast((msg || '合言葉を取得できませんでした') + '（合言葉は空欄で作ります）', true);
        buildHandouts(teams, null);
      });
    } else buildHandouts(teams, null);
  }

  /** 名刺サイズ（91×55mm）のカード1枚 */
  function nameCard(opts) {
    var d = state.data, s = d.settings;
    var band = el('div', { cls: 'nc-band', color: opts.color || null }, [
      el('span', { cls: 'nc-event', text: s.eventName }),
      el('span', { cls: 'nc-kind', text: opts.kind })
    ]);
    function passRow(label, value) {
      return el('div', { cls: 'nc-pass' }, [el('b', { text: label }), value ? el('span', { cls: 'nc-code', text: value }) : el('span', { cls: 'nc-blank' })]);
    }
    var info = [el('p', { cls: 'nc-lead', text: opts.lead }), passRow('閲覧合言葉', opts.view)];
    if (opts.leader) info.push(passRow('チームの合言葉（編集用）', opts.pass));
    var foot = [s.eventDate ? s.eventDate.replace(/-/g, '.') + fmtDay(s.eventDate).replace(/^.*(\(.\))$/, '$1') : '', s.venue || ''].filter(Boolean).join('　');
    return el('div', { cls: 'ncard' + (opts.leader ? ' is-leader' : '') }, [
      band,
      el('div', { cls: 'nc-body' }, [el('div', { cls: 'nc-qr' }, [qrSvg(opts.url)]), el('div', { cls: 'nc-info' }, info)]),
      el('p', { cls: 'nc-foot', text: (foot ? foot + '　' : '') + opts.note })
    ]);
  }

  /** 名刺用紙（A4・10面）に合わせ、プレビュー中だけ印刷の余白を0にする（CSSOMで追加・削除） */
  var cardRule = { sheet: null, idx: -1 };
  function setCardPageRule(on) {
    try {
      if (cardRule.sheet && cardRule.idx >= 0) { cardRule.sheet.deleteRule(cardRule.idx); cardRule.idx = -1; }
      if (!on) return;
      for (var i = 0; i < document.styleSheets.length; i++) {
        var sh = document.styleSheets[i];
        if (/style\.css/.test(sh.href || '')) {
          cardRule.sheet = sh;
          cardRule.idx = sh.insertRule('@page{size:A4 portrait;margin:0}', sh.cssRules.length);
        }
      }
    } catch (e) { /* 余白は印刷画面で「なし」を選んでもらう */ }
  }

  function buildHandouts(teams, secrets) {
    var d = state.data, ho = state.handout, box = $('printSheet');
    clear(box);
    var view = secrets ? secrets.view : '';
    var passOf = function (name) {
      if (!secrets) return '';
      var t = secrets.teams.filter(function (x) { return x.name === name; })[0];
      return t ? t.pass : '';
    };
    var cards = [];
    for (var i = 0; i < ho.members; i++) {
      cards.push(nameCard({ kind: 'メンバー用', url: boardBaseUrl(), view: view,
        lead: 'スマホで読み取ると運営ボードが開きます。閲覧合言葉を入れて見てください。', note: '見るだけ用' }));
    }
    teams.forEach(function (t) {
      for (var n = 0; n < ho.perLeader; n++) {
        cards.push(nameCard({ kind: t.name + '　リーダー用', color: t.color, leader: true, url: teamUrl(t.name), view: view, pass: passOf(t.name),
          lead: '読み取ると「' + t.name + '」のページが開きます。右上「リーダー」から編集できます。', note: '他の人に渡さないでください' }));
      }
    });
    for (var p = 0; p < cards.length; p += 10) {
      box.appendChild(el('article', { cls: 'card-page' + (ho.cutLines ? ' cut' : '') }, cards.slice(p, p + 10)));
    }

    setCardPageRule(true);
    box.classList.add('is-preview');
    box.setAttribute('aria-hidden', 'false');
    $('previewBar').hidden = false;
    $('previewInfo').textContent = 'カード ' + cards.length + ' 枚（A4 ' + Math.ceil(cards.length / 10) + ' ページ）';
    state.previewOpen = true;
    document.body.style.overflow = 'hidden';
    box.scrollTop = 0;
  }

  function closePreview() {
    var box = $('printSheet');
    box.classList.remove('is-preview');
    box.setAttribute('aria-hidden', 'true');
    clear(box);                       // 合言葉を画面に残さない
    $('previewBar').hidden = true;
    setCardPageRule(false);
    state.previewOpen = false;
    document.body.style.overflow = '';
  }

  /* ===== タブ ===== */
  function switchTab(name) {
    state.tab = name;
    Array.prototype.forEach.call(document.querySelectorAll('[role="tab"]'), function (b) {
      var on = b.getAttribute('data-tab') === name;
      b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1;
    });
    ['home', 'schedule', 'team', 'dist', 'budget', 'materials'].forEach(function (t) { $('panel-' + t).hidden = t !== name; });
    if (name === 'team' && state.data) renderTeam(state.data);
    var nav = document.querySelector('.tabs');
    if (window.scrollY > nav.offsetTop) window.scrollTo(0, nav.offsetTop);
  }

  /* ===== イベント登録 ===== */
  var tabs = document.querySelectorAll('[role="tab"]');
  Array.prototype.forEach.call(tabs, function (b, i) {
    b.addEventListener('click', function () { switchTab(b.getAttribute('data-tab')); });
    b.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      var next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      next.focus(); switchTab(next.getAttribute('data-tab'));
    });
  });
  $('refreshBtn').addEventListener('click', function () { load(true); });
  $('loginBtn').addEventListener('click', function () { openLogin(); });
  $('logoutBtn').addEventListener('click', doLogout);
  $('distLoginBtn').addEventListener('click', function () { openLogin(); });
  $('modalClose').addEventListener('click', closeModal);
  $('modal').addEventListener('click', function (e) { if (e.target === $('modal')) closeModal(); });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (!$('modal').hidden) closeModal(); else if (state.previewOpen) closePreview();
  });
  $('tglOpen').addEventListener('click', function () { state.schOpenOnly = !state.schOpenOnly; renderSchedule(state.data); });
  $('tglTasks').addEventListener('click', function () { state.schWithTasks = !state.schWithTasks; renderSchedule(state.data); });
  $('addSchBtn').addEventListener('click', function () {
    openForm('schedule', { team: state.schTeam, date: state.schView === 'cal' ? state.calDay : '' });
  });
  Array.prototype.forEach.call(document.querySelectorAll('#panel-dist .seg button'), function (b) {
    b.addEventListener('click', function () { setDistMode(b.getAttribute('data-mode')); });
  });
  Array.prototype.forEach.call(document.querySelectorAll('.view-seg button'), function (b) {
    b.addEventListener('click', function () { state.schView = b.getAttribute('data-view'); renderSchedule(state.data); });
  });
  $('analyzeBtn').addEventListener('click', analyze);
  $('decSearch').addEventListener('input', function () { state.decQuery = $('decSearch').value; if (state.data) renderDecisions(state.data); });
  $('addDecBtn').addEventListener('click', function () { openForm('decision', { team: state.decTeam, date: todayIso() }); });
  $('addBudgetBtn').addEventListener('click', function () { openForm('budget', { team: state.budgetTeam }); });
  $('forgetViewBtn').addEventListener('click', function () {
    if (!confirm('この端末に記憶した閲覧用の合言葉を消しますか？')) return;
    doLogout(); setView('', false); state.data = null;
    location.reload();
  });
  $('printBtn').addEventListener('click', function () { renderPrint(); window.print(); });
  window.addEventListener('beforeprint', function () { if (!state.previewOpen) renderPrint(); });
  $('handoutBtn').addEventListener('click', makeHandouts);
  $('previewPrint').addEventListener('click', function () { window.print(); });
  $('previewClose').addEventListener('click', closePreview);

  // 画面を開いている間だけ自動更新（入力中のフォーム・振り分け候補は消えない）
  setInterval(function () {
    if (document.visibilityState === 'visible' && $('modal').hidden) load(false);
  }, AUTO_REFRESH_MS);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && Date.now() - state.fetchedAt > AUTO_REFRESH_MS) load(false);
  });

  renderAuth();
  load(false);
})();
