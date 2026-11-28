/* 工作人员端 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var code = sessionStorage.getItem('admin.code') || '';
  var net = { port: location.port || 8080, addresses: [] };
  var lastQR = '';
  var timer = null;

  var PHASE = {
    countdown: '准备中',
    question: '答题中',
    reveal: '揭晓中',
    result: '已结算'
  };

  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ 'x-admin-code': code }, opts.headers || {});
    return fetch(path, opts).then(function (r) {
      if (r.status === 403) throw new Error('forbidden');
      return r.json();
    });
  }

  function showLogin() {
    $('loginPanel').hidden = false;
    $('mainPanel').hidden = true;
    clearInterval(timer);
  }

  function showMain() {
    $('loginPanel').hidden = true;
    $('mainPanel').hidden = false;
    refresh();
    clearInterval(timer);
    timer = setInterval(refresh, 1000);
  }

  function refresh() {
    api('/api/admin/state').then(function (s) {
      render(s);
    }).catch(function (e) {
      if (e.message === 'forbidden') {
        sessionStorage.removeItem('admin.code');
        showLogin();
      }
    });
  }

  function render(s) {
    $('onlinePill').textContent = '在线 ' + s.online;
    $('poolPill').textContent = '候场 ' + s.pool.length;
    $('roomPill').textContent = '进行 ' + s.rooms.filter(function (r) { return r.phase !== 'result'; }).length + ' 桌';

    $('bankCount').textContent = s.bank.count + ' 题';
    $('cfgQ').textContent = s.config.questionsPerRound + ' 题/轮';
    $('cfgT').textContent = (s.config.perQuestionMs / 1000) + ' 秒';
    $('cfgR').textContent = s.config.maxRooms + ' 桌';

    // 每桌人数（正在操作时不要被轮询覆盖）
    var sel = $('roomSizeSel');
    if (document.activeElement !== sel) sel.value = String(s.config.roomSize);

    var startBtn = $('startBtn');
    startBtn.textContent = s.pool.length
      ? '手动开局（' + s.pool.length + ' 人）'
      : '手动开局';
    startBtn.disabled = s.pool.length === 0;

    var warn = $('bankWarn');
    if (s.bank.placeholder) {
      warn.hidden = false;
      warn.textContent = '当前是占位题库（' + s.bank.count + ' 题）。正式使用前请把正式题库覆盖到 data/questions.json，然后点「重载题库」。';
    } else if (s.bank.count < s.config.questionsPerRound) {
      warn.hidden = false;
      warn.textContent = '题库不足 ' + s.config.questionsPerRound + ' 题，无法开局。';
    } else {
      warn.hidden = true;
    }

    var probs = $('bankProblems');
    probs.innerHTML = '';
    (s.bank.problems || []).slice(0, 12).forEach(function (p) {
      var li = document.createElement('li');
      li.textContent = p;
      probs.appendChild(li);
    });

    renderRooms(s.rooms);
    renderQueue(s.pool);
    renderRecords(s.records);
  }

  function renderRooms(rooms) {
    var box = $('rooms');
    box.innerHTML = '';
    $('roomsEmpty').hidden = rooms.length > 0;
    rooms.forEach(function (r) {
      var el = document.createElement('div');
      el.className = 'room';
      var answered = r.players.filter(function (p) { return p.answered; }).length;
      el.innerHTML =
        '<div class="room-head">' +
        '<span class="room-no">第 ' + r.id + ' 桌</span>' +
        '<span class="phase ' + r.phase + '">' + (PHASE[r.phase] || r.phase) + '</span>' +
        '</div>' +
        '<ul></ul>' +
        '<div class="room-foot">' +
        '<span></span>' +
        '<button class="btn ghost" data-room="' + r.id + '">结束本桌</button>' +
        '</div>';
      var ul = el.querySelector('ul');
      r.players.forEach(function (p) {
        var li = document.createElement('li');
        var tag = p.answered ? '<span class="tag ok">已答</span>' : '<span class="tag">' + (p.online ? '作答中' : '离线') + '</span>';
        li.innerHTML = '<span></span>' + tag;
        li.querySelector('span').textContent = p.seat + 1 + '. ' + p.name;
        ul.appendChild(li);
      });
      var foot = el.querySelector('.room-foot span');
      if (r.phase === 'question') {
        foot.textContent = '第 ' + (r.qIndex + 1) + '/' + r.total + ' 题 · 已答 ' + answered + ' 人 · 剩 ' + (r.remainingMs / 1000).toFixed(1) + 's';
      } else if (r.phase === 'result') {
        foot.textContent = '成绩已记录';
      } else {
        foot.textContent = '第 ' + (r.qIndex + 1) + '/' + r.total + ' 题';
      }
      el.querySelector('button').addEventListener('click', function () {
        if (!confirm('确定提前结束第 ' + r.id + ' 桌？')) return;
        api('/api/admin/end', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ room: r.id })
        }).then(refresh);
      });
      box.appendChild(el);
    });
  }

  function renderQueue(pool) {
    var ul = $('queue');
    ul.innerHTML = '';
    $('queueEmpty').hidden = pool.length > 0;
    pool.forEach(function (p, i) {
      var li = document.createElement('li');
      li.innerHTML = '<b></b><span></span>';
      li.querySelector('b').textContent = (i + 1) + '. ' + p.name;
      li.querySelector('span').textContent = '等了 ' + Math.floor(p.waitMs / 1000) + ' 秒' + (p.online ? '' : ' · 离线');
      ul.appendChild(li);
    });
  }

  function renderRecords(recs) {
    var box = $('records');
    box.innerHTML = '';
    $('recordsEmpty').hidden = recs.length > 0;
    recs.forEach(function (r) {
      var el = document.createElement('div');
      el.className = 'rec';
      var t = new Date(r.at).toLocaleTimeString('zh-CN', { hour12: false });
      el.innerHTML = '<div class="rec-h"><span>第 ' + r.roomId + ' 桌</span><span>' + t + '</span></div><ol></ol>';
      var ol = el.querySelector('ol');
      r.rows.forEach(function (x) {
        var li = document.createElement('li');
        li.textContent = '第' + x.rank + '名 ' + x.name + ' · 答对' + x.correct + '题 · ' + (x.ms / 1000).toFixed(1) + 's';
        ol.appendChild(li);
      });
      box.appendChild(el);
    });
  }

  /* ---------------- 二维码 ---------------- */

  var lastQR = '';

  function isPrivateHost(h) {
    return !h || /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0)/.test(h);
  }

  function drawQR(text) {
    text = String(text || '').trim();
    if (!text || text === lastQR) return;
    var qr;
    try { qr = QR.make(text); } catch (e) {
      console.error('二维码生成失败', e);
      return;
    }
    lastQR = text;
    var quiet = 4;
    var n = qr.size + quiet * 2;
    var scale = Math.max(4, Math.floor(720 / n));
    var px = n * scale;
    var c = $('qrCanvas');
    c.width = px;
    c.height = px;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, px, px);
    ctx.fillStyle = '#111';
    for (var y = 0; y < qr.size; y++) {
      for (var x = 0; x < qr.size; x++) {
        if (qr.modules[y][x]) ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
      }
    }
  }

  function applyUrl(text) {
    $('urlInput').value = text;
    drawQR(text);
  }

  function loadNet() {
    fetch('/api/net').then(function (r) { return r.json(); }).then(function (d) {
      net = d;
      var sel = $('ipSelect');
      sel.innerHTML = '';
      (d.addresses || []).forEach(function (a) {
        var opt = document.createElement('option');
        opt.value = a.ip;
        opt.textContent = a.ip + '（' + a.iface + '）';
        if (a.ip === location.hostname) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.disabled = !(d.addresses || []).length;

      var hint = $('qrHint');
      if (d.tunnel) {
        applyUrl(d.tunnel + '/');
        hint.textContent = '⚠ 当前用临时隧道地址，隧道窗口关掉就失效（换网络后重新开隧道即可）';
        return;
      }
      if (isPrivateHost(location.hostname) && d.addresses && d.addresses.length) {
        applyUrl('http://' + (sel.value || d.addresses[0].ip) + ':' + d.port + '/');
        hint.textContent = '局域网地址：手机要和这台电脑连同一个 Wi-Fi';
      } else {
        applyUrl(d.origin + '/');
        hint.textContent = '公网地址：手机用流量、任何 Wi-Fi 都能扫码进入';
      }
    });
  }

  /* ---------------- 事件 ---------------- */

  $('loginBtn').addEventListener('click', function () {
    code = $('codeInput').value.trim();
    api('/api/admin/state').then(function () {
      sessionStorage.setItem('admin.code', code);
      showMain();
    }).catch(function () {
      alert('口令不对');
    });
  });
  $('codeInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') $('loginBtn').click();
  });

  $('startBtn').addEventListener('click', function () {
    api('/api/admin/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(function (r) {
        if (!r.ok) alert(r.err || '开局失败');
        refresh();
      });
  });

  $('roomSizeBtn').addEventListener('click', function () {
    var v = Number($('roomSizeSel').value);
    api('/api/admin/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomSize: v })
    }).then(function (r) {
      if (!r.ok) { alert(r.err || '设置失败'); return; }
      alert('每桌人数已设为 ' + r.roomSize + ' 人（满员自动开局，已写回 config.json）');
      refresh();
    });
  });

  $('reloadBtn').addEventListener('click', function () {
    api('/api/admin/reload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(function (r) { alert('已重载，当前题库 ' + r.count + ' 题'); refresh(); });
  });

  $('resetBtn').addEventListener('click', function () {
    if (!confirm('清空所有玩家、桌面和候场队列？成绩文件不会删除。')) return;
    api('/api/admin/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(function () { refresh(); });
  });

  $('exportBtn').addEventListener('click', function () {
    window.location.href = '/api/admin/export?code=' + encodeURIComponent(code);
  });

  $('printBtn').addEventListener('click', function () { window.print(); });

  $('ipSelect').addEventListener('change', function () {
    var ip = $('ipSelect').value;
    if (ip) applyUrl('http://' + ip + ':' + net.port + '/');
  });

  $('urlInput').addEventListener('change', function () { drawQR($('urlInput').value); });

  if (code) {
    api('/api/admin/state').then(showMain).catch(showLogin);
  } else {
    showLogin();
  }
  loadNet();
})();
