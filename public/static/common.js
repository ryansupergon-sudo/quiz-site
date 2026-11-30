/* Общие функции для страницы участника и страницы автора. */
(function () {
  'use strict';

  var LETTERS = ['А', 'Б', 'В', 'Г', 'Д', 'Е', 'Ж', 'З', 'И', 'К', 'Л', 'М'];

  // Создание элементов. Текст всегда вставляется как текст, не как разметка.
  function h(tag, attrs) {
    var n = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'class') n.className = v;
        else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
        else if (k === 'value') n.value = v;
        else if (k === 'checked') n.checked = !!v;
        else if (k === 'disabled') n.disabled = !!v;
        else n.setAttribute(k, v === true ? '' : String(v));
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var kids = [].concat(arguments[i]);
      for (var j = 0; j < kids.length; j++) {
        var kid = kids[j];
        if (kid == null || kid === false) continue;
        n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
      }
    }
    return n;
  }

  function $id(id) { return document.getElementById(id); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function newId() { return 'q' + Math.random().toString(36).slice(2, 8).padEnd(6, '0'); }

  function plural(n, a, b, c) {
    var m = n % 100, k = n % 10;
    return (m > 10 && m < 20) ? c : k === 1 ? a : (k >= 2 && k <= 4) ? b : c;
  }

  function fmtDate(iso) {
    var d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  function note(kind, text) { return h('p', { class: 'note ' + kind, role: kind === 'err' ? 'alert' : null }, text); }

  // Запрос к серверу. При ошибке бросает объект { status, message }.
  async function api(method, url, body) {
    var opt = { method: method, headers: {}, credentials: 'same-origin' };
    if (body !== undefined) {
      opt.headers['Content-Type'] = 'application/json';
      opt.body = JSON.stringify(body);
    }
    var r;
    try { r = await fetch(url, opt); }
    catch (e) { throw { status: 0, message: 'Нет связи с сервером. Проверьте интернет и повторите.' }; }
    var data = null;
    try { data = await r.json(); } catch (e) { /* пустой ответ */ }
    if (!r.ok) throw { status: r.status, message: (data && data.error) || ('Ошибка сервера (' + r.status + ')') };
    return data;
  }

  // ----- проверка ответов (одинаково с сервером) -----
  function cleanAnswer(q, a) {
    if (q.type === 'single') return Number.isInteger(a) && a >= 0 && a < q.options.length ? a : null;
    if (q.type === 'multi') {
      return Array.isArray(a)
        ? a.filter(function (n) { return Number.isInteger(n) && n >= 0 && n < q.options.length; }).sort(function (x, y) { return x - y; })
        : [];
    }
    return typeof a === 'string' ? a.slice(0, 2000) : '';
  }
  function isAnswered(q, a) {
    if (q.type === 'single') return Number.isInteger(a);
    if (q.type === 'multi') return Array.isArray(a) && a.length > 0;
    return typeof a === 'string' && a.trim().length > 0;
  }
  function gradable(q) { return q.type !== 'text' && Array.isArray(q.correct) && q.correct.length > 0; }
  function isCorrect(q, a) {
    if (q.type === 'single') return a !== null && q.correct[0] === a;
    var x = (a || []).slice().sort(function (p, r) { return p - r; });
    var y = q.correct.slice().sort(function (p, r) { return p - r; });
    return x.length === y.length && x.every(function (v, i) { return v === y[i]; });
  }
  function scoreOf(cfg, answers) {
    var got = 0, max = 0;
    cfg.questions.forEach(function (q) {
      if (!gradable(q)) return;
      max++;
      if (isCorrect(q, cleanAnswer(q, (answers || {})[q.id]))) got++;
    });
    return { got: got, max: max };
  }
  function answerText(q, a) {
    if (q.type === 'text') return typeof a === 'string' ? a : '';
    var idx = q.type === 'single' ? (Number.isInteger(a) ? [a] : []) : (Array.isArray(a) ? a : []);
    return idx.map(function (i) { return (LETTERS[i] || '?') + '. ' + (q.options[i] || ''); }).join('; ');
  }

  // Строка ответа для показа результата: выбранные и верные варианты.
  // correct: массив верных индексов или null, если вопрос не оценивается.
  function reviewQuestion(q, qi, rawAnswer, correct) {
    var a = cleanAnswer(q, rawAnswer);
    var box = h('section', { class: 'q' });
    box.append(h('p', { class: 'q-meta' }, 'Вопрос ' + (qi + 1)), h('p', { class: 'q-text' }, q.text || 'Без текста'));
    if (q.type === 'text') {
      box.append(h('p', { class: 'ans' }, a || '—'));
      return box;
    }
    var multi = q.type === 'multi', gr = !!(correct && correct.length);
    var mine = multi ? a : (a === null ? [] : [a]);
    var opts = h('div', { class: 'opts' + (multi ? ' multi' : '') });
    q.options.forEach(function (t, i) {
      if (!t.trim()) return;
      var sel = mine.indexOf(i) >= 0, cor = gr && correct.indexOf(i) >= 0;
      var cls = 'opt static' + (sel ? ' on' : '') + (cor ? ' correct' : '') + (gr && sel && !cor ? ' wrong' : '');
      var tag = null;
      if (sel && gr) tag = h('span', { class: 'tag ' + (cor ? 'good' : 'bad') }, cor ? 'Ваш ответ · верно' : 'Ваш ответ · неверно');
      else if (sel) tag = h('span', { class: 'tag' }, 'Ваш ответ');
      else if (cor) tag = h('span', { class: 'tag good' }, 'Верный ответ');
      opts.append(h('div', { class: cls }, h('span', { class: 'bubble', 'aria-hidden': 'true' }, LETTERS[i]), h('span', { class: 'opt-text' }, t), tag));
    });
    box.append(opts);
    return box;
  }

  window.Q = {
    LETTERS: LETTERS, h: h, $id: $id, clone: clone, newId: newId, plural: plural, fmtDate: fmtDate, note: note, api: api,
    cleanAnswer: cleanAnswer, isAnswered: isAnswered, gradable: gradable, isCorrect: isCorrect,
    scoreOf: scoreOf, answerText: answerText, reviewQuestion: reviewQuestion
  };
})();
