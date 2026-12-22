// 途虎养车 CK 捕获 (Surge 版, 仅捕获, 不签到、不发请求、不上传)
// 2026-12-22: 微信小程序积分/签到页触发。已知签到凭证 = Authorization + black_box
//   (社区 thyc.js 的 THYCtoken 格式: "Authorization|black_box", 多账号换行分隔)。
// 本脚本宽匹配 *.tuhu.cn (cl-gateway / mkt-gateway 等), 保存:
//   $persistentStore["tuhu_qx_state_v1"] = JSON {
//     authorization, blackBox, cookie, ua, referer,
//     headers: { 形似 token/auth/black/sign/device/channel/version 的请求头 },
//     lastSign: { method, url, body, seenAt },   // 疑似签到/积分请求
//     seenPaths: [ 最近见过的网关路径, 上限 50, 用于排查签到接口名 ],
//     updatedAt }
//   $persistentStore["THYCtoken"] = "authorization|blackBox" (两者齐时, 兼容社区脚本)
// 通知只报状态和路径, 绝不把 token 写进通知。
const KEY = "tuhu_qx_state_v1";
const THYC_KEY = "THYCtoken";
const SIGN_RE = /sign|check[-_]?in|integral|point|score|daily|task/i;
const KEEP_HDR_RE = /token|auth|black|sign|device|channel|version|app|client|uid|user|cookie|referer|content-type/i;
const SKIP_HOST_RE = /^(prism|lighthouse|analytics|persona)\./i; // 埋点/画像, 无凭证

function hdr(h, names) {
  const lower = {};
  for (const k of Object.keys(h || {})) lower[k.toLowerCase()] = String(h[k] == null ? "" : h[k]);
  for (const n of names) if (lower[n]) return lower[n].trim();
  return "";
}
function load() {
  try { const o = JSON.parse($persistentStore.read(KEY) || "{}"); return o && typeof o === "object" ? o : {}; }
  catch (e) { return {}; }
}
function pathOf(url) {
  try { const u = new URL(url); return u.hostname + u.pathname; }
  catch (e) { return String(url || "").split("?")[0]; }
}

try {
  const req = $request || {};
  const url = String(req.url || "");
  const method = String(req.method || "GET").toUpperCase();
  const headers = req.headers || {};
  const host = (url.match(/^https?:\/\/([^\/]+)/i) || [])[1] || "";
  if (!/\.tuhu\.cn$/i.test(host) && host.toLowerCase() !== "tuhu.cn") { $done({}); }
  else {
    const st = load();
    if (!st.headers || typeof st.headers !== "object") st.headers = {};
    if (!Array.isArray(st.seenPaths)) st.seenPaths = [];
    let dirty = false;
    const oldAuth = st.authorization || "";
    const oldSignUrl = (st.lastSign && st.lastSign.url) || "";

    const authorization = hdr(headers, ["authorization"]);
    const blackBox = hdr(headers, ["black_box", "blackbox", "black-box", "black_box_token"]);
    if (authorization && authorization !== st.authorization) { st.authorization = authorization; dirty = true; }
    if (blackBox && blackBox !== st.blackBox) { st.blackBox = blackBox; dirty = true; }

    const cookie = hdr(headers, ["cookie"]);
    if (cookie && cookie !== st.cookie) { st.cookie = cookie; dirty = true; }
    const ua = hdr(headers, ["user-agent"]);
    if (ua && ua !== st.ua) { st.ua = ua; dirty = true; }
    const referer = hdr(headers, ["referer"]);
    if (referer && referer !== st.referer) { st.referer = referer; dirty = true; }

    for (const k of Object.keys(headers)) {
      if (!KEEP_HDR_RE.test(k)) continue;
      const v = String(headers[k] == null ? "" : headers[k]).trim();
      if (v && st.headers[k] !== v) { st.headers[k] = v; dirty = true; }
    }

    const p = pathOf(url);
    if (!SKIP_HOST_RE.test(host) && st.seenPaths.indexOf(p) < 0) {
      st.seenPaths.push(p);
      if (st.seenPaths.length > 50) st.seenPaths = st.seenPaths.slice(-50);
      dirty = true;
    }

    const isSign = SIGN_RE.test(url);
    if (isSign) {
      const body = typeof req.body === "string" ? req.body.slice(0, 4096) : "";
      if (url !== oldSignUrl || body !== ((st.lastSign && st.lastSign.body) || "")) {
        st.lastSign = { method, url, body, seenAt: Date.now() };
        dirty = true;
      }
    }

    if (dirty) {
      st.updatedAt = Date.now();
      $persistentStore.write(JSON.stringify(st), KEY);
      if (st.authorization && st.blackBox) {
        $persistentStore.write(st.authorization + "|" + st.blackBox, THYC_KEY);
      }
      if (st.authorization && st.authorization !== oldAuth) {
        $notification.post("途虎养车", oldAuth ? "CK 已更新" : "CK 获取成功",
          "Authorization" + (st.blackBox ? " + black_box" : "（还缺 black_box，进积分页再试）") +
          " 已保存到 Surge 本地 (tuhu_qx_state_v1)");
      }
      if (isSign && url !== oldSignUrl) {
        $notification.post("途虎养车", "疑似签到请求已捕获",
          method + " " + p + "\n截图这条发助手即可，不要发 token");
      }
    }
    $done({});
  }
} catch (e) {
  console.log("[途虎养车 CK捕获] " + (e && e.message || e));
  $done({});
}
