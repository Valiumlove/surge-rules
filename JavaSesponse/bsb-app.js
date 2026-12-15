// 小电视空降助手（App 版）· Surge 脚本 v3（http-response 型）
// 在哔哩哔哩 App 内自动跳过视频内赞助广告等片段。
// 片段数据（按优先级）：
//   1. 空降指挥部 BilibiliSponsorBlock 社区标注（主站 bsb.prts.cc / bsb.mugendaimewtype.com，
//      故障时自动切社区镜像，节点选自 BilibiliSponsorBlock/server_list 目录，2026-12-15 核对）
//   2. 弹幕指路兜底：无社区标注时，读公开弹幕里观众发的「空降 5:30」类指路弹幕，
//      多人指向同一落点（或有「空降成功」/恰饭反应弹幕佐证）才拼成广告段，宁漏跳不乱跳。
// 原理：拦截 PlayViewUnite 的响应，把片段登记为番剧"片头"
//       （clip_info / CLIP_TYPE_OP），并打开播放器原生的跳片头开关
//       （SKIPOPED），由 App 播放器自己完成空降。
// 无标注 / 无可信指路 / 任何异常：$done({}) 原样放行，绝不影响正常播放。

// 前两个是官方主站，后面是社区镜像（双栈、同步官方数据）。只在网络错误/5xx 时依次切换，
// 最多试 4 个节点、每个 2 秒，模块 timeout=10 内必然返回；404=无标注，直接放行不切换。
var BSB_HOSTS = [
  'https://bsb.prts.cc',
  'https://bsb.mugendaimewtype.com',
  'https://bsb.958008.xyz',
  'https://bsb.9612306.xyz'
];
var BSB_MAX_ATTEMPTS = 4;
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

function fetchSegments(bv, cid, duration, startedAt, cb) {
  var key = 'bsb-app:v3:' + bv;
  try {
    var cached = $persistentStore.read(key);
    if (cached) {
      var obj = JSON.parse(cached);
      if (Date.now() - obj.t < (obj.segs.length ? CACHE_TTL : EMPTY_TTL)) {
        cb(obj.segs, obj.src || 'cache'); return;
      }
    }
  } catch (e) {}
  queryBSB(0, bv, function (segs) {
    if (segs.length) {
      try { $persistentStore.write(JSON.stringify({ t: Date.now(), segs: segs, src: 'bsb' }), key); } catch (e) {}
      cb(segs, 'bsb'); return;
    }
    // 无社区标注 -> 弹幕指路兜底。模块 timeout=10s，留足余量：已耗时过久就不再拉弹幕。
    if (!cid || Date.now() - startedAt > 6000) {
      try { $persistentStore.write(JSON.stringify({ t: Date.now(), segs: [], src: 'none' }), key); } catch (e) {}
      cb([], 'none'); return;
    }
    fetchDanmakuSegments(cid, duration, function (dmSegs) {
      try {
        $persistentStore.write(JSON.stringify(
          { t: Date.now(), segs: dmSegs, src: dmSegs.length ? 'danmaku' : 'none' }), key);
      } catch (e) {}
      cb(dmSegs, dmSegs.length ? 'danmaku' : 'none');
    });
  });
}

function queryBSB(idx, bv, cb) {
  if (idx >= BSB_HOSTS.length || idx >= BSB_MAX_ATTEMPTS) { cb([]); return; }
  var api = BSB_HOSTS[idx] + '/api/skipSegments?videoID=' + bv +
    '&categories=' + encodeURIComponent(JSON.stringify(BSB_CATEGORIES));
  $httpClient.get({ url: api, timeout: 2, headers: { 'User-Agent': 'Surge-BSB-App/3.0' } }, function (err, resp, data) {
    if (!err && resp && resp.status === 404) { cb([]); return; }  // 无标注，不用再问别的节点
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

/* ---------------- 弹幕指路兜底 ----------------
 * 观众在广告开始附近发的「空降 5:30」= 从我这条弹幕的位置跳到 5:30。
 * 单条指路不算数（会有人乱喊）：要么 >=2 个不同观众指向同一落点（±8 秒内），
 * 要么 1 条指路 + 落点附近 >=2 条「空降成功」，要么 1 条指路 + 起点附近
 * >=2 条恰饭反应弹幕。段长限 15 秒~6 分钟，落点不能越过视频结尾。
 */

var DM_MIN_LEN = 15;      // 广告段最短秒数
var DM_MAX_LEN = 360;     // 广告段最长秒数
var DM_CLUSTER_TOL = 8;   // 多人指路落点容差（秒）

function dmNormalize(s) {
  return s.replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
          .replace(/：/g, ':').replace(/\s+/g, '');
}

var CN_NUM = { '零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
function cnToInt(s) {
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  var ten = s.indexOf('十');
  if (ten < 0) return (s.length === 1 && CN_NUM[s] !== undefined) ? CN_NUM[s] : -1;
  var hi = ten === 0 ? 1 : CN_NUM[s.charAt(0)];
  var lo = ten === s.length - 1 ? 0 : CN_NUM[s.charAt(ten + 1)];
  if (hi === undefined || lo === undefined) return -1;
  return hi * 10 + lo;
}

// 从一条弹幕文本里解析指路落点（秒）；不是指路弹幕返回 -1。t = 弹幕自身出现时间。
function dmHintTarget(text, t) {
  var s = dmNormalize(text);
  var m;
  // 向右13下 / 右键13下：网页播放器方向键一次快进 5 秒
  m = s.match(/(?:向右|右键|→)(\d{1,2})下/);
  if (m) return t + parseInt(m[1], 10) * 5;
  // 705工程 / 0705工程：编码写法，7 分 05 秒（本身就是指路黑话，不再要求空降字样）
  m = s.match(/(?:^|[^\d])(\d{3,4})工程/);
  if (m) {
    var digits = m[1];
    var sec = parseInt(digits.slice(-2), 10);
    if (sec < 60) return parseInt(digits.slice(0, -2), 10) * 60 + sec;
    return -1;
  }
  // 其余写法必须带明确的跳过意图，避免把普通报时/高能弹幕当指路
  if (!/(空降|跳过广告|广告结束|正片开始|直接跳|跳到|快进到|进度条君)/.test(s)) return -1;
  if (/(空降成功|成功空降|空降完毕|感谢空降)/.test(s)) return -1;  // 到达确认，不是落点
  // 1:05:30 或 5:30
  m = s.match(/(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)/);
  if (m) return (m[1] ? parseInt(m[1], 10) * 3600 : 0) + parseInt(m[2], 10) * 60 + parseInt(m[3], 10);
  // 5分30秒 / 五分三十秒 / 5分半
  m = s.match(/([\d零一二两三四五六七八九十]{1,3})分(?:([\d零一二两三四五六七八九十]{1,3})秒|半)/);
  if (m) {
    var min = cnToInt(m[1]);
    var sec2 = m[2] !== undefined ? cnToInt(m[2]) : 30;
    if (min >= 0 && sec2 >= 0 && sec2 < 60) return min * 60 + sec2;
    return -1;
  }
  // 空降0530 / 空降530
  m = s.match(/空降(?:到)?(\d{3,4})(?!\d)/);
  if (m) {
    var d2 = m[1], s3 = parseInt(d2.slice(-2), 10);
    if (s3 < 60) return parseInt(d2.slice(0, -2), 10) * 60 + s3;
  }
  return -1;
}

function dmIsArrival(text) {
  return /(空降成功|成功空降|空降完毕|感谢空降指挥部|空降指挥部牛)/.test(dmNormalize(text));
}
function dmIsAdReaction(text) {
  return /(恰饭|广告来了|开始打广告|又打广告|卖货|带货|开始卖|广告时间|恰起来)/.test(dmNormalize(text));
}

// danmaku: [{t, text, uid}] -> 可信广告段 [[start, end], ...]
function dmSegments(danmaku, duration) {
  var hints = [], arrivals = [], reactions = [], i, d;
  for (i = 0; i < danmaku.length; i++) {
    d = danmaku[i];
    var target = dmHintTarget(d.text, d.t);
    if (target > 0) {
      var len = target - d.t;
      if (len >= DM_MIN_LEN && len <= DM_MAX_LEN && (!duration || target < duration - 3)) {
        hints.push({ start: d.t, target: target, uid: d.uid });
        continue;
      }
    }
    if (dmIsArrival(d.text)) arrivals.push(d);
    else if (dmIsAdReaction(d.text)) reactions.push(d);
  }
  // 按落点聚类
  hints.sort(function (a, b) { return a.target - b.target; });
  var clusters = [];
  for (i = 0; i < hints.length; i++) {
    var c = clusters[clusters.length - 1];
    if (c && hints[i].target - c.targets[c.targets.length - 1] <= DM_CLUSTER_TOL) {
      c.hints.push(hints[i]); c.targets.push(hints[i].target);
    } else {
      clusters.push({ hints: [hints[i]], targets: [hints[i].target] });
    }
  }
  var segs = [];
  for (i = 0; i < clusters.length; i++) {
    var cl = clusters[i];
    var sorted = cl.targets.slice().sort(function (a, b) { return a - b; });
    var end = sorted[Math.floor(sorted.length / 2)];           // 落点取中位数
    var start = Math.min.apply(null, cl.hints.map(function (h) { return h.start; })) - 2;
    if (start < 0) start = 0;
    var uids = {};
    cl.hints.forEach(function (h) { uids[h.uid] = 1; });
    var distinct = Object.keys(uids).length;
    var arrivalUids = {}, reactionUids = {}, j;
    for (j = 0; j < arrivals.length; j++) {
      if (arrivals[j].t >= end - 3 && arrivals[j].t <= end + 12) arrivalUids[arrivals[j].uid] = 1;
    }
    for (j = 0; j < reactions.length; j++) {
      if (reactions[j].t >= start - 8 && reactions[j].t <= start + 25) reactionUids[reactions[j].uid] = 1;
    }
    var trusted = distinct >= 2 ||
      Object.keys(arrivalUids).length >= 2 ||
      Object.keys(reactionUids).length >= 2;
    if (trusted && end - start >= DM_MIN_LEN) segs.push([start, end]);
  }
  // 合并重叠段，最多 4 段
  segs.sort(function (a, b) { return a[0] - b[0]; });
  var merged = [];
  for (i = 0; i < segs.length && merged.length < 4; i++) {
    var last = merged[merged.length - 1];
    if (last && segs[i][0] <= last[1] + 5) last[1] = Math.max(last[1], segs[i][1]);
    else merged.push([segs[i][0], segs[i][1]]);
  }
  return merged;
}

function parseDanmakuXml(xml) {
  var out = [];
  var re = /<d p="([\d.]+),[^"]*,[^"]*,[^"]*,[^"]*,[^"]*,([^",]+),[^"]*">([^<]*)<\/d>/g;
  var m;
  while ((m = re.exec(xml)) !== null) {
    out.push({
      t: parseFloat(m[1]),
      uid: m[2],
      text: m[3].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
                .replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    });
    if (out.length >= 20000) break;
  }
  return out;
}

function fetchDanmakuSegments(cid, duration, cb) {
  var url = 'https://comment.bilibili.com/' + cid + '.xml';
  $httpClient.get({
    url: url, timeout: 3,
    headers: {
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
      'Referer': 'https://www.bilibili.com/'
    }
  }, function (err, resp, data) {
    if (err || !resp || resp.status !== 200 || !data || data.length > 12 * 1024 * 1024) { cb([]); return; }
    try { cb(dmSegments(parseDanmakuXml(data), duration)); }
    catch (e) { console.log('[BSB] 弹幕解析失败: ' + e); cb([]); }
  });
}

/* ---------------- 主流程（http-response） ---------------- */

(function () {
  var startedAt = Date.now();
  var body = $response.body;
  if (!body || !body.length) { $done({}); return; }
  var pb;
  try { pb = unframe(body); } catch (e) { console.log('[BSB] unframe 失败: ' + e); $done({}); return; }

  // 从响应 play_arc（字段 6）里取 aid（子字段 2）、cid（子字段 3）、时长秒（子字段 8）
  var aid = 0, cid = 0, duration = 0;
  try {
    var fields = parseFields(pb);
    for (var i = 0; i < fields.length; i++) {
      if (fields[i].no === 6 && fields[i].wt === 2) {
        var sub = parseFields(fields[i].bytes);
        for (var j = 0; j < sub.length; j++) {
          if (sub[j].wt !== 0) continue;
          if (sub[j].no === 2) aid = sub[j].varint;
          else if (sub[j].no === 3) cid = sub[j].varint;
          else if (sub[j].no === 8) duration = sub[j].varint;
        }
      }
    }
  } catch (e) { console.log('[BSB] 解析响应失败: ' + e); $done({}); return; }
  if (!aid) { console.log('[BSB] 响应里没找到 aid，放行'); $done({}); return; }
  var bv = av2bv(aid);

  fetchSegments(bv, cid, duration, startedAt, function (segs, src) {
    if (!segs || !segs.length) { console.log('[BSB] ' + bv + ' 无标注无指路，放行'); $done({}); return; }
    try {
      var newPb = rewriteReply(pb, segs);
      console.log('[BSB] ' + bv + ' 注入 ' + segs.length + ' 段（来源 ' + src + '）: ' + JSON.stringify(segs));
      $done({ body: frame(newPb) });
    } catch (e) { console.log('[BSB] 改写失败: ' + e); $done({}); }
  });
})();
