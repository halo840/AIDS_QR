'use strict';
/*
 * 防艾知识抢答 · 摆摊版服务端
 * 零依赖：只用 Node 内置模块（http / fs / path / os / crypto）
 * 功能：单二维码加入 → 候场 → 满员自动开局（不满员由后台手动开）→ 5 题各 15 秒 → 组内排名
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const QUESTIONS_PATH = path.join(DATA_DIR, 'questions.json');
const RECORD_PATH = path.join(DATA_DIR, 'records.csv');

const DEFAULTS = {
  port: 8080,
  questionsPerRound: 5,
  perQuestionMs: 15000,
  answerGraceMs: 1500,
  revealMs: 4500,
  countdownMs: 3000,
  maxRooms: 4,
  roomSize: 3,
  resultHoldMs: 25000,
  adminCode: '2026'
};

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}

const CONFIG = Object.assign({}, DEFAULTS, readJson(CONFIG_PATH, {}));
// 云端部署时用环境变量覆盖敏感项，避免把口令写进仓库
if (process.env.ADMIN_CODE) CONFIG.adminCode = String(process.env.ADMIN_CODE);
// 云端托管平台通常用 PORT 环境变量指定端口，优先用它
const PORT = Number(process.env.PORT) || Number(CONFIG.port) || 8080;
CONFIG.roomSize = clampRoomSize(CONFIG.roomSize);

/* 把当前配置写回 config.json（改每桌人数时用） */
function saveConfig() {
  const out = {};
  Object.keys(DEFAULTS).forEach(k => { out[k] = CONFIG[k]; });
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(out, null, 2) + '\n', 'utf8');
  } catch (e) {
    log('写回 config.json 失败：' + e.message);
  }
}

/* ---------------------------------------------------------------- 题库 */

let bank = { meta: {}, questions: [], problems: [], loadedAt: 0, rawCount: 0 };

function loadBank() {
  const raw = readJson(QUESTIONS_PATH, null);
  const problems = [];
  const list = [];
  if (!raw || !Array.isArray(raw.questions)) {
    bank = { meta: {}, questions: [], problems: ['题库文件缺失或 questions 字段不是数组'], loadedAt: Date.now(), rawCount: 0 };
    log('题库加载失败：' + bank.problems[0]);
    return;
  }
  const seen = new Set();
  raw.questions.forEach((q, i) => {
    const id = String(q && q.id ? q.id : 'Q' + (i + 1));
    const stem = String((q && q.stem) || '').trim();
    const options = Array.isArray(q && q.options) ? q.options.map(o => String(o).trim()) : [];
    const answer = Number(q && q.answer);
    if (!stem) return problems.push(id + '：题干为空，已跳过');
    if (seen.has(stem)) return problems.push(id + '：题干重复，已跳过');
    if (options.length < 2 || options.length > 4) return problems.push(id + '：选项需 2-4 个，已跳过');
    if (options.some(o => !o)) return problems.push(id + '：存在空选项，已跳过');
    if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) {
      return problems.push(id + '：answer 需为 0 起的正确选项下标，已跳过');
    }
    if (stem.length > 90) problems.push(id + '：题干较长（' + stem.length + ' 字），手机上可能折行');
    seen.add(stem);
    list.push({
      id, stem, options, answer,
      explain: String((q && q.explain) || '').trim(),
      tag: String((q && q.tag) || '').trim()
    });
  });
  bank = {
    meta: (raw && raw.meta) || {},
    questions: list,
    problems,
    loadedAt: Date.now(),
    rawCount: raw.questions.length
  };
  usedQuestions.clear();
  log('题库已加载：' + list.length + ' 题' + (problems.length ? '，' + problems.length + ' 条提示' : ''));
}

const usedQuestions = new Set();
function pickQuestions(n) {
  const all = bank.questions;
  let avail = all.filter(q => !usedQuestions.has(q.id));
  if (avail.length < n) { usedQuestions.clear(); avail = all.slice(); }
  const pool = shuffle(avail);

  // 同一轮里尽量不放两个同知识点的题（题库里同主题的题不少）
  const picked = [];
  const tags = new Set();
  for (const q of pool) {
    if (picked.length >= n) break;
    if (q.tag && tags.has(q.tag)) continue;
    picked.push(q);
    if (q.tag) tags.add(q.tag);
  }
  if (picked.length < n) {
    for (const q of pool) {
      if (picked.length >= n) break;
      if (picked.indexOf(q) !== -1) continue;
      picked.push(q);
    }
  }

  picked.forEach(q => usedQuestions.add(q.id));
  return picked;
}

/* ---------------------------------------------------------------- 工具 */

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

function log(msg) {
  const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  console.log('[' + t + '] ' + msg);
}

function cleanName(raw) {
  let s = String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  s = s.slice(0, 12);
  return s;
}

function lanAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  Object.keys(ifaces).forEach(name => {
    (ifaces[name] || []).forEach(info => {
      if (info.family !== 'IPv4' || info.internal) return;
      if (info.address.startsWith('169.254.')) return; // 链路本地地址，手机连不上
      out.push({ ip: info.address, iface: name });
    });
  });
  const rank = ip => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : ip.startsWith('172.') ? 2 : 3);
  return out.sort((a, b) => rank(a.ip) - rank(b.ip));
}

/* ---------------------------------------------------------------- 状态 */

const players = new Map();
const pool = [];
const rooms = new Map();
const clients = new Map();   // pid -> Set(res)
const records = [];
let roomSeq = 0;

function pname(pid) {
  const p = players.get(pid);
  return p ? p.name : '未知';
}

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

/* ---------------------------------------------------------------- SSE */

function sseHead(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 1500\n\n');
  // 部分反向代理（Cloudflare 隧道、nginx）会把小响应攒着不发，
  // 先灌一段注释把缓冲冲掉，之后的事件才能实时到达。
  res.write(':' + ' '.repeat(2048) + '\n\n');
}

function sendTo(pid, event, data) {
  // 同时写进该玩家的短期事件日志，/api/poll 会用（给不支持 SSE 的代理兜底）
  const p = players.get(pid);
  if (p) {
    p.log.push({ seq: ++p.seq, type: event, data });
    if (p.log.length > 200) p.log.splice(0, p.log.length - 200);
  }
  const set = clients.get(pid);
  if (!set || !set.size) return;
  const payload = 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
  for (const res of set) {
    try { res.write(payload); } catch (e) { /* 忽略断开的连接 */ }
  }
}

function broadcastRoom(room, event, data) {
  room.players.forEach(pid => sendTo(pid, event, data));
}

/* ---------------------------------------------------------------- 房间 */

function activeRoomCount() {
  let n = 0;
  rooms.forEach(r => { if (r.phase !== 'result') n++; });
  return n;
}

function removeFromPool(ids) {
  ids.forEach(id => {
    const i = pool.indexOf(id);
    if (i >= 0) pool.splice(i, 1);
  });
}

function createRoom(pids) {
  const room = {
    id: ++roomSeq,
    players: pids.slice(),
    phase: 'countdown',
    qIndex: -1,
    questions: pickQuestions(CONFIG.questionsPerRound),
    answers: {},
    correct: {},
    totalMs: {},
    qTimes: [],
    createdAt: Date.now(),
    timer: null,
    disposed: false,
    lastReveal: null,
    result: null
  };
  rooms.set(room.id, room);
  removeFromPool(pids);
  pids.forEach((pid, i) => {
    const p = players.get(pid);
    if (p) { p.roomId = room.id; p.seat = i; p.status = 'playing'; p.joinedRoomAt = Date.now(); }
  });
  log('开桌 #' + room.id + '：' + pids.map(pname).join(' / '));
  pids.forEach((pid, i) => {
    sendTo(pid, 'matched', {
      roomId: room.id,
      seat: i,
      countdownMs: CONFIG.countdownMs,
      total: room.questions.length,
      players: room.players.map((x, j) => ({ seat: j, name: pname(x) })),
      you: { seat: i, name: pname(pid) }
    });
  });
  room.timer = setTimeout(() => askQuestion(room), CONFIG.countdownMs);
  return room;
}

function askQuestion(room) {
  if (room.disposed) return;
  room.qIndex++;
  if (room.qIndex >= room.questions.length) return endRoom(room);
  const q = room.questions[room.qIndex];
  room.phase = 'question';
  room.answers = {};
  room.questionAt = Date.now();
  room.qTimes.push({});
  room.players.forEach(pid => sendTo(pid, 'question', {
    index: room.qIndex,
    total: room.questions.length,
    qid: q.id,
    stem: q.stem,
    options: q.options,
    tag: q.tag,
    limitMs: CONFIG.perQuestionMs
  }));
  room.timer = setTimeout(() => finishQuestion(room), CONFIG.perQuestionMs + CONFIG.answerGraceMs);
}

function finishQuestion(room) {
  if (room.disposed || room.phase !== 'question') return;
  clearTimeout(room.timer);
  room.phase = 'reveal';
  const q = room.questions[room.qIndex];
  const rows = room.players.map(pid => {
    const a = room.answers[pid];
    const correct = !!a && a.choice === q.answer;
    const ms = a ? a.ms : CONFIG.perQuestionMs;
    room.correct[pid] = (room.correct[pid] || 0) + (correct ? 1 : 0);
    room.totalMs[pid] = (room.totalMs[pid] || 0) + ms;
    if (room.qTimes.length) room.qTimes[room.qTimes.length - 1][pid] = ms;
    return { pid, name: pname(pid), choice: a ? a.choice : null, correct, ms, answered: !!a };
  });
  room.lastReveal = {
    index: room.qIndex,
    correct: q.answer,
    explain: q.explain,
    rows,
    total: room.questions.length
  };
  broadcastRoom(room, 'reveal', room.lastReveal);
  room.timer = setTimeout(() => askQuestion(room), CONFIG.revealMs);
}

function endRoom(room) {
  if (room.disposed || room.phase === 'result') return;
  clearTimeout(room.timer);
  room.phase = 'result';
  const rows = room.players.map(pid => ({
    pid,
    name: pname(pid),
    correct: room.correct[pid] || 0,
    ms: room.totalMs[pid] || 0,
    firstMs: (room.qTimes[0] && room.qTimes[0][pid]) || 0
  }));
  rows.sort((a, b) =>
    (b.correct - a.correct) || (a.ms - b.ms) || (a.firstMs - b.firstMs) || a.name.localeCompare(b.name));
  rows.forEach((r, i) => { r.rank = i + 1; });

  room.result = {
    roomId: room.id,
    total: room.questions.length,
    rows,
    at: Date.now()
  };

  room.players.forEach(pid => {
    const me = rows.find(r => r.pid === pid);
    sendTo(pid, 'result', { roomId: room.id, rows, you: me, total: room.questions.length });
  });

  // 记录 + 落盘
  records.push(room.result);
  appendRecord(room);
  log('结算 #' + room.id + '：' + rows.map(r => r.rank + '.' + r.name + '(' + r.correct + '题/' + (r.ms / 1000).toFixed(1) + 's)').join('  '));

  room.players.forEach(pid => {
    const p = players.get(pid);
    if (p) p.status = 'done';
  });

  room.timer = setTimeout(() => disposeRoom(room), CONFIG.resultHoldMs);
}

function disposeRoom(room) {
  room.disposed = true;
  clearTimeout(room.timer);
  rooms.delete(room.id);
  room.players.forEach(pid => {
    const p = players.get(pid);
    if (!p) return;
    sendTo(pid, 'closed', { roomId: room.id });
    p.roomId = null;
    if (p.connections === 0) players.delete(pid);
  });
}

/* 断线重连时下发给客户端的完整状态 */
function snapshot(room, pid) {
  const now = Date.now();
  const base = {
    roomId: room.id,
    phase: room.phase,
    total: room.questions.length,
    players: room.players.map((x, j) => ({ seat: j, name: pname(x) })),
    you: { seat: room.players.indexOf(pid), name: pname(pid) }
  };
  if (room.phase === 'countdown') {
    base.remainingMs = Math.max(0, CONFIG.countdownMs - (now - room.createdAt));
  } else if (room.phase === 'question') {
    const q = room.questions[room.qIndex];
    base.question = {
      index: room.qIndex,
      qid: q.id,
      stem: q.stem,
      options: q.options,
      tag: q.tag,
      limitMs: CONFIG.perQuestionMs,
      remainingMs: Math.max(0, CONFIG.perQuestionMs - (now - room.questionAt))
    };
    base.answered = !!room.answers[pid];
  } else if (room.phase === 'reveal') {
    base.reveal = room.lastReveal;
  } else if (room.phase === 'result') {
    base.result = {
      roomId: room.id,
      rows: room.result.rows,
      you: room.result.rows.find(r => r.pid === pid),
      total: room.questions.length
    };
  }
  return base;
}

/* 连上时先推一份当前状态（SSE 和轮询共用） */
function sendSnapshot(pid) {
  const p = players.get(pid);
  if (!p) return;
  const room = p.roomId ? rooms.get(p.roomId) : null;
  if (p.status === 'pool') {
    const idx = waitingIds().indexOf(pid);
    sendTo(pid, 'pool', {
      position: idx + 1,
      total: waitingIds().length,
      waitMs: Date.now() - p.joinedAt,
      roomsOpen: activeRoomCount(),
      roomSize: CONFIG.roomSize,
      bankOk: bank.questions.length >= CONFIG.questionsPerRound
    });
  } else if (room) {
    sendTo(pid, 'sync', snapshot(room, pid));
  } else if (p.status === 'done' || p.status === 'gone') {
    sendTo(pid, 'closed', { roomId: null });
  }
}

function appendRecord(room) {
  const header = '时间,桌号,名次,昵称,答对数,总用时(秒),各题用时(秒)\n';
  const lines = room.result.rows.map(r => {
    const times = room.questions.map((q, i) => {
      const ms = (room.qTimes[i] && room.qTimes[i][r.pid]) || CONFIG.perQuestionMs;
      return (ms / 1000).toFixed(1);
    }).join('|');
    return [
      new Date(room.result.at).toLocaleString('zh-CN', { hour12: false }),
      room.id, r.rank, '"' + r.name.replace(/"/g, '""') + '"', r.correct,
      (r.ms / 1000).toFixed(1), times
    ].join(',');
  }).join('\n') + '\n';
  try {
    if (!fs.existsSync(RECORD_PATH)) fs.writeFileSync(RECORD_PATH, '\ufeff' + header, 'utf8');
    fs.appendFileSync(RECORD_PATH, lines, 'utf8');
  } catch (e) { log('写入成绩失败：' + e.message); }
}

/* ---------------------------------------------------------------- 匹配 */

function clampRoomSize(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return 3;
  return Math.max(1, Math.min(6, n));
}

function waitingIds() {
  return pool.filter(id => {
    const p = players.get(id);
    return p && p.status === 'pool';
  });
}

/* 满员才自动开局；不满员的由工作人员在后台手动开 */
function choosePicks() {
  const ids = waitingIds();
  if (ids.length < CONFIG.roomSize) return null;
  return shuffle(ids).slice(0, CONFIG.roomSize);
}

/* 手动开局：按加入顺序取人，最多 roomSize 个 */
function manualPicks() {
  const ids = waitingIds().sort((a, b) => players.get(a).joinedAt - players.get(b).joinedAt);
  return ids.slice(0, CONFIG.roomSize);
}

function tick() {
  const now = Date.now();

  // 全员掉线超过 20 秒的桌自动结算，别占着并发名额
  rooms.forEach(room => {
    if (room.disposed || room.phase === 'result') return;
    const allOff = room.players.every(pid => !(clients.get(pid) || new Set()).size);
    if (!allOff) { room.allOffAt = 0; return; }
    if (!room.allOffAt) room.allOffAt = now;
    if (now - room.allOffAt > 20000) {
      log('第 ' + room.id + ' 桌全员掉线，自动结算');
      endRoom(room);
    }
  });

  // 掉线超过 15 秒的候场者移出队列，避免占位
  for (let i = pool.length - 1; i >= 0; i--) {
    const p = players.get(pool[i]);
    if (!p) { pool.splice(i, 1); continue; }
    if (p.connections === 0 && now - (p.lastSeen || p.joinedAt) > 15000) {
      p.status = 'gone';
      pool.splice(i, 1);
      log('移出候场（掉线）：' + p.name);
    }
  }

  if (bank.questions.length >= CONFIG.questionsPerRound) {
    let guard = 0;
    while (activeRoomCount() < CONFIG.maxRooms && guard++ < 10) {
      const picks = choosePicks();
      if (!picks) break;
      createRoom(picks);
    }
  }

  // 候场位置（仅在变化时推送，避免刷屏）
  const waiting = pool.filter(id => { const p = players.get(id); return p && p.status === 'pool'; });
  const bankOk = bank.questions.length >= CONFIG.questionsPerRound;
  waiting.forEach((pid, i) => {
    const p = players.get(pid);
    const sec = Math.floor((now - p.joinedAt) / 1000);
    const sig = (i + 1) + ':' + waiting.length + ':' + sec + ':' + activeRoomCount() + ':' + bankOk + ':' + CONFIG.roomSize;
    if (p.poolSig === sig) return;
    p.poolSig = sig;
    sendTo(pid, 'pool', {
      position: i + 1,
      total: waiting.length,
      waitMs: now - p.joinedAt,
      roomsOpen: activeRoomCount(),
      bankOk: bankOk,
      roomSize: CONFIG.roomSize
    });
  });
}

/* ---------------------------------------------------------------- 玩家 */

function handleJoin(body) {
  const pid = String(body.pid || '');
  const token = String(body.token || '');
  if (pid && players.has(pid)) {
    const p = players.get(pid);
    if (p.token === token) {
      p.lastSeen = Date.now();
      return { ok: true, pid: p.id, token: p.token, name: p.name, resumed: true, status: p.status };
    }
  }
  // 只是来问「我这局还算数吗」的，不要凭空造一个新玩家
  if (body.resume) return { ok: false, err: '会话已失效' };
  const p = {
    id: crypto.randomBytes(8).toString('hex'),
    token: crypto.randomBytes(12).toString('hex'),
    name: cleanName(body.name) || ('选手' + (players.size + 1)),
    joinedAt: Date.now(),
    lastSeen: Date.now(),
    status: 'pool',
    roomId: null,
    seat: -1,
    connections: 0,
    log: [],
    seq: 0
  };
  players.set(p.id, p);
  pool.push(p.id);
  log('加入候场：' + p.name + '（当前候场 ' + pool.length + ' 人）');
  return { ok: true, pid: p.id, token: p.token, name: p.name, resumed: false, status: 'pool' };
}

function handleAnswer(p, body) {
  const room = rooms.get(p.roomId);
  if (!room || room.disposed) return { ok: false, err: '当前不在答题房间' };
  if (room.phase !== 'question') return { ok: false, err: '本题已结束' };
  if (room.answers[p.id]) return { ok: false, err: '已经提交过' };
  const q = room.questions[room.qIndex];
  if (String(body.qid) !== q.id) return { ok: false, err: '题目已更新' };
  const elapsed = Date.now() - room.questionAt;
  if (elapsed > CONFIG.perQuestionMs + CONFIG.answerGraceMs) return { ok: false, err: '已超时' };
  const choice = Number(body.choice);
  if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) return { ok: false, err: '选项非法' };
  let ms = Number(body.ms);
  if (!Number.isFinite(ms) || ms < 0) ms = Math.min(elapsed, CONFIG.perQuestionMs);
  ms = Math.max(0, Math.min(Math.round(ms), CONFIG.perQuestionMs));
  room.answers[p.id] = { choice, ms, at: Date.now() };
  if (Object.keys(room.answers).length === room.players.length) finishQuestion(room);
  return { ok: true, ms };
}

/* ---------------------------------------------------------------- HTTP */

function json(res, code, obj) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store'
  });
  res.end(buf);
}

function readBody(req, cb) {
  let raw = '';
  let size = 0;
  req.on('data', chunk => {
    size += chunk.length;
    if (size > 64 * 1024) { req.destroy(); return; }
    raw += chunk;
  });
  req.on('end', () => {
    try { cb(JSON.parse(raw || '{}')); } catch (e) { cb(null); }
  });
  req.on('error', () => cb(null));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function serveStatic(res, pathname) {
  let rel = pathname;
  if (rel === '/' ) rel = '/index.html';
  else if (rel === '/admin' || rel === '/admin/') rel = '/admin.html';
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return notFound(res);
  fs.readFile(file, (err, data) => {
    if (err) return notFound(res);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-store'
    });
    res.end(data);
  });
}

function notFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404');
}

/* 管理端口令校验 + 简单限速：公网部署时防止被暴力猜口令 */
const adminAttempts = new Map();

function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || 'unknown';
}

function adminOk(url, req) {
  const ip = clientIp(req);
  const now = Date.now();
  const rec = adminAttempts.get(ip);

  if (rec && rec.blockUntil > now) return false;

  const code = url.searchParams.get('code') || req.headers['x-admin-code'] || '';
  if (String(code) === String(CONFIG.adminCode)) {
    adminAttempts.delete(ip);
    return true;
  }

  const next = (rec && rec.blockUntil <= now) ? { count: 0 } : (rec || { count: 0 });
  next.count++;
  if (next.count >= 8) {
    next.count = 0;
    next.blockUntil = now + 5 * 60 * 1000;
    log('管理端口令连续错误，暂停 5 分钟：' + ip);
  }
  adminAttempts.set(ip, next);
  return false;
}

/* 临时隧道地址（由 公网访问（临时）.bat 写入），云端部署时为空 */
function tunnelUrl() {
  try {
    const s = fs.readFileSync(path.join(DATA_DIR, 'public-url.txt'), 'utf8').trim();
    return /^https?:\/\/\S+$/.test(s) ? s.replace(/\/+$/, '') : '';
  } catch (e) {
    return '';
  }
}

function adminState() {
  const now = Date.now();
  const waiting = pool.filter(id => { const p = players.get(id); return p && p.status === 'pool'; });
  // 轮询模式的玩家没有 SSE 连接，用「最近 8 秒内有过请求」来判在线
  const isOnline = (pid) => {
    const p = players.get(pid);
    if (!p) return false;
    return (p.connections || 0) > 0 || (now - (p.lastSeen || 0)) < 8000;
  };
  const roomList = [];
  rooms.forEach(room => {
    roomList.push({
      id: room.id,
      phase: room.phase,
      qIndex: room.qIndex,
      total: room.questions.length,
      players: room.players.map((pid, seat) => ({
        seat, name: pname(pid),
        online: isOnline(pid),
        answered: !!room.answers[pid]
      })),
      tags: room.questions.map(q => q.tag || ''),
      remainingMs: room.phase === 'question' ? Math.max(0, CONFIG.perQuestionMs - (now - room.questionAt)) : 0,
      ageMs: now - room.createdAt
    });
  });
  roomList.sort((a, b) => a.id - b.id);
  return {
    now,
    online: Array.from(players.values()).filter(p => isOnline(p.id)).length,
    totalPlayers: players.size,
    pool: waiting.map(id => {
      const p = players.get(id);
      return { name: p.name, waitMs: now - p.joinedAt, online: isOnline(id) };
    }),
    rooms: roomList,
    bank: {
      count: bank.questions.length,
      rawCount: bank.rawCount,
      placeholder: !!(bank.meta && bank.meta.placeholder),
      title: (bank.meta && bank.meta.title) || '未命名题库',
      problems: bank.problems,
      loadedAt: bank.loadedAt
    },
    config: {
      questionsPerRound: CONFIG.questionsPerRound,
      perQuestionMs: CONFIG.perQuestionMs,
      maxRooms: CONFIG.maxRooms,
      roomSize: CONFIG.roomSize,
      totalPrizeHint: ''
    },
    records: records.slice(-8).reverse().map(r => ({
      roomId: r.roomId,
      at: r.at,
      rows: r.rows.map(x => ({ rank: x.rank, name: x.name, correct: x.correct, ms: x.ms }))
    }))
  };
}

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch (e) { return notFound(res); }
  const pathname = decodeURIComponent(url.pathname);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'content-type, x-admin-code',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
    });
    return res.end();
  }

  /* ---- 学生端 ---- */
  if (pathname === '/api/join' && req.method === 'POST') {
    return readBody(req, body => {
      if (!body) return json(res, 400, { ok: false, err: '请求格式错误' });
      json(res, 200, handleJoin(body));
    });
  }

  if (pathname === '/api/events' && req.method === 'GET') {
    const pid = url.searchParams.get('pid') || '';
    const token = url.searchParams.get('token') || '';
    const p = players.get(pid);
    if (!p || p.token !== token) return json(res, 401, { ok: false, err: '会话失效' });

    sseHead(res);
    p.connections = (p.connections || 0) + 1;
    p.lastSeen = Date.now();
    p.log = [];
    p.seq = 0;
    if (!clients.has(pid)) clients.set(pid, new Set());
    clients.get(pid).add(res);

    sendSnapshot(pid);

    const cleanup = () => {
      p.connections = Math.max(0, (p.connections || 1) - 1);
      p.lastSeen = Date.now();
      const set = clients.get(pid);
      if (set) { set.delete(res); if (!set.size) clients.delete(pid); }
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
    return;
  }

  if (pathname === '/api/answer' && req.method === 'POST') {
    return readBody(req, body => {
      if (!body) return json(res, 400, { ok: false, err: '请求格式错误' });
      const p = players.get(String(body.pid || ''));
      if (!p || p.token !== String(body.token || '')) return json(res, 401, { ok: false, err: '会话失效' });
      p.lastSeen = Date.now();
      json(res, 200, handleAnswer(p, body));
    });
  }

  /* SSE 被代理缓冲时的兜底：短轮询 */
  if (pathname === '/api/poll' && req.method === 'GET') {
    const pid = url.searchParams.get('pid') || '';
    const token = url.searchParams.get('token') || '';
    const p = players.get(pid);
    if (!p || p.token !== token) return json(res, 401, { ok: false, err: '会话失效' });
    p.lastSeen = Date.now();

    let since = Number(url.searchParams.get('since') || 0);
    if (!Number.isFinite(since) || since < 0) since = 0;

    const firstSeq = p.log.length ? p.log[0].seq : 0;
    // 首次连接，或落后太多（事件已被裁掉）→ 重新同步一次
    if (since === 0 || (firstSeq && since < firstSeq - 1)) {
      p.log = [];
      p.seq = 0;
      since = 0;
      sendSnapshot(pid);
    }

    return json(res, 200, {
      ok: true,
      events: p.log.filter(e => e.seq > since),
      next: p.seq
    });
  }

  if (pathname === '/api/ping' && req.method === 'POST') {
    return readBody(req, body => {
      const p = body && players.get(String(body.pid || ''));
      if (p) p.lastSeen = Date.now();
      json(res, 200, { ok: true, t: Date.now() });
    });
  }

  /* ---- 管理端 ---- */
  if (pathname === '/api/admin/state' && req.method === 'GET') {
    if (!adminOk(url, req)) return json(res, 403, { ok: false, err: '口令错误' });
    return json(res, 200, adminState());
  }

  if (pathname === '/api/admin/start' && req.method === 'POST') {
    if (!adminOk(url, req)) return json(res, 403, { ok: false, err: '口令错误' });
    return readBody(req, () => {
      const ids = manualPicks();
      if (!ids.length) return json(res, 200, { ok: false, err: '没有候场的人' });
      if (activeRoomCount() >= CONFIG.maxRooms) return json(res, 200, { ok: false, err: '已到并发上限' });
      const room = createRoom(ids);
      json(res, 200, { ok: true, roomId: room.id, count: ids.length });
    });
  }

  /* 临时调整每桌人数（1-6），会写回 config.json */
  if (pathname === '/api/admin/config' && req.method === 'POST') {
    if (!adminOk(url, req)) return json(res, 403, { ok: false, err: '口令错误' });
    return readBody(req, body => {
      if (!body || body.roomSize == null) return json(res, 200, { ok: false, err: '缺少 roomSize' });
      const old = CONFIG.roomSize;
      CONFIG.roomSize = clampRoomSize(body.roomSize);
      saveConfig();
      pool.forEach(id => { const p = players.get(id); if (p) p.poolSig = null; });
      if (old !== CONFIG.roomSize) log('每桌人数：' + old + ' → ' + CONFIG.roomSize);
      json(res, 200, { ok: true, roomSize: CONFIG.roomSize });
    });
  }

  if (pathname === '/api/admin/end' && req.method === 'POST') {
    if (!adminOk(url, req)) return json(res, 403, { ok: false, err: '口令错误' });
    return readBody(req, body => {
      const room = rooms.get(Number(body && body.room));
      if (!room) return json(res, 200, { ok: false, err: '桌子不存在' });
      endRoom(room);
      json(res, 200, { ok: true });
    });
  }

  if (pathname === '/api/admin/reset' && req.method === 'POST') {
    if (!adminOk(url, req)) return json(res, 403, { ok: false, err: '口令错误' });
    return readBody(req, () => {
      rooms.forEach(room => { room.disposed = true; clearTimeout(room.timer); });
      rooms.clear();
      pool.length = 0;
      players.forEach(p => { sendTo(p.id, 'closed', { roomId: null }); });
      players.clear();
      json(res, 200, { ok: true });
      log('已清空全部状态');
    });
  }

  if (pathname === '/api/admin/reload' && req.method === 'POST') {
    if (!adminOk(url, req)) return json(res, 403, { ok: false, err: '口令错误' });
    return readBody(req, () => { loadBank(); json(res, 200, { ok: true, count: bank.questions.length }); });
  }

  if (pathname === '/api/admin/export' && req.method === 'GET') {
    if (!adminOk(url, req)) return json(res, 403, { ok: false, err: '口令错误' });
    let csv = '\ufeff时间,桌号,名次,昵称,答对数,总用时(秒)\n';
    records.forEach(r => {
      r.rows.forEach(x => {
        csv += [new Date(r.at).toLocaleString('zh-CN', { hour12: false }), r.roomId, x.rank,
          '"' + x.name.replace(/"/g, '""') + '"', x.correct, (x.ms / 1000).toFixed(1)].join(',') + '\n';
      });
    });
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="防艾抢答成绩.csv"',
      'Cache-Control': 'no-store'
    });
    return res.end(csv);
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    return json(res, 200, {
      ok: true,
      uptime: Math.round(process.uptime()),
      players: players.size,
      rooms: rooms.size,
      bank: bank.questions.length
    });
  }

  if (pathname === '/api/net' && req.method === 'GET') {
    const proto = req.headers['x-forwarded-proto'] || 'http';
    const host = req.headers['host'] || ('127.0.0.1:' + PORT);
    return json(res, 200, {
      port: PORT,
      addresses: lanAddresses(),
      origin: proto + '://' + host,
      tunnel: tunnelUrl()
    });
  }

  /* ---- 静态文件 ---- */
  if (req.method !== 'GET') return notFound(res);
  serveStatic(res, pathname);
});

/* 心跳，防止长连接被中间设备掐断 */
setInterval(() => {
  clients.forEach(set => {
    set.forEach(res => { try { res.write(': ping\n\n'); } catch (e) { /* ignore */ } });
  });
}, 20000);

setInterval(tick, 400);

/* 定期清理长时间无连接的记录，避免内存增长 */
setInterval(() => {
  const now = Date.now();
  players.forEach((p, id) => {
    if (p.connections > 0) return;
    if (now - (p.lastSeen || p.joinedAt) > 10 * 60 * 1000) players.delete(id);
  });
}, 60000);

loadBank();

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.log('');
    console.log('  端口 ' + PORT + ' 被占用：多半是已经启动过一次了。');
    console.log('  请先关掉之前那个黑色窗口，或改 config.json 里的 port。');
    console.log('');
    process.exit(1);
  }
  throw e;
});

server.listen(PORT, '0.0.0.0', () => {
  const addrs = lanAddresses();
  const lines = [];
  lines.push('');
  lines.push('  防艾知识抢答 · 服务已启动');
  lines.push('  ------------------------------------------------');
  lines.push('  本机预览：  http://127.0.0.1:' + PORT + '/');
  if (addrs.length) {
    addrs.forEach(a => lines.push('  手机访问：  http://' + a.ip + ':' + PORT + '/   (' + a.iface + ')'));
    lines.push('  工作人员端：http://127.0.0.1:' + PORT + '/admin   口令 ' + CONFIG.adminCode);
  } else {
    lines.push('  未检测到局域网地址（可能跑在云端）：用平台分配的域名访问 /admin');
  }
  lines.push('  题库：      ' + bank.questions.length + ' 题' + (bank.meta.placeholder ? '（占位题库，请替换 data/questions.json）' : ''));
  lines.push('  每桌人数：  ' + CONFIG.roomSize + ' 人（满员自动开局，不满员在后台手动开）');
  lines.push('  ------------------------------------------------');
  lines.push('  手机需与本机处于同一网络；二维码在工作人员端生成。');
  lines.push('');
  console.log(lines.join('\n'));
});
