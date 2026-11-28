'use strict';
/*
 * 把 Excel 另存的 CSV 题库转成游戏使用的 data/questions.json
 * 用法：node tools/csv2json.js [输入csv] [输出json]
 * 默认：data/题库.csv  ->  data/questions.json
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const inFile = process.argv[2] || path.join(ROOT, 'data', '题库.csv');
const outFile = process.argv[3] || path.join(ROOT, 'data', 'questions.json');

function parseCsv(text) {
  text = text.replace(/^\ufeff/, '');
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\n') {
      row.push(field); field = '';
      rows.push(row); row = [];
    } else if (ch === '\r') {
      // 忽略
    } else {
      field += ch;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(c => String(c).trim() !== ''));
}

function toIndex(v, n) {
  const s = String(v == null ? '' : v).trim().toUpperCase();
  if (!s) return -1;
  if (/^[A-D]$/.test(s)) return s.charCodeAt(0) - 65;
  const num = Number(s);
  if (Number.isInteger(num)) {
    if (num >= 1 && num <= n) return num - 1; // 1 起
    if (num === 0) return 0;
  }
  return -1;
}

if (!fs.existsSync(inFile)) {
  console.log('找不到题库 CSV：' + inFile);
  console.log('请把 Excel 表格「另存为」→ CSV UTF-8，命名为 题库.csv 放进 data 目录，再运行本脚本。');
  process.exit(1);
}

const text = fs.readFileSync(inFile, 'utf8');
const rows = parseCsv(text);
if (rows.length < 2) {
  console.log('CSV 内容为空或只有表头');
  process.exit(1);
}

const header = rows[0].map(h => String(h).trim());
const col = {
  id: header.findIndex(h => /题号|编号|id/i.test(h)),
  stem: header.findIndex(h => /题干|题目|问题/.test(h)),
  explain: header.findIndex(h => /解析|解释|说明/.test(h)),
  tag: header.findIndex(h => /知识点|分类|标签/.test(h)),
  answer: header.findIndex(h => /正确答案|答案/.test(h))
};
const optCols = ['A', 'B', 'C', 'D'].map(l => header.findIndex(h => h.toUpperCase() === l));

if (col.stem < 0 || col.answer < 0 || optCols[0] < 0) {
  console.log('表头需要包含：题干、A、B（C/D 可选）、正确答案。当前表头：' + header.join(' | '));
  process.exit(1);
}

const questions = [];
const problems = [];
rows.slice(1).forEach((r, i) => {
  const lineNo = i + 2;
  const stem = String(r[col.stem] || '').trim();
  if (!stem) { problems.push('第 ' + lineNo + ' 行：题干为空，已跳过'); return; }
  const options = [];
  for (const c of optCols) {
    if (c < 0) continue;
    const v = String(r[c] == null ? '' : r[c]).trim();
    if (v) options.push(v);
  }
  if (options.length < 2) { problems.push('第 ' + lineNo + ' 行：选项少于 2 个，已跳过'); return; }
  if (options.length > 4) { problems.push('第 ' + lineNo + ' 行：选项超过 4 个，已跳过'); return; }
  const answer = toIndex(r[col.answer], options.length);
  if (answer < 0 || answer >= options.length) {
    problems.push('第 ' + lineNo + ' 行：正确答案「' + r[col.answer] + '」无法识别（请填 A/B/C/D 或 1-' + options.length + '），已跳过');
    return;
  }
  questions.push({
    id: col.id >= 0 && String(r[col.id] || '').trim() ? String(r[col.id]).trim() : 'Q' + (questions.length + 1),
    stem,
    options,
    answer,
    explain: col.explain >= 0 ? String(r[col.explain] || '').trim() : '',
    tag: col.tag >= 0 ? String(r[col.tag] || '').trim() : ''
  });
});

if (!questions.length) {
  console.log('没有解析出任何题目。');
  problems.forEach(p => console.log('  ' + p));
  process.exit(1);
}

const payload = {
  meta: {
    title: path.basename(inFile),
    placeholder: false,
    updated: new Date().toISOString().slice(0, 10)
  },
  questions
};

if (fs.existsSync(outFile)) {
  const backup = outFile.replace(/\.json$/, '') + '.backup-' + Date.now() + '.json';
  fs.copyFileSync(outFile, backup);
  console.log('旧题库已备份：' + path.basename(backup));
}

fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), 'utf8');
console.log('已写入 ' + questions.length + ' 题 -> ' + outFile);
if (problems.length) {
  console.log('有 ' + problems.length + ' 行被跳过：');
  problems.forEach(p => console.log('  ' + p));
}
console.log('回到工作人员端点一下「重载题库」即可生效。');
