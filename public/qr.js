/*
 * 极简二维码生成器
 * 只支持：Byte 模式（UTF-8）、纠错等级 M、版本 1-10。
 * 足够编码 http://10.x.x.x:8080/ 这类现场地址。
 * 无任何外部依赖，浏览器与 Node 通用。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.QR = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 版本 -> 纠错块结构（等级 M）
  // groups: [ [块数, 每块数据码字数], ... ]
  var EC_M = {
    1: { ec: 10, groups: [[1, 16]] },
    2: { ec: 16, groups: [[1, 28]] },
    3: { ec: 26, groups: [[1, 44]] },
    4: { ec: 18, groups: [[2, 32]] },
    5: { ec: 24, groups: [[2, 43]] },
    6: { ec: 16, groups: [[4, 27]] },
    7: { ec: 18, groups: [[4, 31]] },
    8: { ec: 22, groups: [[2, 38], [2, 39]] },
    9: { ec: 22, groups: [[3, 36], [2, 37]] },
    10: { ec: 26, groups: [[4, 43], [1, 44]] }
  };

  var ALIGN = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
    6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50]
  };

  // ---- GF(256) ----
  var EXP = new Int32Array(512), LOG = new Int32Array(256);
  (function () {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      EXP[i] = x; LOG[x] = i;
      x <<= 1; if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j++) EXP[j] = EXP[j - 255];
  })();

  function mul(a, b) { return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]]; }

  function genPoly(degree) {
    var poly = [1];
    for (var i = 0; i < degree; i++) {
      var next = [];
      for (var j = 0; j < poly.length + 1; j++) next.push(0);
      for (var k = 0; k < poly.length; k++) {
        next[k] ^= poly[k];
        next[k + 1] ^= mul(poly[k], EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecLen) {
    var gen = genPoly(ecLen);
    var res = new Array(ecLen);
    for (var i = 0; i < ecLen; i++) res[i] = 0;
    for (var d = 0; d < data.length; d++) {
      var factor = data[d] ^ res[0];
      res.shift(); res.push(0);
      for (var j = 0; j < ecLen; j++) res[j] ^= mul(gen[j + 1], factor);
    }
    return res;
  }

  function utf8(str) {
    if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(str));
    return Array.from(Buffer.from(str, 'utf8'));
  }

  function dataCapacity(version) {
    var spec = EC_M[version], n = 0;
    for (var i = 0; i < spec.groups.length; i++) n += spec.groups[i][0] * spec.groups[i][1];
    return n;
  }

  function chooseVersion(byteLen) {
    for (var v = 1; v <= 10; v++) {
      var ccBits = v <= 9 ? 8 : 16;
      if (byteLen + 2 + Math.ceil(ccBits / 8) <= dataCapacity(v)) {
        // 精确检查：模式(4bit)+长度(ccBits)+数据，再算终止符
        if (4 + ccBits + byteLen * 8 <= dataCapacity(v) * 8) return v;
      }
    }
    return 0;
  }

  function buildCodewords(bytes, version) {
    var spec = EC_M[version];
    var ccBits = version <= 9 ? 8 : 16;
    var bits = [];
    function put(val, len) {
      for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    }
    put(4, 4);                 // Byte 模式
    put(bytes.length, ccBits);
    for (var i = 0; i < bytes.length; i++) put(bytes[i], 8);

    var capBits = dataCapacity(version) * 8;
    var term = Math.min(4, capBits - bits.length);
    for (var t = 0; t < term; t++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    var data = [];
    for (var b = 0; b < bits.length; b += 8) {
      var v = 0;
      for (var k = 0; k < 8; k++) v = (v << 1) | bits[b + k];
      data.push(v);
    }
    var pad = [0xec, 0x11], p = 0;
    while (data.length < dataCapacity(version)) data.push(pad[p++ % 2]);

    // 分块 + 纠错
    var blocks = [], offset = 0;
    for (var g = 0; g < spec.groups.length; g++) {
      var count = spec.groups[g][0], len = spec.groups[g][1];
      for (var c = 0; c < count; c++) {
        var blk = data.slice(offset, offset + len);
        offset += len;
        blocks.push({ data: blk, ec: rsEncode(blk, spec.ec) });
      }
    }

    // 交错
    var maxLen = 0;
    for (var m = 0; m < blocks.length; m++) maxLen = Math.max(maxLen, blocks[m].data.length);
    var out = [];
    for (var idx = 0; idx < maxLen; idx++)
      for (var bi = 0; bi < blocks.length; bi++)
        if (idx < blocks[bi].data.length) out.push(blocks[bi].data[idx]);
    for (var e = 0; e < spec.ec; e++)
      for (var bj = 0; bj < blocks.length; bj++) out.push(blocks[bj].ec[e]);

    // 转成比特流
    var stream = [];
    for (var o = 0; o < out.length; o++) {
      for (var s = 7; s >= 0; s--) stream.push((out[o] >>> s) & 1);
    }
    return stream;
  }

  function bchFormat(mask) {
    var data = (0 << 3) | mask;         // 纠错等级 M = 00
    var rem = data << 10;
    for (var i = 14; i >= 10; i--) if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
    return ((data << 10) | (rem & 0x3ff)) ^ 0x5412;
  }

  function bchVersion(version) {
    var rem = version << 12;
    for (var i = 17; i >= 12; i--) if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
    return (version << 12) | (rem & 0xfff);
  }

  // 遮罩图案：x=列, y=行
  function maskAt(mask, x, y) {
    switch (mask) {
      case 0: return (x + y) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (x + y) % 3 === 0;
      case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
      case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
      case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
      case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    }
    return false;
  }

  function makeMatrix(version, stream, mask) {
    var size = version * 4 + 17;
    var modules = [], fn = [];
    for (var r = 0; r < size; r++) {
      modules.push(new Array(size).fill(0));
      fn.push(new Array(size).fill(false));
    }
    function setFn(r, c, v) {
      if (r < 0 || c < 0 || r >= size || c >= size) return;
      modules[r][c] = v ? 1 : 0; fn[r][c] = true;
    }

    // 定位图形 + 分隔符
    function finder(r0, c0) {
      for (var r = -1; r <= 7; r++) for (var c = -1; c <= 7; c++) {
        var inner = (r >= 0 && r <= 6 && c >= 0 && c <= 6) &&
          (r === 0 || r === 6 || c === 0 || c === 6 ||
            (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setFn(r0 + r, c0 + c, inner);
      }
    }
    finder(0, 0); finder(0, size - 7); finder(size - 7, 0);

    // 校正图形
    var pos = ALIGN[version] || [];
    for (var a = 0; a < pos.length; a++) for (var b = 0; b < pos.length; b++) {
      var ar = pos[a], ac = pos[b];
      if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) || (ar === size - 7 && ac === 6)) continue;
      for (var dr = -2; dr <= 2; dr++) for (var dc = -2; dc <= 2; dc++) {
        var on = (Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0));
        setFn(ar + dr, ac + dc, on);
      }
    }

    // 定时图形
    for (var t = 8; t < size - 8; t++) {
      var tv = t % 2 === 0 ? 1 : 0;
      setFn(6, t, tv); setFn(t, 6, tv);
    }

    // 预留格式信息区
    for (var i = 0; i < 9; i++) { if (!fn[8][i]) setFn(8, i, 0); }
    for (var i2 = 0; i2 < 9; i2++) { if (!fn[i2][8]) setFn(i2, 8, 0); }
    for (var i3 = 0; i3 < 8; i3++) setFn(8, size - 1 - i3, 0);
    for (var i4 = 0; i4 < 8; i4++) setFn(size - 1 - i4, 8, 0);

    // 版本信息区（v>=7）
    if (version >= 7) {
      for (var v1 = 0; v1 < 6; v1++) for (var v2 = 0; v2 < 3; v2++) {
        setFn(v1, size - 11 + v2, 0);
        setFn(size - 11 + v2, v1, 0);
      }
    }

    // 放置数据（右下角起，之字形）
    var bit = 0, up = true;
    for (var col = size - 1; col >= 1; col -= 2) {
      if (col === 6) col--;
      for (var k = 0; k < size; k++) {
        var row = up ? (size - 1 - k) : k;
        for (var d = 0; d < 2; d++) {
          var cc = col - d;
          if (fn[row][cc]) continue;
          var val = bit < stream.length ? stream[bit++] : 0;
          modules[row][cc] = val;
        }
      }
      up = !up;
    }

    // 应用遮罩（只作用于数据模块）
    for (var r2 = 0; r2 < size; r2++) for (var c2 = 0; c2 < size; c2++) {
      if (!fn[r2][c2] && maskAt(mask, c2, r2)) modules[r2][c2] ^= 1;
    }

    // 绘制格式信息
    var fmt = bchFormat(mask);
    function fbit(n) { return (fmt >>> n) & 1; }
    for (var f = 0; f < 6; f++) setFn(f, 8, fbit(f));      // 列 8，行 0-5：bit 0-5
    setFn(7, 8, fbit(6));                                   // 列 8，行 7：bit 6
    setFn(8, 8, fbit(7));                                   // (8,8)：bit 7
    for (var f2 = 0; f2 < 6; f2++) setFn(8, f2, fbit(14 - f2)); // 行 8，列 0-5：bit 14-9
    setFn(8, 7, fbit(8));                                   // 行 8，列 7：bit 8
    for (var f3 = 0; f3 < 8; f3++) setFn(8, size - 1 - f3, fbit(f3));      // 行 8 右侧：bit 0-7
    for (var f4 = 0; f4 < 8; f4++) setFn(size - 1 - f4, 8, fbit(14 - f4)); // 列 8 下方：bit 14-7
    setFn(size - 8, 8, 1); // 固定暗模块

    // 版本信息（v>=7）
    if (version >= 7) {
      var vi = bchVersion(version);
      for (var q = 0; q < 18; q++) {
        var vbit = (vi >>> q) & 1;
        var aa = size - 11 + (q % 3), bb = Math.floor(q / 3);
        setFn(bb, aa, vbit);
        setFn(aa, bb, vbit);
      }
    }

    return modules;
  }

  function penalty(m) {
    var size = m.length, score = 0, r, c, i, run, dark = 0;

    // 规则 1：连续同色 5 个以上
    for (r = 0; r < size; r++) {
      run = 1;
      for (c = 1; c < size; c++) {
        if (m[r][c] === m[r][c - 1]) run++;
        else { if (run >= 5) score += run - 2; run = 1; }
      }
      if (run >= 5) score += run - 2;
    }
    for (c = 0; c < size; c++) {
      run = 1;
      for (r = 1; r < size; r++) {
        if (m[r][c] === m[r - 1][c]) run++;
        else { if (run >= 5) score += run - 2; run = 1; }
      }
      if (run >= 5) score += run - 2;
    }

    // 规则 2：2x2 同色块
    for (r = 0; r < size - 1; r++) for (c = 0; c < size - 1; c++) {
      var v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) score += 3;
    }

    // 规则 3：1:1:3:1:1 类似定位图形的图案
    var p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    var p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    for (r = 0; r < size; r++) for (c = 0; c < size - 10; c++) {
      var ok1 = true, ok2 = true;
      for (i = 0; i < 11; i++) {
        if (m[r][c + i] !== p1[i]) ok1 = false;
        if (m[r][c + i] !== p2[i]) ok2 = false;
      }
      if (ok1) score += 40;
      if (ok2) score += 40;
    }
    for (c = 0; c < size; c++) for (r = 0; r < size - 10; r++) {
      var q1 = true, q2 = true;
      for (i = 0; i < 11; i++) {
        if (m[r + i][c] !== p1[i]) q1 = false;
        if (m[r + i][c] !== p2[i]) q2 = false;
      }
      if (q1) score += 40;
      if (q2) score += 40;
    }

    // 规则 4：暗模块比例
    for (r = 0; r < size; r++) for (c = 0; c < size; c++) if (m[r][c]) dark++;
    var ratio = dark * 100 / (size * size);
    score += Math.floor(Math.abs(ratio - 50) / 5) * 10;

    return score;
  }

  function make(text, opts) {
    opts = opts || {};
    var bytes = utf8(String(text));
    var version = opts.version || chooseVersion(bytes.length);
    if (!version || !EC_M[version]) throw new Error('内容过长，超出版本 10（M 级）容量');
    var stream = buildCodewords(bytes, version);

    if (typeof opts.mask === 'number') {
      return { size: version * 4 + 17, version: version, mask: opts.mask, modules: makeMatrix(version, stream, opts.mask) };
    }

    var best = null, bestScore = Infinity;
    for (var msk = 0; msk < 8; msk++) {
      var matrix = makeMatrix(version, stream, msk);
      var s = penalty(matrix);
      if (s < bestScore) { bestScore = s; best = { size: matrix.length, version: version, mask: msk, modules: matrix }; }
    }
    return best;
  }

  return { make: make, EC_M: EC_M };
});
