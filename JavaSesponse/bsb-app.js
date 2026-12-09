// 小电视空降助手（App 版）· Surge 脚本
// 在哔哩哔哩 App 内自动跳过视频内赞助广告等片段。
// 片段数据：空降指挥部 BilibiliSponsorBlock 社区标注（bsb.prts.cc，镜像 bsb.mugendaimewtype.com）
// 原理：拦截 PlayViewUnite 播放请求，重放拿到真实响应后，把社区标注的片段
//       登记为番剧"片头"（clip_info / CLIP_TYPE_OP），并打开播放器原生的
//       跳片头开关（SKIPOPED），由 App 播放器自己完成空降。
// 无标注 / 任何异常：$done({}) 原样放行，绝不影响正常播放。

var BSB_HOSTS = ['https://bsb.prts.cc', 'https://bsb.mugendaimewtype.com'];
var BSB_CATEGORIES = ['sponsor', 'selfpromo', 'intro', 'outro', 'preview'];
var CACHE_TTL = 6 * 3600 * 1000;      // 有片段的缓存 6 小时
var EMPTY_TTL = 30 * 60 * 1000;       // 无片段的缓存 30 分钟

/* ---------------- protobuf 基础（varint 用 double 运算，值 < 2^53 精确） ---------------- */

function readVarint(buf, pos) {
  var result = 0, shift = 0, i = pos;
  while (i < buf.length) {
    var c = buf[i++];
    result += (c & 0x7f) * Math.pow(2, shift);
    shift += 7;
    if (!(c & 0x80)) break;
  }
  return [result, i];
}

function writeVarint(value) {
  var out = [], v = value;
  do {
    var c = v % 128;
    v = Math.floor(v / 128);
    if (v > 0) c |= 0x80;
    out.push(c);
  } while (v > 0);
  return out;
}

// 把一段 protobuf 切成字段数组，未知字段保留 raw 原字节，重组时逐字节还原
function parseFields(buf) {
  var fields = [], i = 0;
  while (i < buf.length) {
    var start = i, tag;
    var r = readVarint(buf, i); tag = r[0]; i = r[1];
    var no = Math.floor(tag / 8), wt = tag % 8;
    if (no === 0) break;
    if (wt === 0) {
      var v; r = readVarint(buf, i); v = r[0]; i = r[1];
      fields.push({ no: no, wt: wt, raw: buf.slice(start, i), varint: v });
    } else if (wt === 2) {
      var len; r = readVarint(buf, i); len = r[0]; i = r[1];
      var bytes = buf.slice(i, i + len); i += len;
      fields.push({ no: no, wt: wt, raw: buf.slice(start, i), bytes: bytes });
    } else if (wt === 5) {
      fields.push({ no: no, wt: wt, raw: buf.slice(start, i + 4) }); i += 4;
    } else if (wt === 1) {
      fields.push({ no: no, wt: wt, raw: buf.slice(start, i + 8) }); i += 8;
    } else break;
  }
  return fields;
}

function concatBytes(parts) {
  var total = 0, k;
  for (k = 0; k < parts.length; k++) total += parts[k].length;
  var out = new Uint8Array(total), o = 0;
  for (k = 0; k < parts.length; k++) { out.set(parts[k], o); o += parts[k].length; }
  return out;
}

function fieldVarint(no, v) {
  return concatBytes([Uint8Array.from(writeVarint(no * 8)), Uint8Array.from(writeVarint(v))]);
}
function fieldBytes(no, bytes) {
  return concatBytes([Uint8Array.from(writeVarint(no * 8 + 2)), Uint8Array.from(writeVarint(bytes.length)), bytes]);
}
function fieldString(no, s) {
  return fieldBytes(no, new TextEncoder().encode(s));
}

/* ---------------- gRPC 帧 ---------------- */

function unframe(body) {
  if (!body || body.length < 5) throw new Error('body too short');
  var flag = body[0];
  var len = body[1] * 16777216 + body[2] * 65536 + body[3] * 256 + body[4];
  var payload = body.slice(5, 5 + len);
  if (flag === 1) payload = $utils.ungzip(payload);
  return payload;
}

function frame(pb) {
  var out = new Uint8Array(5 + pb.length);
  out[0] = 0;
  out[1] = Math.floor(pb.length / 16777216) % 256;
  out[2] = Math.floor(pb.length / 65536) % 256;
  out[3] = Math.floor(pb.length / 256) % 256;
  out[4] = pb.length % 256;
  out.set(pb, 5);
  return out;
}

/* ---------------- aid -> BV 号（公开算法，无 BigInt 的 hi/lo 实现） ---------------- */

var BV_TABLE = 'FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf';
function av2bv(aid) {
  var tmp = 2251799813685248 + aid; // 2^51 | aid（aid < 2^51）
  var XOR = 23442827791579;
  var hi = Math.floor(tmp / 4294967296), lo = tmp - hi * 4294967296;
  var xhi = Math.floor(XOR / 4294967296), xlo = XOR - xhi * 4294967296;
  hi = (hi ^ xhi) >>> 0; lo = (lo ^ xlo) >>> 0;
  tmp = hi * 4294967296 + lo;
  var chars = ['B', 'V', '1', '0', '0', '0', '0', '0', '0', '0', '0', '0'];
  var idx = 11, t;
  while (tmp > 0) {
    chars[idx] = BV_TABLE[tmp % 58];
    tmp = Math.floor(tmp / 58);
    idx--;
  }
  t = chars[3]; chars[3] = chars[9]; chars[9] = t;
  t = chars[4]; chars[4] = chars[7]; chars[7] = t;
  return chars.join('');
}

/* ---------------- 伪造的番剧外壳（PGCAnyModel） ---------------- */
/* 供体番剧集身份为固定模板值；clip_info 才是真正承载广告段的部分。 */

function buildClipInfo(start, end) {
  return concatBytes([fieldVarint(2, start), fieldVarint(3, end), fieldVarint(4, 1)]); // clip_type=CLIP_TYPE_OP
}

function buildBusiness(clips) {
  var season = concatBytes([fieldVarint(1, 73081), fieldVarint(2, 1), fieldVarint(3, 13), fieldVarint(7, 2)]);
  var ep = concatBytes([
    fieldVarint(1, 1231523), fieldVarint(2, 27730904912), fieldVarint(3, 113740078909891),
    fieldVarint(4, 2), fieldBytes(5, season)
  ]);
  var wp = concatBytes([
    fieldVarint(1, 1231523), fieldString(2, 'OP'), fieldVarint(3, 1),
    fieldVarint(4, 27730904912), fieldVarint(7, 113740078909891)
  ]);
  var parts = clips.slice();
  parts.push(fieldVarint(16, 1));            // vip_status
  parts.push(fieldBytes(18, ep));            // episode_info
  parts.push(fieldBytes(20, fieldBytes(3, wp))); // user_status.watch_progress
  return concatBytes(parts);
}

function buildSupplement(clips) {
  var business = buildBusiness(clips);
  var extConf = fieldVarint(1, 1); // PlayAbilityExtConf.allow_close_subtitle = true
  var pgc = concatBytes([fieldBytes(3, business), fieldBytes(6, extConf)]);
  return concatBytes([
    fieldString(1, 'type.googleapis.com/bilibili.app.playerunite.pgcanymodel.PGCAnyModel'),
    fieldBytes(2, pgc)
  ]);
}

/* ---------------- 响应改写 ---------------- */

function setVideoType(playArcBytes) {
  var fields = parseFields(playArcBytes), out = [], done = false;
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i];
    if (f.no === 1 && f.wt === 0) { out.push(fieldVarint(1, 2)); done = true; } // BizType.PGC
    else out.push(f.raw);
  }
  if (!done) out.unshift(fieldVarint(1, 2));
  return concatBytes(out);
}

function fixArcConfs(confBytes) {
  var fields = parseFields(confBytes), kept = [];
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i];
    if (f.no === 1 && f.wt === 2) {
      var entry = parseFields(f.bytes);
      var key = -1;
      for (var j = 0; j < entry.length; j++) if (entry[j].no === 1 && entry[j].wt === 0) key = entry[j].varint;
      if (key === 33 || key === 31 || key === 32) continue; // 丢弃旧值，下面统一重写
    }
    kept.push(f.raw);
  }
  function confEntry(key, arcConfBytes) {
    return fieldBytes(1, concatBytes([fieldVarint(1, key), fieldBytes(2, arcConfBytes)]));
  }
  kept.push(confEntry(33, fieldVarint(1, 1))); // SKIPOPED: is_support=true（disabled 缺省 false）
  kept.push(confEntry(31, fieldVarint(2, 1))); // FREYAENTER: disabled=true
  kept.push(confEntry(32, fieldVarint(2, 1))); // FREYAFULLENTER: disabled=true
  return concatBytes(kept);
}

function rewriteReply(pbBytes, segments) {
  var clips = [];
  for (var i = 0; i < segments.length; i++) {
    clips.push(fieldBytes(6, buildClipInfo(Math.floor(segments[i][0]), Math.ceil(segments[i][1]))));
  }
  var fields = parseFields(pbBytes), out = [];
  for (var k = 0; k < fields.length; k++) {
    var f = fields[k];
    if (f.no === 5 && f.wt === 2) out.push(fieldBytes(5, buildSupplement(clips)));
    else if (f.no === 6 && f.wt === 2) out.push(fieldBytes(6, setVideoType(f.bytes)));
    else if (f.no === 2 && f.wt === 2) out.push(fieldBytes(2, fixArcConfs(f.bytes)));
    else out.push(f.raw);
  }
  return concatBytes(out);
}

/* ---------------- 空降指挥部数据 ---------------- */

function fetchSegments(bv, cb) {
  var key = 'bsb-app:' + bv;
  try {
    var cached = $persistentStore.read(key);
    if (cached) {
      var obj = JSON.parse(cached);
      if (Date.now() - obj.t < (obj.segs.length ? CACHE_TTL : EMPTY_TTL)) { cb(obj.segs); return; }
    }
  } catch (e) {}
  queryBSB(0, bv, function (segs) {
    try { $persistentStore.write(JSON.stringify({ t: Date.now(), segs: segs }), key); } catch (e) {}
    cb(segs);
  });
}

function queryBSB(idx, bv, cb) {
  if (idx >= BSB_HOSTS.length) { cb([]); return; }
  var api = BSB_HOSTS[idx] + '/api/skipSegments?videoID=' + bv +
    '&categories=' + encodeURIComponent(JSON.stringify(BSB_CATEGORIES));
  $httpClient.get({ url: api, timeout: 5, headers: { 'User-Agent': 'Surge-BSB-App/1.0' } }, function (err, resp, data) {
    if (err || !resp || resp.status !== 200 || !data) { queryBSB(idx + 1, bv, cb); return; }
    var list;
    try { list = JSON.parse(data); } catch (e) { queryBSB(idx + 1, bv, cb); return; }
    var segs = [];
    for (var i = 0; i < (list || []).length; i++) {
      var s = list[i];
      if (s && s.actionType === 'skip' && BSB_CATEGORIES.indexOf(s.category) >= 0 &&
          s.segment && s.segment[1] > s.segment[0]) {
        segs.push([s.segment[0], s.segment[1]]);
      }
    }
    segs.sort(function (a, b) { return a[0] - b[0]; });
    cb(segs);
  });
}

/* ---------------- 主流程 ---------------- */

(function () {
  var url = $request.url, headers = $request.headers, body = $request.body;
  var aid = 0;
  try {
    var reqPb = unframe(body);
    var reqFields = parseFields(reqPb);
    for (var i = 0; i < reqFields.length; i++) {
      if (reqFields[i].no === 1 && reqFields[i].wt === 2) {
        var vf = parseFields(reqFields[i].bytes);
        for (var j = 0; j < vf.length; j++) {
          if (vf[j].no === 1 && vf[j].wt === 0) aid = vf[j].varint;
        }
      }
    }
  } catch (e) { $done({}); return; }
  if (!aid) { $done({}); return; }
  var bv = av2bv(aid);

  var replay = null, segs = null, finished = false;
  function maybeFinish() {
    if (finished || !replay || !segs) return;
    finished = true;
    if (replay.error || !segs.length) { $done({}); return; }
    try {
      var respPb = unframe(replay.body);
      var newPb = rewriteReply(respPb, segs);
      var outHeaders = {};
      for (var k in replay.headers) outHeaders[k] = replay.headers[k];
      delete outHeaders['content-length']; delete outHeaders['Content-Length'];
      delete outHeaders['content-encoding']; delete outHeaders['Content-Encoding'];
      $done({ response: { headers: outHeaders, body: frame(newPb) } });
    } catch (e) { $done({}); }
  }

  $httpClient.post({ url: url, headers: headers, body: body, timeout: 8 }, function (err, resp, data) {
    replay = err ? { error: true } : { headers: resp.headers || {}, body: data };
    maybeFinish();
  });
  fetchSegments(bv, function (s) { segs = s || []; maybeFinish(); });
})();
