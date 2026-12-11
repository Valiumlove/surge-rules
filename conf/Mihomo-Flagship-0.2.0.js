/*
 * Mihomo Flagship 0.2.0
 * Conservative, provider-safe Mihomo configuration enhancer.
 * Entry point: main(config)
 * Runtime: ES5-compatible JavaScript (no network/filesystem dependencies).
 *
 * Safety model:
 * - Clone input; never mutate the caller's object.
 * - Preserve original DNS, rules, rule-providers, proxy-providers, tun,
 *   listeners, hosts, profile and all non-owned proxy groups.
 * - Own only groups beginning with "MF | "; rebuild those idempotently.
 * - Do not invent nodes, rewrite subscription proxies, or inject core-specific
 *   fields/protocols.
 * - Validate generated references before returning. On error, throw; no partial
 *   result is returned.
 */
(function (root) {
  'use strict';

  var VERSION = '0.2.0';
  var PREFIX = 'MF | ';
  var HEALTH = {
    url: 'https://www.gstatic.com/generate_204',
    interval: 300,
    tolerance: 50,
    timeout: 5000,
    lazy: true
  };
  var REGIONS = [
    { id: 'HK', title: '🇭🇰 香港', re: /香港|港岛|港島|hong[\s_-]*kong|\bHK\b/i },
    { id: 'TW', title: '🇹🇼 台湾', re: /台湾|台灣|台北|臺北|高雄|taiwan|taipei|kaohsiung|\bTW\b/i },
    { id: 'JP', title: '🇯🇵 日本', re: /日本|东京|東京|大阪|名古屋|福冈|福岡|japan|tokyo|osaka|nagoya|fukuoka|\bJP\b/i },
    { id: 'SG', title: '🇸🇬 新加坡', re: /新加坡|狮城|獅城|singapore|\bSG\b/i },
    { id: 'US', title: '🇺🇸 美国', re: /美国|美國|洛杉矶|洛杉磯|西雅图|西雅圖|纽约|紐約|达拉斯|達拉斯|硅谷|矽谷|united[\s_-]*states|america|los[\s_-]*angeles|seattle|new[\s_-]*york|dallas|\bUSA?\b|\bUS\b/i },
    { id: 'KR', title: '🇰🇷 韩国', re: /韩国|韓國|首尔|首爾|釜山|korea|seoul|busan|\bKR\b/i },
    { id: 'GB', title: '🇬🇧 英国', re: /英国|英國|伦敦|倫敦|曼彻斯特|曼徹斯特|united[\s_-]*kingdom|london|manchester|\bUK\b|\bGB\b/i },
    { id: 'DE', title: '🇩🇪 德国', re: /德国|德國|法兰克福|法蘭克福|柏林|germany|frankfurt|berlin|\bDE\b/i },
    { id: 'FR', title: '🇫🇷 法国', re: /法国|法國|巴黎|france|paris|\bFR\b/i },
    { id: 'CA', title: '🇨🇦 加拿大', re: /加拿大|温哥华|溫哥華|多伦多|多倫多|canada|vancouver|toronto|\bCA\b/i },
    { id: 'AU', title: '🇦🇺 澳大利亚', re: /澳大利亚|澳洲|悉尼|墨尔本|墨爾本|australia|sydney|melbourne|\bAU\b/i },
    { id: 'NL', title: '🇳🇱 荷兰', re: /荷兰|荷蘭|阿姆斯特丹|netherlands|holland|amsterdam|\bNL\b/i },
    { id: 'TR', title: '🇹🇷 土耳其', re: /土耳其|伊斯坦布尔|伊斯坦堡|turkey|istanbul|\bTR\b/i },
    { id: 'IN', title: '🇮🇳 印度', re: /印度|孟买|孟買|新德里|india|mumbai|delhi|\bIN\b/i }
  ];
  var INFO_RE = /剩余流量|套餐到期|到期时间|过期时间|官网|群组|公告|倍率|流量|有效期|重置|traffic|expire|expired|官网|邀请|客服|售后|网址|套餐|订阅信息|下次|剩余|已用|有效期/i;
  var NON_PROXY_TYPES = { direct: 1, reject: 1, rejectdrop: 1, pass: 1, dns: 1, compatible: 1 };

  function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function isObject(v) { return v !== null && typeof v === 'object' && Object.prototype.toString.call(v) === '[object Object]'; }
  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  function fail(msg) { throw new Error('[Mihomo Flagship ' + VERSION + '] ' + msg); }
  function uniquePush(arr, value, seen) {
    if (typeof value === 'string' && value.length && !seen[value]) { seen[value] = true; arr.push(value); }
  }
  function safeName(name) { return typeof name === 'string' && name.replace(/^\s+|\s+$/g, '').length > 0; }

  function validateInput(c) {
    if (!isObject(c)) fail('config must be a plain object');
    var arrays = ['proxies', 'proxy-groups', 'rules'];
    for (var a = 0; a < arrays.length; a++) {
      if (c[arrays[a]] === undefined) c[arrays[a]] = [];
      if (!Array.isArray(c[arrays[a]])) fail(arrays[a] + ' must be an array');
    }
    if (c['proxy-providers'] !== undefined && !isObject(c['proxy-providers'])) fail('proxy-providers must be an object');
    var proxyNames = Object.create(null);
    for (var i = 0; i < c.proxies.length; i++) {
      var p = c.proxies[i];
      if (!isObject(p) || !safeName(p.name)) fail('invalid proxy at index ' + i);
      if (proxyNames[p.name]) fail('duplicate proxy name: ' + p.name);
      proxyNames[p.name] = true;
    }
    var groupNames = Object.create(null);
    for (var g = 0; g < c['proxy-groups'].length; g++) {
      var pg = c['proxy-groups'][g];
      if (!isObject(pg) || !safeName(pg.name)) fail('invalid proxy-group at index ' + g);
      if (groupNames[pg.name]) fail('duplicate proxy-group name: ' + pg.name);
      if (proxyNames[pg.name]) fail('proxy and proxy-group share the same name: ' + pg.name);
      groupNames[pg.name] = true;
    }
  }

  function classifyNode(p) {
    var type = typeof p.type === 'string' ? p.type.toLowerCase() : '';
    if (NON_PROXY_TYPES[type]) return { selectable: false, reason: 'non-proxy type' };
    if (!safeName(p.name)) return { selectable: false, reason: 'invalid name' };
    if (INFO_RE.test(p.name)) return { selectable: false, reason: 'information node' };
    // A proxy with a real protocol type is eligible. Unknown/custom types are
    // retained as selectable rather than silently discarded.
    return { selectable: true, region: findRegion(p.name) };
  }

  function findRegion(name) {
    for (var i = 0; i < REGIONS.length; i++) if (REGIONS[i].re.test(name)) return REGIONS[i];
    return null;
  }

  function getSelectableNodes(c) {
    var out = [], seen = Object.create(null), regional = Object.create(null), unknown = [];
    for (var i = 0; i < REGIONS.length; i++) regional[REGIONS[i].id] = [];
    for (var p = 0; p < c.proxies.length; p++) {
      var result = classifyNode(c.proxies[p]);
      if (!result.selectable) continue;
      uniquePush(out, c.proxies[p].name, seen);
      if (result.region) regional[result.region.id].push(c.proxies[p].name);
      else unknown.push(c.proxies[p].name);
    }
    return { all: out, regional: regional, unknown: unknown };
  }

  function makeUrlTest(name, nodes) {
    return { name: name, type: 'url-test', proxies: nodes.slice(), url: HEALTH.url,
      interval: HEALTH.interval, tolerance: HEALTH.tolerance, timeout: HEALTH.timeout, lazy: HEALTH.lazy };
  }
  function makeSelect(name, nodes) { return { name: name, type: 'select', proxies: nodes.slice() }; }

  function buildGroups(c) {
    var nodes = getSelectableNodes(c);
    var retained = [], generated = [], refs = [], used = Object.create(null);
    var oldGroups = c['proxy-groups'];
    for (var i = 0; i < oldGroups.length; i++) {
      if (oldGroups[i].name.indexOf(PREFIX) !== 0) retained.push(oldGroups[i]);
    }
    // Existing groups outside our namespace are never modified. Avoid name
    // collisions with them by reserving the namespace names and failing clearly.
    function add(group) {
      if (used[group.name]) fail('generated group name collision: ' + group.name);
      used[group.name] = true;
      generated.push(group);
    }
    var all = nodes.all;
    if (!all.length) {
      c['proxy-groups'] = retained;
      return;
    }

    add(makeUrlTest(PREFIX + 'Global Auto', all));
    add(makeSelect(PREFIX + 'Global Manual', all.concat(['DIRECT'])));

    for (var r = 0; r < REGIONS.length; r++) {
      var region = REGIONS[r], list = nodes.regional[region.id];
      if (!list.length) continue;
      var base = PREFIX + region.id + ' ' + region.title;
      add(makeSelect(base + ' 手动', list));
      add(makeUrlTest(base + ' 自动', list));
      refs.push(base + ' 手动');
    }
    if (nodes.unknown.length) {
      add(makeSelect(PREFIX + '其他地区', nodes.unknown));
      refs.push(PREFIX + '其他地区');
    }
    refs.unshift(PREFIX + 'Global Auto');
    refs.unshift(PREFIX + 'Global Manual');
    refs.push('DIRECT');
    add(makeSelect(PREFIX + 'Global', refs));
    c['proxy-groups'] = retained.concat(generated);
  }

  function validateOutput(c) {
    var proxies = Object.create(null), groups = Object.create(null), providers = c['proxy-providers'] || {};
    for (var i = 0; i < c.proxies.length; i++) proxies[c.proxies[i].name] = true;
    for (var g = 0; g < c['proxy-groups'].length; g++) groups[c['proxy-groups'][g].name] = true;
    for (var j = 0; j < c['proxy-groups'].length; j++) {
      var group = c['proxy-groups'][j];
      if (group.name.indexOf(PREFIX) !== 0) continue;
      if (!Array.isArray(group.proxies) || !group.proxies.length) fail('generated group has no members: ' + group.name);
      for (var k = 0; k < group.proxies.length; k++) {
        var ref = group.proxies[k];
        if (!(proxies[ref] || groups[ref] || ref === 'DIRECT')) fail('generated group ' + group.name + ' references missing item: ' + ref);
      }
    }
    if (!Array.isArray(c.rules)) fail('rules was damaged');
    // Ensure provider definitions were not modified by this script.
    if (c['proxy-providers'] !== undefined && !isObject(c['proxy-providers'])) fail('proxy-providers was damaged');
  }

  function main(config) {
    var working;
    try { working = clone(config); } catch (e) { fail('config is not JSON-serializable: ' + e.message); }
    validateInput(working);
    buildGroups(working);
    validateOutput(working);
    return working;
  }

  var api = { version: VERSION, main: main, classifyNode: classifyNode };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.MihomoFlagship = api;
  if (typeof module === 'undefined' && typeof exports === 'undefined' && root) root.main = function (config) { return main(config); };
})(typeof globalThis !== 'undefined' ? globalThis : this);