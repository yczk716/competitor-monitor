/**
 * md5.js —— 纯前端 MD5（支持 UTF-8 中文）
 *
 * 点点数据的 developer_id 就是公司名的 MD5（utf8），
 * 所以"输入主体名 → 定位开发者页"可以在浏览器里纯计算完成。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md5 = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var K = new Int32Array(64);
  for (var i = 0; i < 64; i++) K[i] = (Math.abs(Math.sin(i + 1)) * 4294967296) | 0;

  var S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return Array.prototype.slice.call(new TextEncoder().encode(str));
    // 兜底：手工 UTF-8 编码
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c >= 0xd800 && c <= 0xdbff) {
        var c2 = str.charCodeAt(++i);
        var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }

  return function md5(input) {
    var bytes = utf8Bytes(String(input));
    var bitLen = bytes.length * 8;

    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (var i = 0; i < 4; i++) bytes.push((bitLen >>> (8 * i)) & 0xff);
    for (var j = 4; j < 8; j++) bytes.push(0);

    var a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;

    for (var off = 0; off < bytes.length; off += 64) {
      var M = new Int32Array(16);
      for (var k = 0; k < 16; k++) {
        M[k] = bytes[off + 4 * k] | (bytes[off + 4 * k + 1] << 8) |
               (bytes[off + 4 * k + 2] << 16) | (bytes[off + 4 * k + 3] << 24);
      }
      var A = a0, B = b0, C = c0, D = d0;
      for (var t = 0; t < 64; t++) {
        var F, g;
        if (t < 16) { F = (B & C) | (~B & D); g = t; }
        else if (t < 32) { F = (D & B) | (~D & C); g = (5 * t + 1) % 16; }
        else if (t < 48) { F = B ^ C ^ D; g = (3 * t + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * t) % 16; }

        var sum = (A + F + K[t] + M[g]) | 0;
        var rot = S[t];
        var next = (B + ((sum << rot) | (sum >>> (32 - rot)))) | 0;
        A = D; D = C; C = B; B = next;
      }
      a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
    }

    function hex(n) {
      var s = '';
      for (var i = 0; i < 4; i++) s += ('0' + ((n >>> (8 * i)) & 0xff).toString(16)).slice(-2);
      return s;
    }
    return hex(a0) + hex(b0) + hex(c0) + hex(d0);
  };
});
