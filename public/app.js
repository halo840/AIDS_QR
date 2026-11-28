/* 学生端逻辑：排队 → 匹配 → 答题 → 揭晓 → 本组排名 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var app = {
    pid: localStorage.getItem('fd.pid') || '',
    token: localStorage.getItem('fd.token') || '',
    name: '',
    es: null,
    current: null,
    limitMs: 15000,
    elapsedBase: 0,
    t0: 0,
    answered: false,
    timer: null,
    countTimer: null,
    screen: 'join',
    errCount: 0,
    mode: 'sse',
    since: 0,
    watchdog: null,
    gotEvent: false
  };

  var SCREENS = ['join', 'wait', 'count', 'play', 'reveal', 'result', 'closed'];

  function show(name) {
    if (app.screen === name) return;
    app.screen = name;
    SCREENS.forEach(function (s) {
      var el = $('screen-' + s);
      if (el) el.classList.toggle('active', s === name);
    });
    window.scrollTo(0, 0);
  }

  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.hidden = true; }, 2600);
  }

  function post(url, data) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data || {})
    }).then(function (r) { return r.json().catch(function () { return { ok: false, err: '网络异常' }; }); })
      .catch(function () { return { ok: false, err: '网络异常' }; });
  }

  /* ---------------- 服务端事件 ---------------- */

  var EVENT_TYPES = ['pool', 'matched', 'question', 'reveal', 'result', 'sync', 'closed'];

  function handleEvent(type, data) {
    if (type === 'pool') return onPool(data);
    if (type === 'matched') return onMatched(data);
    if (type === 'question') return onQuestion(data);
    if (type === 'reveal') return onReveal(data);
    if (type === 'result') return onResult(data);
    if (type === 'sync') return onSync(data);
    if (type === 'closed') return onClosed();
  }

  function connect() {
    if (app.mode === 'poll') return;
    if (app.es) { try { app.es.close(); } catch (e) { } }
    app.gotEvent = false;
    var url = '/api/events?pid=' + encodeURIComponent(app.pid) + '&token=' + encodeURIComponent(app.token);
    var es = new EventSource(url);
    app.es = es;

    EVENT_TYPES.forEach(function (type) {
      es.addEventListener(type, function (e) {
        app.gotEvent = true;
        try { handleEvent(type, JSON.parse(e.data)); } catch (err) { }
      });
    });

    es.onopen = function () { app.errCount = 0; };
    es.onerror = function () {
      app.errCount++;
      if (app.errCount === 4) toast('连接不太稳定，正在自动重连…');
    };

    // 有些代理（比如 Cloudflare 隧道、部分校园网）会把 SSE 整段缓冲，
    // 2.5 秒还收不到任何事件就自动切到短轮询，保证能玩。
    clearTimeout(app.watchdog);
    app.watchdog = setTimeout(function () {
      if (!app.gotEvent && app.mode !== 'poll') {
        try { es.close(); } catch (e) { }
        app.es = null;
        toast('当前网络不支持长连接，已切换为轮询模式');
        startPolling();
      }
    }, 2500);
  }

  function startPolling() {
    if (app.mode === 'poll') return;
    app.mode = 'poll';
    app.since = 0;
    var tick = function () {
      if (app.mode !== 'poll') return;
      fetch('/api/poll?pid=' + encodeURIComponent(app.pid) +
        '&token=' + encodeURIComponent(app.token) + '&since=' + app.since)
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (!d) return;
          if (!d.ok) {
            if (d.err && d.err.indexOf('失效') >= 0) {
              app.mode = 'closed';
              localStorage.removeItem('fd.pid');
              localStorage.removeItem('fd.token');
              toast('会话已失效，请重新扫码');
              show('join');
            }
            return;
          }
          (d.events || []).forEach(function (e) {
            try { handleEvent(e.type, e.data); } catch (err) { }
          });
          app.since = d.next;
        })
        .catch(function () { })
        .then(function () { if (app.mode === 'poll') setTimeout(tick, 400); });
    };
    tick();
  }

  function onPool(d) {
    var need = d.roomSize || 3;
    $('waitMain').textContent = '第 ' + d.position + ' 位';
    $('waitSub').textContent = d.position > 1
      ? ('前面还有 ' + (d.position - 1) + ' 人 · 满 ' + need + ' 人自动开局')
      : ('每桌 ' + need + ' 人，满员自动开局');
    $('waitTime').textContent = Math.floor((d.waitMs || 0) / 1000);
    $('waitPlayers').textContent = d.total || 1;
    $('waitRooms').textContent = d.roomsOpen || 0;
    // 只在题库没就绪时才提示，平时不显示任何说明文案
    var tip = $('waitTip');
    if (d.bankOk === false) {
      tip.hidden = false;
      tip.textContent = '题库还没有就绪，请稍等或联系工作人员';
    } else {
      tip.hidden = true;
      tip.textContent = '';
    }
    if (app.screen !== 'wait') show('wait');
  }

  function onMatched(d) {
    app.current = d;
    var seatRow = $('seatRow');
    seatRow.innerHTML = '';
    (d.players || []).forEach(function (p) {
      var el = document.createElement('span');
      el.className = 'seat' + (p.name === d.you.name ? ' me' : '');
      el.textContent = p.name;
      seatRow.appendChild(el);
    });
    $('qTotal').textContent = d.total || 5;

    var mates = $('mateRow');
    mates.innerHTML = '';
    (d.players || []).forEach(function (p) {
      var el = document.createElement('span');
      el.className = 'mate' + (p.name === d.you.name ? ' me' : '');
      el.textContent = p.name;
      mates.appendChild(el);
    });

    show('count');
    startCountdown(d.countdownMs || 3000);
  }

  function startCountdown(ms) {
    clearInterval(app.countTimer);
    var endAt = Date.now() + ms;
    var render = function () {
      var left = Math.max(0, endAt - Date.now());
      $('countNum').textContent = Math.max(1, Math.ceil(left / 1000));
    };
    render();
    app.countTimer = setInterval(function () {
      render();
      if (Date.now() >= endAt) clearInterval(app.countTimer);
    }, 120);
  }

  function onQuestion(d) {
    clearInterval(app.countTimer);
    app.current = d;
    app.answered = false;
    app.limitMs = d.limitMs || 15000;
    app.elapsedBase = 0;
    $('qIndex').textContent = (d.index || 0) + 1;
    $('qTotal').textContent = d.total || 5;
    $('stem').textContent = d.stem || '';
    var tag = $('qTag');
    if (d.tag) { tag.hidden = false; tag.textContent = d.tag; } else { tag.hidden = true; }

    var box = $('options');
    box.innerHTML = '';
    (d.options || []).forEach(function (text, i) {
      var b = document.createElement('button');
      b.className = 'opt';
      b.type = 'button';
      b.innerHTML = '<span class="key">' + 'ABCD'[i] + '</span><span class="txt"></span>';
      b.querySelector('.txt').textContent = text;
      b.addEventListener('click', function () { pick(i, b); });
      box.appendChild(b);
    });

    $('submitMask').hidden = true;
    show('play');
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        app.t0 = performance.now();
        startClock();
      });
    });
  }

  function startClock() {
    stopClock();
    var limit = app.limitMs;
    var tick = function () {
      var used = app.elapsedBase + (performance.now() - app.t0);
      var left = Math.max(0, limit - used);
      $('clock').textContent = (left / 1000).toFixed(1);
      $('clock').classList.toggle('warn', left <= 5000);
      $('timerFill').style.width = Math.max(0, (left / limit) * 100) + '%';
      if (left <= 0) {
        stopClock();
        if (!app.answered) {
          app.answered = true;
          lockOptions();
          $('submitMask').hidden = false;
          $('submitText').textContent = '时间到';
          $('submitSub').textContent = '本题按错误计入，总时长 +15 秒';
        }
      }
    };
    tick();
    app.timer = setInterval(tick, 50);
  }

  function stopClock() {
    clearInterval(app.timer);
    app.timer = null;
  }

  function lockOptions() {
    var opts = document.querySelectorAll('#options .opt');
    for (var i = 0; i < opts.length; i++) opts[i].classList.add('locked');
  }

  function pick(idx, btn) {
    if (app.answered) return;
    app.answered = true;
    stopClock();
    var used = app.elapsedBase + (performance.now() - app.t0);
    var ms = Math.round(Math.min(used, app.limitMs));
    lockOptions();
    btn.classList.add('picked');
    document.querySelectorAll('#options .opt').forEach(function (el) {
      if (el !== btn) el.classList.add('dim');
    });
    $('submitMask').hidden = false;
    $('submitText').textContent = '已提交';
    $('submitSub').textContent = '用时 ' + (ms / 1000).toFixed(1) + ' 秒，等待同桌同学…';
    post('/api/answer', {
      pid: app.pid, token: app.token,
      qid: app.current.qid, choice: idx, ms: ms
    }).then(function (r) {
      if (!r || !r.ok) toast((r && r.err) || '提交失败');
    });
  }

  function onReveal(d) {
    stopClock();
    $('submitMask').hidden = true;
    var mine = (d.rows || []).filter(function (r) { return r.pid === app.pid; })[0];
    var correct = !!(mine && mine.correct);
    var v = $('verdict');
    v.classList.toggle('bad', !correct);
    $('verdictIcon').textContent = correct ? '✓' : '✗';
    $('verdictText').textContent = correct ? '回答正确' : (mine && mine.answered ? '回答错误' : '未作答');
    $('verdictTime').textContent = '本题用时 ' + ((mine ? mine.ms : app.limitMs) / 1000).toFixed(1) + ' 秒';

    var q = app.current || {};
    $('answerText').textContent = 'ABCD'[(d.correct || 0)] + '．' + ((q.options && q.options[d.correct]) || '');
    $('explainText').textContent = d.explain || '';

    var board = $('miniBoard');
    board.innerHTML = '';
    (d.rows || []).forEach(function (r) {
      var row = document.createElement('div');
      row.className = 'mini-row' + (r.pid === app.pid ? ' me' : '');
      row.innerHTML = '<span class="who"></span><span class="val"></span>';
      row.querySelector('.who').textContent = r.name;
      var val = row.querySelector('.val');
      val.textContent = (r.correct ? '✓ ' : '✗ ') + (r.ms / 1000).toFixed(1) + 's';
      val.className = 'val ' + (r.correct ? 'ok' : 'no');
      board.appendChild(row);
    });

    show('reveal');
  }

  function onResult(d) {
    stopClock();
    $('submitMask').hidden = true;
    var rows = d.rows || [];
    var me = d.you || {};
    $('resultTitle').textContent = '第 ' + (me.rank || '-') + ' 名';
    $('resultSub').textContent = '答对 ' + (me.correct || 0) + ' / ' + (d.total || 5) + ' 题 · 总用时 ' + ((me.ms || 0) / 1000).toFixed(1) + ' 秒';

    var ol = $('ranks');
    ol.innerHTML = '';
    rows.forEach(function (r) {
      var li = document.createElement('li');
      li.className = 'rank-row' + (r.pid === app.pid ? ' me' : '');
      li.innerHTML =
        '<span class="medal"></span>' +
        '<span class="nm"></span>' +
        '<span class="sc"></span>';
      li.querySelector('.medal').textContent = r.rank;
      var nm = li.querySelector('.nm');
      nm.textContent = r.name;
      var small = document.createElement('small');
      small.textContent = '答对 ' + r.correct + ' 题';
      nm.appendChild(small);
      li.querySelector('.sc').innerHTML = '<b>' + (r.ms / 1000).toFixed(1) + '</b> 秒';
      ol.appendChild(li);
    });

    show('result');
  }

  function onSync(d) {
    app.current = app.current || {};
    if (d.phase === 'countdown') {
      onMatched(d);
      return;
    }
    if (d.phase === 'question' && d.question) {
      var q = d.question;
      onQuestion({
        index: q.index,
        total: d.total,
        qid: q.qid,
        stem: q.stem,
        options: q.options,
        tag: q.tag,
        limitMs: q.limitMs
      });
      app.elapsedBase = Math.max(0, q.limitMs - q.remainingMs);
      if (d.answered) {
        app.answered = true;
        lockOptions();
        $('submitMask').hidden = false;
        $('submitText').textContent = '已提交';
        $('submitSub').textContent = '等待同桌同学…';
      }
      return;
    }
    if (d.phase === 'reveal' && d.reveal) {
      app.current = { options: (app.current && app.current.options) || [] };
      onReveal(d.reveal);
      return;
    }
    if (d.phase === 'result' && d.result) {
      onResult(d.result);
      return;
    }
  }

  function onClosed() {
    clearInterval(app.countTimer);
    clearTimeout(app.watchdog);
    stopClock();
    app.mode = 'closed';
    $('submitMask').hidden = true;
    // 已经在看排名就不打断，只提示一句
    if (app.screen === 'result') { toast('本轮已结束，感谢参与'); return; }
    show('closed');
  }

  /* ---------------- 入口 ---------------- */

  function enter(name, resumed) {
    show('wait');
    connect();
  }

  function join() {
    var name = $('nameInput').value.trim();
    $('joinBtn').disabled = true;
    $('joinBtn').textContent = '正在进入…';
    post('/api/join', { name: name, pid: app.pid, token: app.token }).then(function (r) {
      $('joinBtn').disabled = false;
      $('joinBtn').textContent = '开始排队';
      if (!r || !r.ok) {
        toast((r && r.err) || '进入失败，请重试');
        return;
      }
      app.pid = r.pid;
      app.token = r.token;
      app.name = r.name;
      localStorage.setItem('fd.pid', r.pid);
      localStorage.setItem('fd.token', r.token);
      enter(r.name, r.resumed);
    });
  }

  function restart() {
    localStorage.removeItem('fd.pid');
    localStorage.removeItem('fd.token');
    location.reload();
  }

  $('joinBtn').addEventListener('click', join);
  $('againBtn').addEventListener('click', restart);
  $('againBtn2').addEventListener('click', restart);
  $('nameInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') join();
  });

  // 刷新后自动恢复（只询问会话是否还有效，不会新建玩家）
  if (app.pid && app.token) {
    post('/api/join', { resume: true, pid: app.pid, token: app.token }).then(function (r) {
      if (r && r.ok && r.resumed) {
        app.pid = r.pid; app.token = r.token;
        if (r.status === 'pool') { show('wait'); connect(); }
        else { connect(); }
      } else {
        localStorage.removeItem('fd.pid');
        localStorage.removeItem('fd.token');
        show('join');
      }
      document.body.dataset.appReady = '1';
    });
  } else {
    show('join');
    document.body.dataset.appReady = '1';
  }
})();
