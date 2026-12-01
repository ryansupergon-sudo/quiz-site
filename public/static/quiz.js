/* Страница участника: загрузка теста, ответы, отправка, показ результата. */
(function () {
  'use strict';
  var Q = window.Q, h = Q.h, $id = Q.$id;
  var LS_KEY = 'quiz.done.v1';

  var S = { cfg: null, loading: true, slow: false, error: '', answers: {}, name: '', submitting: false, submitError: '', done: null };

  function loadDone() { try { var r = localStorage.getItem(LS_KEY); return r ? JSON.parse(r) : null; } catch (e) { return null; } }
  function saveDone(d) { try { localStorage.setItem(LS_KEY, JSON.stringify(d)); } catch (e) { /* хранилище браузера недоступно */ } }
  function clearDone() { try { localStorage.removeItem(LS_KEY); } catch (e) { /* ничего */ } }
  function signature(cfg) { return cfg.questions.map(function (q) { return q.id; }).join(','); }

  function render() {
    var app = $id('app');
    app.replaceChildren(h('header', { class: 'top' }, h('span', { class: 'brand' }, 'Akylbekov1ch')), main());
  }

  function main() {
    var cfg = S.cfg;
    var sheet = h('div', { class: 'sheet' });
    if (S.loading) {
      sheet.append(h('p', { class: 'muted', style: 'margin:0' }, S.slow
        ? 'Сервер просыпается, это может занять до минуты. Страница откроется сама.'
        : 'Загружаем тест…'));
      return sheet;
    }
    if (S.error) {
      sheet.append(Q.note('err', S.error), h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: load }, 'Повторить')));
      return sheet;
    }
    if (!cfg || !cfg.configured || !cfg.questions.length) {
      sheet.append(h('h1', { class: 'title' }, cfg && cfg.title ? cfg.title : 'Тест пока пуст'), h('p', { class: 'lead' }, 'Автор ещё не добавил вопросы. Загляните позже.'));
      return sheet;
    }
    var n = cfg.questions.length;
    sheet.append(
      h('p', { class: 'q-meta' }, n + ' ' + Q.plural(n, 'вопрос', 'вопроса', 'вопросов')),
      h('h1', { class: 'title' }, cfg.title || 'Тест')
    );
    if (cfg.description) sheet.append(h('p', { class: 'lead' }, cfg.description));
    if (S.done) return renderDone(sheet, cfg);
    if (!cfg.open) { sheet.append(Q.note('', 'Автор закрыл приём ответов.')); return sheet; }

    var form = h('form', { novalidate: '', onsubmit: onSubmit });
    form.append(h('div', { class: 'row' },
      h('label', { class: 'lbl', for: 'resp-name' }, 'Ваше имя'),
      h('input', { class: 'field', id: 'resp-name', type: 'text', autocomplete: 'name', maxlength: '80', placeholder: 'Как записать вас в результатах', value: S.name,
        oninput: function (e) { S.name = e.target.value; e.target.classList.remove('bad'); } })
    ));
    cfg.questions.forEach(function (q, qi) { form.append(takerQuestion(q, qi, n)); });
    form.append(h('div', { class: 'submit-row' },
      h('span', { class: 'progress mono', id: 'progress' }),
      h('button', { class: 'btn primary', type: 'submit', id: 'btn-submit', disabled: S.submitting }, S.submitting ? 'Отправляем…' : 'Отправить ответы')
    ));
    if (S.submitError) form.append(Q.note('err', S.submitError));
    form.append(h('div', { id: 'submit-err' }));
    sheet.append(form);
    setTimeout(updateProgress, 0);
    return sheet;
  }

  function takerQuestion(q, qi, n) {
    var box = h('section', { class: 'q', id: 'q-' + q.id });
    box.append(h('p', { class: 'q-meta' }, 'Вопрос ' + (qi + 1) + ' из ' + n), h('p', { class: 'q-text', id: 'qt-' + q.id }, q.text || 'Без текста'));
    if (q.type === 'text') {
      box.append(h('textarea', { class: 'field', id: 'a-' + q.id, rows: '3', maxlength: '2000', 'aria-labelledby': 'qt-' + q.id, placeholder: 'Ваш ответ',
        value: typeof S.answers[q.id] === 'string' ? S.answers[q.id] : '',
        oninput: function (e) { S.answers[q.id] = e.target.value; box.classList.remove('missing'); updateProgress(); } }));
      return box;
    }
    var multi = q.type === 'multi';
    var opts = h('div', { class: 'opts' + (multi ? ' multi' : ''), role: multi ? 'group' : 'radiogroup', 'aria-labelledby': 'qt-' + q.id });
    q.options.forEach(function (t, i) {
      if (!t.trim()) return;
      var a = S.answers[q.id];
      var checked = multi ? (Array.isArray(a) && a.indexOf(i) >= 0) : a === i;
      var input = h('input', { type: multi ? 'checkbox' : 'radio', name: 'a-' + q.id, value: String(i), checked: checked,
        onchange: function (e) { onPick(q, i, e.target); } });
      opts.append(h('label', { class: 'opt' + (checked ? ' on' : '') }, input,
        h('span', { class: 'bubble', 'aria-hidden': 'true' }, Q.LETTERS[i]), h('span', { class: 'opt-text' }, t)));
    });
    box.append(opts);
    return box;
  }

  function onPick(q, i, input) {
    if (q.type === 'single') S.answers[q.id] = i;
    else {
      var set = new Set(Array.isArray(S.answers[q.id]) ? S.answers[q.id] : []);
      if (input.checked) set.add(i); else set.delete(i);
      S.answers[q.id] = Array.from(set).sort(function (x, y) { return x - y; });
    }
    var box = $id('q-' + q.id);
    box.classList.remove('missing');
    box.querySelectorAll('.opt').forEach(function (r) { r.classList.toggle('on', r.querySelector('input').checked); });
    updateProgress();
  }

  function updateProgress() {
    var el = $id('progress');
    if (!el || !S.cfg) return;
    var k = S.cfg.questions.filter(function (q) { return Q.isAnswered(q, S.answers[q.id]); }).length;
    el.textContent = 'Отвечено ' + k + ' из ' + S.cfg.questions.length;
  }

  async function onSubmit(e) {
    e.preventDefault();
    if (S.submitting || !S.cfg) return;
    var cfg = S.cfg, nm = S.name.trim(), first = null, missing = {};
    if (!nm) first = 'resp-name';
    cfg.questions.forEach(function (q) {
      if (!Q.isAnswered(q, S.answers[q.id])) { missing[q.id] = true; if (!first) first = 'q-' + q.id; }
      var box = $id('q-' + q.id);
      if (box) box.classList.toggle('missing', !!missing[q.id]);
    });
    $id('resp-name').classList.toggle('bad', !nm);
    var errBox = $id('submit-err');
    if (first) {
      errBox.replaceChildren(Q.note('err', 'Укажите имя и ответьте на все вопросы. Пропущенные отмечены.'));
      $id(first).scrollIntoView({ block: 'center' });
      return;
    }
    errBox.replaceChildren();
    S.submitting = true; S.submitError = '';
    var btn = $id('btn-submit'); btn.disabled = true; btn.textContent = 'Отправляем…';
    var answers = {};
    cfg.questions.forEach(function (q) { answers[q.id] = Q.cleanAnswer(q, S.answers[q.id]); });
    try {
      var res = await Q.api('POST', '/api/submit', { name: nm, answers: answers });
      S.done = { sig: signature(cfg), name: nm, answers: answers, result: res.result || null };
      saveDone(S.done);
      S.fresh = true; // только что отправили: можно проиграть видео и конфетти
    } catch (err) {
      S.submitError = err.message || 'Не удалось отправить ответы.';
    }
    S.submitting = false;
    render();
    window.scrollTo(0, 0);
  }

  /* ---------- награды: видео, текст и конфетти ---------- */
  var REWARD_TEXT = 'Умничка, зверинец!';

  // 1: все ответы верные, 2: от 60% до 99%, 0: награды нет
  function rewardTier(sc) {
    if (!sc || !(sc.max > 0)) return 0;
    if (sc.got === sc.max) return 1;
    return sc.got / sc.max >= 0.6 ? 2 : 0;
  }

  function rewardBlock(tier, autoplay) {
    var video = h('video', { class: 'reward-video', src: '/static/reward' + tier + '.mp4', playsinline: '', preload: autoplay ? 'auto' : 'metadata', 'aria-label': 'Видео-поздравление' });
    video.playsInline = true;
    var btn = h('button', { class: 'btn small', type: 'button' }, 'Смотреть со звуком');
    function label() {
      if (!video.paused && !video.muted) { btn.hidden = true; return; }
      btn.hidden = false;
      btn.textContent = !video.paused ? 'Включить звук' : (video.ended ? 'Смотреть ещё раз' : 'Смотреть со звуком');
    }
    function play() {
      video.muted = false;
      try { video.currentTime = 0; } catch (e) { /* ещё не загрузилось */ }
      var p = video.play();
      // Браузер может запретить звук без нажатия: тогда играем без звука и даём кнопку.
      if (p && p.catch) p.catch(function () {
        video.muted = true;
        var p2 = video.play();
        if (p2 && p2.catch) p2.catch(function () { label(); });
      });
    }
    ['play', 'pause', 'ended', 'volumechange'].forEach(function (ev) { video.addEventListener(ev, label); });
    btn.addEventListener('click', function () {
      if (!video.paused && video.muted) { video.muted = false; label(); } else play();
    });
    video.addEventListener('click', function () { btn.click(); });
    label();
    if (autoplay) setTimeout(play, 60);
    return h('div', { class: 'reward' }, h('p', { class: 'reward-text' }, REWARD_TEXT), video, btn);
  }

  // Конфетти без библиотек: один раз падает сверху и исчезает.
  function confetti() {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var cv = h('canvas', { 'aria-hidden': 'true', style: 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:50' });
    document.body.append(cv);
    var w = cv.width = Math.round(window.innerWidth * dpr), ht = cv.height = Math.round(window.innerHeight * dpr);
    var ctx = cv.getContext('2d');
    if (!ctx) { cv.remove(); return; }
    var colors = ['#FFC83D', '#EF476F', '#06D6A0', '#118AB2', '#8338EC', '#FF9F1C'];
    var parts = [];
    for (var i = 0; i < 170; i++) {
      parts.push({
        x: Math.random() * w, y: -Math.random() * ht * 0.6 - 20,
        vx: (Math.random() - 0.5) * 4 * dpr, vy: (2 + Math.random() * 4) * dpr,
        s: (6 + Math.random() * 8) * dpr, r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.3,
        c: colors[Math.floor(Math.random() * colors.length)]
      });
    }
    var DURATION = 4000, start = null;
    function frame(t) {
      if (start === null) start = t;
      var el = t - start;
      ctx.clearRect(0, 0, w, ht);
      var fade = el > DURATION - 900 ? Math.max(0, (DURATION - el) / 900) : 1;
      parts.forEach(function (p) {
        p.x += p.vx; p.y += p.vy; p.vy += 0.04 * dpr; p.r += p.vr;
        ctx.save();
        ctx.translate(p.x, p.y); ctx.rotate(p.r);
        ctx.globalAlpha = fade; ctx.fillStyle = p.c;
        ctx.fillRect(-p.s / 2, -p.s / 3, p.s, p.s * 0.6);
        ctx.restore();
      });
      if (el < DURATION) requestAnimationFrame(frame); else cv.remove();
    }
    requestAnimationFrame(frame);
  }

  function renderDone(sheet, cfg) {
    var d = S.done;
    var fresh = !!S.fresh; S.fresh = false;
    sheet.append(h('p', { class: 'q-meta', style: 'margin-top:18px' }, 'Ответы отправлены'), h('h2', { class: 'done-title' }, 'Спасибо, ' + d.name + '!'));
    if (cfg.showResult && d.result) {
      var sc = d.result.score;
      if (sc && sc.max > 0) sheet.append(h('p', { class: 'score' }, h('span', { class: 'score-n' }, sc.got + ' из ' + sc.max), h('span', { class: 'muted' }, 'верных ответов')));
      var tier = rewardTier(sc);
      if (tier) {
        sheet.append(rewardBlock(tier, fresh));
        if (tier === 1 && fresh) setTimeout(confetti, 120);
      }
      var byId = {};
      (d.result.review || []).forEach(function (r) { byId[r.id] = r.correct; });
      cfg.questions.forEach(function (q, qi) { sheet.append(Q.reviewQuestion(q, qi, d.answers[q.id], byId[q.id] || null)); });
    } else {
      sheet.append(h('p', { class: 'lead' }, 'Автор получил ваши ответы.'));
    }
    sheet.append(h('div', { class: 'row' }, h('button', { class: 'link', type: 'button', onclick: function () { clearDone(); S.done = null; S.answers = {}; render(); window.scrollTo(0, 0); } }, 'Пройти заново')));
    return sheet;
  }

  async function load() {
    S.loading = true; S.error = ''; S.slow = false;
    render();
    var timer = setTimeout(function () { if (S.loading) { S.slow = true; render(); } }, 4000);
    try {
      S.cfg = await Q.api('GET', '/api/quiz');
      if (S.cfg.title) document.title = S.cfg.title;
      var d = loadDone();
      S.done = d && S.cfg.configured && d.sig === signature(S.cfg) ? d : null;
    } catch (e) {
      S.error = e.message || 'Не удалось загрузить тест.';
    }
    clearTimeout(timer);
    S.loading = false;
    render();
  }

  load();
})();
