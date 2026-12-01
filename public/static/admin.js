/* Страница автора: вход, редактор вопросов (сохраняется сам), результаты. */
(function () {
  'use strict';
  var Q = window.Q, h = Q.h, $id = Q.$id, LETTERS = Q.LETTERS;
  var MAX_OPTS = 10;
  var TYPES = [['single', 'Один верный вариант'], ['multi', 'Несколько вариантов'], ['text', 'Ответ текстом']];

  var S = {
    auth: null, fatal: '', storage: '', cfg: null, draft: null,
    dirty: false, saving: false, again: false, saveFailed: false, saveError: '',
    responses: [], respLoaded: false, respJson: '', openResp: new Set(),
    view: 'edit', loginError: '', loggingIn: false
  };

  function defaultConfig() { return { title: 'Новый тест', description: '', open: true, showResult: true, questions: [] }; }
  function normResp(d) {
    d = d && typeof d === 'object' ? d : {};
    return {
      id: String(d.id || ''),
      name: typeof d.name === 'string' ? d.name.slice(0, 80) : '',
      submittedAt: typeof d.submittedAt === 'string' ? d.submittedAt : '',
      answers: d.answers && typeof d.answers === 'object' ? d.answers : {}
    };
  }

  /* ---------- оболочка ---------- */
  function append(parent, kids) { kids.forEach(function (k) { if (k) parent.append(k); }); return parent; }

  function topBar(authed) {
    var right = null;
    if (authed) {
      right = h('div', { class: 'top-right' },
        h('nav', { class: 'tabs', 'aria-label': 'Разделы' }, tab('edit', 'Редактор', 'tab-edit'), tab('results', resultsLabel(), 'tab-results')),
        h('a', { class: 'link', href: '/', target: '_blank', rel: 'noopener' }, 'Открыть тест'),
        h('button', { class: 'link', type: 'button', onclick: logout }, 'Выйти')
      );
    }
    return h('header', { class: 'top' }, h('span', { class: 'brand' }, 'Akylbekov1ch · панель автора'), right);
  }
  function tab(id, label, elId) {
    return h('a', { href: '#' + id, id: elId, class: 'tab' + (S.view === id ? ' on' : ''), 'aria-current': S.view === id ? 'page' : null }, label);
  }
  function resultsLabel() { return 'Результаты' + (S.respLoaded && S.responses.length ? ' · ' + S.responses.length : ''); }
  function updateTabLabel() { var t = $id('tab-results'); if (t) t.textContent = resultsLabel(); }

  function render() {
    var app = $id('app');
    app.replaceChildren();
    if (S.fatal) { append(app, [topBar(false), h('div', { class: 'sheet' }, Q.note('err', S.fatal))]); return; }
    if (S.auth === null) { append(app, [topBar(false), h('div', { class: 'sheet' }, h('p', { class: 'muted', style: 'margin:0' }, 'Загружаем…'))]); return; }
    if (S.auth === false) {
      append(app, [topBar(false), loginView()]);
      var pw = $id('pw'); if (pw) pw.focus();
      return;
    }
    append(app, [
      topBar(true),
      S.storage === 'file' ? Q.note('warn', 'Внимание: база данных не подключена. Ответы лежат во временном файле и пропадут при перезапуске сервера. Укажите DATABASE_URL в настройках Render.') : null,
      S.view === 'results' ? renderResults() : renderEdit()
    ]);
    if (S.view === 'edit') updateStatus();
  }

  function route(fromHash) {
    S.view = location.hash === '#results' ? 'results' : 'edit';
    render();
    if (fromHash) window.scrollTo(0, 0);
  }

  function flash(msg) {
    var app = $id('app');
    var old = app.querySelector('.note.flash'); if (old) old.remove();
    var n = Q.note('err', msg); n.classList.add('flash');
    app.prepend(n);
  }

  /* ---------- вход ---------- */
  function loginView() {
    return h('div', { class: 'sheet login' },
      h('h1', { class: 'title' }, 'Вход для автора'),
      h('p', { class: 'lead' }, 'Введите пароль, который вы задали при запуске сайта (переменная ADMIN_PASSWORD).'),
      h('form', { onsubmit: doLogin },
        h('div', { class: 'row' }, h('label', { class: 'lbl', for: 'pw' }, 'Пароль'), h('input', { class: 'field', id: 'pw', type: 'password', autocomplete: 'current-password' })),
        S.loginError ? Q.note('err', S.loginError) : null,
        h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'submit', disabled: S.loggingIn }, S.loggingIn ? 'Входим…' : 'Войти'))
      )
    );
  }
  async function doLogin(e) {
    e.preventDefault();
    if (S.loggingIn) return;
    var pw = $id('pw').value;
    if (!pw) { S.loginError = 'Введите пароль.'; render(); return; }
    S.loggingIn = true; S.loginError = ''; render();
    try {
      await Q.api('POST', '/api/admin/login', { password: pw });
      S.loggingIn = false;
      await boot();
    } catch (err) {
      S.loggingIn = false; S.loginError = err.message; render();
    }
  }
  async function logout() {
    try { await Q.api('POST', '/api/admin/logout', {}); } catch (e) { /* всё равно выходим */ }
    S.auth = false; S.draft = null; S.cfg = null; S.responses = []; S.respLoaded = false;
    render();
  }

  /* ---------- автосохранение ---------- */
  var saveTimer = null;
  function markDirty() {
    S.dirty = true; S.saveFailed = false; updateStatus();
    clearTimeout(saveTimer); saveTimer = setTimeout(flush, 700);
  }
  async function flush() {
    if (!S.draft) return;
    if (S.saving) { S.again = true; return; }
    S.saving = true; S.again = false; S.dirty = false; S.saveFailed = false;
    try {
      var res = await Q.api('PUT', '/api/admin/quiz', S.draft);
      S.cfg = res.config;
    } catch (e) {
      S.saveFailed = true; S.dirty = true;
      S.saveError = e.status === 401 ? 'Сессия истекла. Обновите страницу и войдите снова.' : (e.message || 'Не удалось сохранить.');
    }
    S.saving = false;
    if (S.again && !S.saveFailed) { flush(); return; }
    updateStatus();
  }
  function updateStatus() {
    var t = $id('st-text'), r = $id('st-retry');
    if (!t || !r) return;
    if (S.saveFailed) { t.textContent = S.saveError; t.className = 'bad-t'; r.hidden = false; return; }
    r.hidden = true; t.className = '';
    t.textContent = (S.dirty || S.saving) ? 'Сохраняется…' : (S.cfg ? 'Все изменения сохранены' : 'Добавьте вопрос, и тест сохранится сам');
  }

  /* ---------- редактор ---------- */
  function field(label, id, control) { return h('div', { class: 'row' }, h('label', { class: 'lbl', for: id }, label), control); }
  function switchEl(id, label, on, fn) {
    return h('label', { class: 'switch', for: id }, h('input', { type: 'checkbox', id: id, checked: on, onchange: function (e) { fn(e.target.checked); } }), h('span', {}, label));
  }
  function iconBtn(glyph, label, fn, disabled) { return h('button', { type: 'button', class: 'icon', 'aria-label': label, title: label, disabled: disabled, onclick: fn }, glyph); }
  function armBtn(label, armed, action, cls) {
    var b = h('button', { type: 'button', class: cls }, label), t = null;
    b.addEventListener('click', function () {
      if (b.dataset.armed) { clearTimeout(t); action(); return; }
      b.dataset.armed = '1'; b.textContent = armed; b.classList.add('armed');
      t = setTimeout(function () { delete b.dataset.armed; b.textContent = label; b.classList.remove('armed'); }, 4000);
    });
    return b;
  }

  function renderEdit() {
    if (!S.draft) S.draft = S.cfg ? Q.clone(S.cfg) : defaultConfig();
    var d = S.draft;
    var link = location.origin + '/';
    var copyMsg = h('span', { class: 'hint', id: 'copy-msg', role: 'status' });
    var sheet = h('div', { class: 'sheet' });
    sheet.append(
      h('div', { class: 'edit-top' },
        h('p', { class: 'q-meta' }, 'Редактор'),
        h('div', { class: 'status', role: 'status' }, h('span', { id: 'st-text' }),
          h('button', { class: 'link', id: 'st-retry', type: 'button', hidden: true, onclick: function () { S.saveFailed = false; flush(); } }, 'Повторить'))
      ),
      h('div', { class: 'row' },
        h('label', { class: 'lbl', for: 'share-link' }, 'Ссылка для участников'),
        h('div', { class: 'share' },
          h('input', { class: 'field', id: 'share-link', type: 'text', readonly: true, value: link, onfocus: function (e) { e.target.select(); } }),
          h('button', { class: 'btn small', type: 'button', onclick: function () { copyLink(link, copyMsg); } }, 'Копировать'),
          copyMsg
        ),
        h('p', { class: 'hint', style: 'margin-top:6px' }, 'Эту ссылку можно отправлять кому угодно: участникам не нужны ни аккаунт, ни пароль.')
      ),
      field('Название теста', 'cfg-title', h('input', { class: 'field', id: 'cfg-title', type: 'text', maxlength: '120', placeholder: 'Например, Проверка знаний по теме', value: d.title, oninput: function (e) { d.title = e.target.value; markDirty(); } })),
      field('Описание (необязательно)', 'cfg-desc', h('textarea', { class: 'field', id: 'cfg-desc', rows: '2', maxlength: '600', placeholder: 'Что это за тест и сколько времени он займёт', value: d.description, oninput: function (e) { d.description = e.target.value; markDirty(); } })),
      h('div', { class: 'switches' },
        switchEl('cfg-open', 'Принимать ответы', d.open, function (v) { d.open = v; markDirty(); }),
        switchEl('cfg-show', 'После отправки показывать участнику его результат и верные ответы', d.showResult, function (v) { d.showResult = v; markDirty(); })
      )
    );
    if (S.respLoaded && S.responses.length) {
      var k = S.responses.length;
      sheet.append(Q.note('warn', 'Уже есть ' + k + ' ' + Q.plural(k, 'ответ', 'ответа', 'ответов') + '. Если менять варианты или порядок вопросов, старые ответы могут отображаться неверно.'));
    }
    var list = h('div', { style: 'margin-top:22px' });
    d.questions.forEach(function (q, qi) { list.append(editQuestion(q, qi)); });
    sheet.append(list, h('button', { class: 'btn add', type: 'button', onclick: addQuestion }, '+ Добавить вопрос'));
    return sheet;
  }

  function copyLink(link, msgEl) {
    function fallback() {
      var f = $id('share-link'); if (f) { f.focus(); f.select(); }
      msgEl.textContent = 'Выделено. Нажмите Ctrl+C.';
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).then(function () { msgEl.textContent = 'Скопировано'; }, fallback);
    } else fallback();
  }

  function editQuestion(q, qi) {
    var d = S.draft;
    var box = h('section', { class: 'q', id: 'eq-' + q.id });
    var sel = h('select', { class: 'field select', id: 'qsel-' + q.id, 'aria-label': 'Тип вопроса ' + (qi + 1), onchange: function (e) { setType(q, e.target.value); } });
    TYPES.forEach(function (t) { sel.append(h('option', { value: t[0] }, t[1])); });
    sel.value = q.type;
    box.append(
      h('div', { class: 'eq-head' },
        h('span', { class: 'q-meta' }, 'Вопрос ' + (qi + 1)),
        h('div', { class: 'eq-tools' },
          sel,
          iconBtn('↑', 'Поднять вопрос выше', function () { moveQ(qi, -1); }, qi === 0),
          iconBtn('↓', 'Опустить вопрос ниже', function () { moveQ(qi, 1); }, qi === d.questions.length - 1),
          armBtn('Удалить', 'Точно удалить?', function () { d.questions.splice(qi, 1); markDirty(); render(); }, 'btn small danger')
        )
      ),
      h('textarea', { class: 'field', id: 'qtext-' + q.id, rows: '2', maxlength: '500', placeholder: 'Текст вопроса', 'aria-label': 'Текст вопроса ' + (qi + 1), value: q.text, oninput: function (e) { q.text = e.target.value; markDirty(); } })
    );
    if (q.type === 'text') {
      box.append(h('p', { class: 'hint', style: 'margin-top:10px' }, 'Участник напишет ответ своими словами. Такие ответы не оцениваются, вы увидите их в результатах.'));
      return box;
    }
    var multi = q.type === 'multi';
    var opts = h('div', { class: 'eopts' });
    q.options.forEach(function (t, i) {
      var on = q.correct.indexOf(i) >= 0;
      opts.append(h('div', { class: 'eopt' },
        h('button', { type: 'button', id: 'mark-' + q.id + '-' + i, class: 'mark' + (on ? ' on' : '') + (multi ? ' sq' : ''), 'aria-pressed': on ? 'true' : 'false',
          'aria-label': 'Вариант ' + LETTERS[i] + (on ? ': верный' : ': отметить как верный'), title: 'Отметить как верный', onclick: function () { toggleCorrect(q, i); } }, on ? '✓' : LETTERS[i]),
        h('input', { class: 'field', id: 'opt-' + q.id + '-' + i, type: 'text', maxlength: '200', placeholder: 'Вариант ' + LETTERS[i], 'aria-label': 'Текст варианта ' + LETTERS[i], value: t,
          oninput: function (e) { q.options[i] = e.target.value; markDirty(); } }),
        iconBtn('×', 'Удалить вариант ' + LETTERS[i], function () { removeOpt(q, i); }, q.options.length <= 2)
      ));
    });
    box.append(opts, h('div', { class: 'eq-foot' },
      q.options.length < MAX_OPTS ? h('button', { class: 'btn small', type: 'button', onclick: function () { addOpt(q); } }, '+ Вариант') : null,
      h('p', { class: 'hint' }, q.correct.length
        ? 'Тест сам проверит этот вопрос и посчитает баллы.'
        : (multi ? 'Отметьте верные варианты слева, чтобы вопрос оценивался. Без отметок он просто собирает ответы.' : 'Отметьте верный вариант слева, чтобы вопрос оценивался. Без отметки он просто собирает ответы.'))
    ));
    return box;
  }

  function refreshQ(q, focusId) {
    var idx = S.draft.questions.indexOf(q), old = $id('eq-' + q.id);
    if (old && idx >= 0) old.replaceWith(editQuestion(q, idx));
    if (focusId) { var f = $id(focusId); if (f) f.focus(); }
  }
  function addQuestion() {
    var q = { id: Q.newId(), type: 'single', text: '', options: ['', ''], correct: [] };
    S.draft.questions.push(q); markDirty(); render();
    var t = $id('qtext-' + q.id); if (t) { t.scrollIntoView({ block: 'center' }); t.focus(); }
  }
  function moveQ(i, dir) {
    var qs = S.draft.questions, j = i + dir;
    if (j < 0 || j >= qs.length) return;
    var t = qs[i]; qs[i] = qs[j]; qs[j] = t; markDirty(); render();
  }
  function setType(q, v) {
    q.type = v;
    if (v === 'text') q.correct = [];
    else {
      while (q.options.length < 2) q.options.push('');
      if (v === 'single') q.correct = q.correct.slice(0, 1);
    }
    markDirty(); refreshQ(q, 'qsel-' + q.id);
  }
  function toggleCorrect(q, i) {
    var has = q.correct.indexOf(i) >= 0;
    if (q.type === 'single') q.correct = has ? [] : [i];
    else q.correct = (has ? q.correct.filter(function (c) { return c !== i; }) : q.correct.concat(i)).sort(function (x, y) { return x - y; });
    markDirty(); refreshQ(q, 'mark-' + q.id + '-' + i);
  }
  function addOpt(q) {
    if (q.options.length >= MAX_OPTS) return;
    q.options.push(''); markDirty(); refreshQ(q, 'opt-' + q.id + '-' + (q.options.length - 1));
  }
  function removeOpt(q, i) {
    if (q.options.length <= 2) return;
    q.options.splice(i, 1);
    q.correct = q.correct.filter(function (c) { return c !== i; }).map(function (c) { return c > i ? c - 1 : c; });
    markDirty(); refreshQ(q);
  }

  /* ---------- результаты ---------- */
  function renderResults() {
    var cfg = S.cfg || defaultConfig();
    var rs = S.responses;
    var sheet = h('div', { class: 'sheet' });
    sheet.append(h('p', { class: 'q-meta' }, 'Результаты'), h('h1', { class: 'title' }, cfg.title || 'Тест'));
    sheet.append(h('div', { class: 'actions' },
      h('button', { class: 'btn small', type: 'button', onclick: function () { refreshResponses(true); } }, 'Обновить'),
      rs.length ? h('a', { class: 'btn small', href: '/api/admin/export.csv', download: 'otvety-testa.csv' }, 'Скачать таблицу (CSV)') : null,
      h('span', { class: 'hint' }, 'Список обновляется сам раз в полминуты.')
    ));
    if (!rs.length) { sheet.append(Q.note('', 'Пока никто не ответил. Когда участники отправят ответы, они появятся здесь.')); return sheet; }

    var maxScore = Q.scoreOf(cfg, {}).max;
    sheet.append(h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('b', {}, String(rs.length)), h('span', {}, Q.plural(rs.length, 'участник ответил', 'участника ответили', 'участников ответили'))),
      maxScore > 0 ? (function () {
        var avg = rs.reduce(function (s, r) { return s + Q.scoreOf(cfg, r.answers).got; }, 0) / rs.length;
        return h('div', { class: 'stat' }, h('b', {}, avg.toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' из ' + maxScore), h('span', {}, 'средний результат'));
      })() : null,
      h('div', { class: 'stat' }, h('b', {}, Q.fmtDate(rs[0].submittedAt) || '—'), h('span', {}, 'последний ответ'))
    ));

    sheet.append(h('h2', { class: 'h2' }, 'По вопросам'));
    cfg.questions.forEach(function (q, qi) {
      var box = h('section', { class: 'q' });
      box.append(h('p', { class: 'q-meta' }, 'Вопрос ' + (qi + 1)), h('p', { class: 'q-text' }, q.text || 'Без текста'));
      if (q.type === 'text') {
        var items = [];
        rs.forEach(function (r) { var t = Q.cleanAnswer(q, r.answers[q.id]); if (t.trim()) items.push([r.name, t]); });
        if (!items.length) box.append(h('p', { class: 'muted', style: 'margin:0' }, 'Ответов пока нет.'));
        else box.append(h('ul', { class: 'texts' }, items.map(function (it) { return h('li', {}, h('span', { class: 'who' }, it[0] || 'Без имени'), it[1]); })));
        sheet.append(box); return;
      }
      var counts = q.options.map(function () { return 0; }), answered = 0;
      rs.forEach(function (r) {
        var a = Q.cleanAnswer(q, r.answers[q.id]);
        var arr = q.type === 'single' ? (a === null ? [] : [a]) : a;
        if (arr.length) answered++;
        arr.forEach(function (i) { counts[i]++; });
      });
      q.options.forEach(function (t, i) {
        if (!t.trim()) return;
        var cor = Q.gradable(q) && q.correct.indexOf(i) >= 0;
        var pct = answered ? Math.round(counts[i] * 100 / answered) : 0;
        var fill = h('div', { class: 'fill' + (cor ? ' good' : '') });
        fill.style.width = pct + '%';
        box.append(h('div', { class: 'bar' },
          h('span', { class: 'bubble sm' + (cor ? ' good' : ''), 'aria-hidden': 'true' }, LETTERS[i]),
          h('div', {}, h('div', { class: 'bar-label' }, t, cor ? h('span', { class: 'tag good' }, 'верный') : null), h('div', { class: 'track' }, fill)),
          h('span', { class: 'bar-n mono' }, counts[i] + ' · ' + pct + '%')
        ));
      });
      sheet.append(box);
    });

    sheet.append(h('h2', { class: 'h2' }, 'Участники'));
    rs.forEach(function (r) {
      var sc = Q.scoreOf(cfg, r.answers);
      var det = h('details', { class: 'resp', open: S.openResp.has(r.id) ? true : null, ontoggle: function (e) { if (e.target.open) S.openResp.add(r.id); else S.openResp.delete(r.id); } });
      det.append(h('summary', {},
        h('span', { class: 'resp-name' }, r.name || 'Без имени'),
        sc.max ? h('span', { class: 'resp-score mono' }, sc.got + '/' + sc.max) : null,
        h('span', { class: 'resp-date mono' }, Q.fmtDate(r.submittedAt))
      ));
      var body = h('div', { class: 'resp-body' });
      cfg.questions.forEach(function (q, qi) {
        var a = Q.cleanAnswer(q, r.answers[q.id]);
        var ok = Q.gradable(q) ? Q.isCorrect(q, a) : null;
        body.append(h('div', { class: 'ans' }, h('p', { class: 'q-meta' }, 'Вопрос ' + (qi + 1)),
          (Q.answerText(q, a) || '—') + ' ', ok === null ? null : h('span', { class: 'tag ' + (ok ? 'good' : 'bad') }, ok ? 'верно' : 'неверно')));
      });
      body.append(h('div', {}, armBtn('Удалить ответ', 'Точно удалить?', function () { delResp(r.id); }, 'btn small danger')));
      det.append(body);
      sheet.append(det);
    });
    return sheet;
  }

  async function refreshResponses(manual) {
    try {
      var r = await Q.api('GET', '/api/admin/responses');
      var list = r.responses.map(normResp), j = JSON.stringify(list);
      S.respLoaded = true;
      if (j !== S.respJson) {
        S.responses = list; S.respJson = j;
        if (S.view === 'results') render(); else updateTabLabel();
      } else if (manual) render();
    } catch (e) {
      if (e.status === 401) { S.auth = false; render(); }
      else if (manual) flash(e.message);
    }
  }
  async function delResp(id) {
    try {
      await Q.api('DELETE', '/api/admin/responses/' + encodeURIComponent(id));
      S.responses = S.responses.filter(function (r) { return r.id !== id; });
      S.respJson = JSON.stringify(S.responses);
      S.openResp.delete(id);
      render();
    } catch (e) { flash(e.message); }
  }

  /* ---------- запуск ---------- */
  async function loadAll() {
    var r = await Promise.all([Q.api('GET', '/api/admin/quiz'), Q.api('GET', '/api/admin/responses')]);
    S.cfg = r[0].config || null;
    S.draft = S.cfg ? Q.clone(S.cfg) : defaultConfig();
    S.responses = r[1].responses.map(normResp);
    S.respJson = JSON.stringify(S.responses);
    S.respLoaded = true;
  }
  async function boot() {
    try {
      var me = await Q.api('GET', '/api/admin/me');
      S.storage = me.storage; S.auth = true; S.fatal = '';
      await loadAll();
    } catch (e) {
      if (e.status === 401) S.auth = false;
      else S.fatal = e.message || 'Не удалось загрузить панель.';
    }
    route(false);
  }

  window.addEventListener('hashchange', function () { if (S.auth) route(true); });
  setInterval(function () { if (S.auth && S.view === 'results' && !document.hidden) refreshResponses(false); }, 30000);
  boot();
})();
