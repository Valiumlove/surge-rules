// 拼多多打卡 CK 捕获 (Surge 版, 仅捕获, 不签到)
// Converted from ZenmoFeiShi/Qx pdddk.js v1.2.0 (2026-12-21) capture mode.
// State key/format identical to upstream QX: pdd_qx_state_v1
// Fields: cookies, apiCookies, etag, token, uid, uin, antiToken, ua,
//         pageUrl, accessFrom, bsPageUrl, lightEncrypt, lightAccessFrom,
//         lightPageSeenAt, updatedAt
const KEY = "pdd_qx_state_v1";
function hdr(h, n) {
  const t = n.toLowerCase();
  for (const k of Object.keys(h || {})) if (k.toLowerCase() === t) return String(h[k] || "");
  return "";
}
function load() {
  try { const o = JSON.parse($persistentStore.read(KEY) || "{}"); return o && typeof o === "object" ? o : {}; }
  catch (e) { return {}; }
}
function parseCookie(s) {
  const m = {};
  String(s || "").split(";").forEach(p => {
    const i = p.indexOf("="); if (i <= 0) return;
    const k = p.slice(0, i).trim(), v = p.slice(i + 1).trim();
    if (k) m[k] = v;
  });
  return m;
}
function merge(dst, src) {
  let c = false;
  for (const k of Object.keys(src || {})) {
    const v = String(src[k] == null ? "" : src[k]);
    if (v && String(dst[k] == null ? "" : dst[k]) !== v) { dst[k] = v; c = true; }
  }
  return c;
}
function parseQuery(url) {
  const out = {}, s = String(url || ""), q = s.indexOf("?");
  if (q < 0) return out;
  let str = s.slice(q + 1); const h = str.indexOf("#");
  if (h >= 0) str = str.slice(0, h);
  str.split("&").forEach(pair => {
    const i = pair.indexOf("="); if (i <= 0) return;
    let v = pair.slice(i + 1);
    try { v = decodeURIComponent(v.replace(/\+/g, "%20")); } catch (e) {}
    out[pair.slice(0, i)] = v;
  });
  return out;
}
try {
  const req = $request || {}, url = String(req.url || ""), headers = req.headers || {};
  const st = load();
  const isApi = /^https?:\/\/api\.pinduoduo\.com\//i.test(url);
  const bucket = isApi ? "apiCookies" : "cookies";
  if (!st[bucket] || typeof st[bucket] !== "object") st[bucket] = {};
  let dirty = false;
  const oldToken = st.token || "";
  const cookieMap = parseCookie(hdr(headers, "cookie"));
  if (Object.keys(cookieMap).length && merge(st[bucket], cookieMap)) dirty = true;
  const etag = hdr(headers, "etag").trim() || cookieMap.ETag || cookieMap.etag || "";
  if (etag && etag !== st.etag) { st.etag = etag; dirty = true; }
  const hdrToken = hdr(headers, "accesstoken").trim();
  const web = st.cookies || {};
  if (hdrToken) {
    if (hdrToken !== oldToken) {
      st.token = hdrToken; st.cookies = st.cookies || {};
      st.cookies.PDDAccessToken = hdrToken; dirty = true;
    }
  } else if (!oldToken && web.PDDAccessToken) { st.token = web.PDDAccessToken; dirty = true; }
  const uidM = url.match(/[?&]pdduid=(\d+)/);
  const uid = (uidM && uidM[1] !== "0" ? uidM[1] : "") ||
              (web.pdd_user_id && web.pdd_user_id !== "0" ? web.pdd_user_id : "");
  if (uid && uid !== "0" && uid !== st.uid) { st.uid = uid; dirty = true; }
  if (web.pdd_user_uin && web.pdd_user_uin !== st.uin) { st.uin = web.pdd_user_uin; dirty = true; }
  const anti = hdr(headers, "anti-token").trim();
  if (anti && anti.length >= 20 && anti !== st.antiToken) { st.antiToken = anti; dirty = true; }
  const ua = hdr(headers, "user-agent").trim();
  if (ua && !isApi && /iPhone|iPad|Android/i.test(ua) && ua !== st.ua) { st.ua = ua; dirty = true; }
  const referer = hdr(headers, "referer").trim();
  if (referer && /xbrand_points_landing|tandy_vase/i.test(referer) && referer !== st.pageUrl) {
    st.pageUrl = referer; dirty = true;
  }
  const uq = parseQuery(url), rq = parseQuery(referer);
  if (uq.access_from && uq.access_from !== st.accessFrom) { st.accessFrom = uq.access_from; dirty = true; }
  if (!isApi && /m\.pinduoduo\.net/i.test(url) && /brand_activity_subsidy\.html/i.test(url) &&
      /[?&]home_rec_goods=/i.test(url) && url !== st.bsPageUrl) { st.bsPageUrl = url; dirty = true; }
  const lightUrl = /(?:[?&]__rp_name=xbrand_special_sale(?:&|$)|xbrand_special_sale\.html)/i.test(url);
  const lightRef = /(?:[?&]__rp_name=xbrand_special_sale(?:&|$)|xbrand_special_sale\.html)/i.test(referer);
  if (lightUrl || lightRef) {
    const enc = (lightUrl && uq.encrypt_access_from) || (lightRef && rq.encrypt_access_from) || "";
    if (enc && enc !== st.lightEncrypt) { st.lightEncrypt = enc; dirty = true; }
    const af = (lightUrl && uq.access_from) || (lightRef && rq.access_from) || "";
    if (af && af !== st.lightAccessFrom) { st.lightAccessFrom = af; dirty = true; }
    const now = Date.now();
    if (!st.lightPageSeenAt || now - st.lightPageSeenAt > 86400000) { st.lightPageSeenAt = now; dirty = true; }
  }
  if (dirty) {
    st.updatedAt = Date.now();
    $persistentStore.write(JSON.stringify(st), KEY);
    if (st.token && st.token !== oldToken) {
      $notification.post("拼多多打卡", oldToken ? "CK 已更新" : "CK 获取成功",
        "登录凭证已保存到 Surge 本地 (pdd_qx_state_v1)");
    }
  }
} catch (e) {
  console.log("[拼多多打卡 CK捕获] " + (e && e.message || e));
}
$done({});
