// Surge Bridge cron script.
// Polls the bridge Worker outbound, pushes aggregate status only (no single
// request records, no URLs, no secrets in the status payload), executes queued
// commands against Surge's local HTTP API / MCP endpoint, and posts results.
// Config comes from $argument: secret=...&apiKey=...&workerUrl=https://...

var LOCAL_BASE = "http://127.0.0.1:6171";
var RESULTS_KEY = "surge_bridge_results_v1";
var LOCAL_TIMEOUT = 5; // seconds per local API call
var WORKER_TIMEOUT = 8; // seconds per Worker poll
var COMMAND_TIMEOUT = 8; // seconds per queued command
var MAX_ROUNDS = 3;

function parseArgument(arg) {
  var out = {};
  if (!arg) return out;
  if (typeof arg === "object") return arg;
  String(arg).split("&").forEach(function (pair) {
    if (!pair) return;
    var idx = pair.indexOf("=");
    var k = idx >= 0 ? pair.slice(0, idx) : pair;
    var v = idx >= 0 ? pair.slice(idx + 1) : "";
    try { k = decodeURIComponent(k); } catch (e) {}
    try { v = decodeURIComponent(v); } catch (e) {}
    out[k.trim()] = v.trim();
  });
  return out;
}

function isNum(v) { return typeof v === "number" && isFinite(v); }
function asArray(v) { return Array.isArray(v) ? v : null; }
function countOf(v) {
  if (Array.isArray(v)) return v.length;
  if (v && typeof v === "object") return Object.keys(v).length;
  return null;
}
function safeLabel(v) {
  if (typeof v !== "string" || !v) return null;
  var s = v;
  var m = s.match(/^[a-z][a-z0-9+.-]*:\/\/([^\/:?#]+)/i);
  if (m) s = m[1]; // never push full URLs, host only
  return s.slice(0, 80);
}
function topCounts(map, limit) {
  return Object.keys(map)
    .map(function (k) { return { name: k, count: map[k] }; })
    .sort(function (a, b) { return b.count - a.count; })
    .slice(0, limit || 10);
}

function summarizeTraffic(t) {
  if (!t || typeof t !== "object") return null;
  var byPolicy = [];
  var totalIn = 0, totalOut = 0, seen = false;
  var connector = t.connector || t.policies || t.policy || null;
  if (connector && typeof connector === "object") {
    Object.keys(connector).forEach(function (name) {
      var v = connector[name];
      if (!v || typeof v !== "object") return;
      var inn = isNum(v.in) ? v.in : (isNum(v.inBytes) ? v.inBytes : (isNum(v.download) ? v.download : null));
      var out = isNum(v.out) ? v.out : (isNum(v.outBytes) ? v.outBytes : (isNum(v.upload) ? v.upload : null));
      if (inn === null && out === null) return;
      inn = inn || 0; out = out || 0;
      seen = true; totalIn += inn; totalOut += out;
      byPolicy.push({ policy: safeLabel(name), inBytes: inn, outBytes: out, totalBytes: inn + out });
    });
  }
  if (!seen) {
    var inn2 = isNum(t.in) ? t.in : (isNum(t.inBytes) ? t.inBytes : null);
    var out2 = isNum(t.out) ? t.out : (isNum(t.outBytes) ? t.outBytes : null);
    if (inn2 === null && out2 === null) return null;
    totalIn = inn2 || 0; totalOut = out2 || 0;
  }
  byPolicy.sort(function (a, b) { return b.totalBytes - a.totalBytes; });
  return {
    inBytes: totalIn,
    outBytes: totalOut,
    totalBytes: totalIn + totalOut,
    byPolicy: byPolicy.slice(0, 20)
  };
}

function summarizeRules(r) {
  if (!r || typeof r !== "object") return null;
  var list = asArray(r.rules) || asArray(r.list) || asArray(r.items) || null;
  var total = null;
  if (list) total = list.length;
  else if (isNum(r.total)) total = r.total;
  else if (isNum(r.count)) total = r.count;
  if (total === null) return null;
  var sources = {}, types = {}, policies = {};
  if (list) {
    list.forEach(function (rule) {
      if (!rule || typeof rule !== "object") return;
      var src = safeLabel(rule.source || rule.fromModule || rule.module || rule.origin || rule.ruleset || rule.set);
      if (src) sources[src] = (sources[src] || 0) + 1;
      var ty = safeLabel(rule.type || rule.kind);
      if (ty) types[ty] = (types[ty] || 0) + 1;
      var pol = safeLabel(rule.policy || rule.target);
      if (pol) policies[pol] = (policies[pol] || 0) + 1;
    });
  }
  return {
    total: total,
    topSources: topCounts(sources, 10),
    byType: topCounts(types, 15),
    byPolicy: topCounts(policies, 15)
  };
}

function summarizeExternalResources(r) {
  if (!r || typeof r !== "object") return null;
  var list = asArray(r.defines) || asArray(r.resources) || asArray(r.list) || null;
  if (!list) return null;
  var ready = 0, notReady = 0, updating = 0, errors = 0, byType = {};
  list.forEach(function (item) {
    if (!item || typeof item !== "object") return;
    if (item.ready === true) ready++; else notReady++;
    if (item.updating === true) updating++;
    if (item.error) errors++;
    var ty = safeLabel(item.type);
    if (ty) byType[ty] = (byType[ty] || 0) + 1;
  });
  return { total: list.length, ready: ready, notReady: notReady, updating: updating, errors: errors, byType: topCounts(byType, 10) };
}

function summarizeEvents(r) {
  if (!r || typeof r !== "object") return null;
  var list = asArray(r.events) || asArray(r.list) || asArray(r.items) || null;
  if (list) return { count: list.length };
  if (isNum(r.count)) return { count: r.count };
  return null;
}

function httpRequest(method, url, headers, body, timeout, policy) {
  return new Promise(function (resolve) {
    var settled = false;
    function finish(v) { if (!settled) { settled = true; resolve(v); } }
    try {
      var opts = { url: url, headers: headers || {}, timeout: timeout || 5 };
      if (body !== undefined && body !== null) opts.body = body;
      if (policy) opts.policy = policy;
      var fn = method === "POST" ? $httpClient.post : $httpClient.get;
      fn.call($httpClient, opts, function (error, response, data) {
        if (error) return finish({ ok: false, error: String(error).slice(0, 300) });
        var status = response && response.status ? response.status : 0;
        var parsed = null;
        if (typeof data === "string" && data) {
          try { parsed = JSON.parse(data); } catch (e) { parsed = null; }
        }
        finish({ ok: status >= 200 && status < 300, status: status, json: parsed, text: parsed === null && typeof data === "string" ? data.slice(0, 2000) : null });
      });
    } catch (e) {
      finish({ ok: false, error: String(e && e.message || e).slice(0, 300) });
    }
  });
}

var LOCAL_VARIANTS = [
  { base: "http://127.0.0.1:6171", policy: null },
  { base: "http://127.0.0.1:6171", policy: "DIRECT" },
  { base: "http://localhost:6171", policy: null },
  { base: "http://localhost:6171", policy: "DIRECT" }
];
var localVariantIdx = null;
try {
  var savedVariant = $persistentStore.read("surge_bridge_local_variant");
  if (savedVariant !== null && savedVariant !== undefined && savedVariant !== "") localVariantIdx = parseInt(savedVariant, 10);
} catch (e) {}
var localDiag = [];

function localRequest(method, path, apiKey, body, timeout) {
  var order = [];
  if (localVariantIdx !== null && LOCAL_VARIANTS[localVariantIdx]) order.push(localVariantIdx);
  LOCAL_VARIANTS.forEach(function (_, i) { if (order.indexOf(i) < 0) order.push(i); });
  function attempt(n) {
    if (n >= order.length) return Promise.resolve({ ok: false, error: "all local variants failed: " + localDiag.join("; ") });
    var idx = order[n];
    var v = LOCAL_VARIANTS[idx];
    return httpRequest(method, v.base + path,
      { "X-Key": apiKey, "Content-Type": "application/json", "Accept": "application/json" },
      body, timeout || LOCAL_TIMEOUT, v.policy).then(function (r) {
        if (r.error) {
          localDiag.push(idx + ":" + String(r.error).slice(0, 60));
          return attempt(n + 1);
        }
        if (localVariantIdx !== idx) {
          localVariantIdx = idx;
          try { $persistentStore.write(String(idx), "surge_bridge_local_variant"); } catch (e) {}
        }
        return r;
      });
  }
  return attempt(0);
}

function localGet(path, apiKey) {
  return localRequest("GET", path, apiKey, null, LOCAL_TIMEOUT)
    .then(function (r) { return r.ok && r.json !== null ? r.json : null; })
    .catch(function () { return null; });
}

function collectStatus(apiKey) {
  var jobs = {
    outbound: localGet("/v1/outbound", apiKey),
    scripting: localGet("/v1/features/scripting", apiKey),
    rewrite: localGet("/v1/features/rewrite", apiKey),
    mitm: localGet("/v1/features/mitm", apiKey),
    capture: localGet("/v1/features/capture", apiKey),
    traffic: localGet("/v1/traffic", apiKey),
    rules: localGet("/v1/rules", apiKey),
    modules: localGet("/v1/modules", apiKey),
    policies: localGet("/v1/policies", apiKey),
    external: localGet("/v1/external_resources", apiKey),
    events: localGet("/v1/events", apiKey)
  };
  var keys = Object.keys(jobs);
  return Promise.all(keys.map(function (k) { return jobs[k]; })).then(function (vals) {
    var got = {};
    keys.forEach(function (k, i) { got[k] = vals[i]; });
    function feat(v) { return v && typeof v.enabled === "boolean" ? v.enabled : null; }
    var failed = keys.filter(function (k) { return got[k] === null; });
    return {
      collectedAt: Math.floor(Date.now() / 1000),
      outboundMode: got.outbound && typeof got.outbound.mode === "string" ? got.outbound.mode : null,
      features: {
        scripting: feat(got.scripting),
        rewrite: feat(got.rewrite),
        mitm: feat(got.mitm),
        capture: feat(got.capture)
      },
      traffic: summarizeTraffic(got.traffic),
      rules: summarizeRules(got.rules),
      modules: got.modules ? {
        enabled: countOf(got.modules.enabled),
        available: countOf(got.modules.available)
      } : null,
      policyGroups: got.policies ? { count: countOf(got.policies["policy-groups"] || got.policies.policyGroups || got.policies.groups) } : null,
      externalResources: summarizeExternalResources(got.external),
      events: summarizeEvents(got.events),
      failed: failed,
      diag: localDiag.slice(-8)
    };
  }).catch(function () {
    return { collectedAt: Math.floor(Date.now() / 1000), outboundMode: null, features: { scripting: null, rewrite: null, mitm: null, capture: null }, traffic: null, rules: null, modules: null, policyGroups: null, externalResources: null, events: null, failed: ["collect"] };
  });
}

function loadResults() {
  try {
    var raw = $persistentStore.read(RESULTS_KEY);
    var arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}
function saveResults(arr) {
  try { $persistentStore.write(JSON.stringify(arr.slice(-50)), RESULTS_KEY); } catch (e) {}
}

function pollWorker(cfg, status, results) {
  var url = cfg.workerUrl.replace(/\/+$/, "") + "/poll";
  return httpRequest("POST", url,
    { "Authorization": "Bearer " + cfg.secret, "Content-Type": "application/json" },
    JSON.stringify({ status: status, results: results }),
    WORKER_TIMEOUT, null);
}

function executeCommand(cmd, apiKey) {
  var payload = cmd.payload || {};
  var req;
  if (cmd.kind === "mcp") {
    req = localRequest("POST", "/v1/mcp", apiKey, JSON.stringify(payload), COMMAND_TIMEOUT);
  } else if (cmd.kind === "api") {
    var method = String(payload.method || "GET").toUpperCase();
    var path = String(payload.path || "");
    if (path.charAt(0) !== "/") path = "/" + path;
    var body = payload.body !== undefined && payload.body !== null ? JSON.stringify(payload.body) : null;
    req = localRequest(method === "POST" ? "POST" : "GET", path, apiKey, body, COMMAND_TIMEOUT);
  } else {
    return Promise.resolve({ id: cmd.id, ok: false, error: "unknown kind: " + String(cmd.kind) });
  }
  return req.then(function (r) {
    if (r.error) return { id: cmd.id, ok: false, error: r.error };
    var result = r.json !== null ? r.json : r.text;
    // Keep results under the Worker cap; MCP results are capped at 256KB by Surge.
    try {
      if (JSON.stringify(result).length > 450000) {
        return { id: cmd.id, ok: false, error: "result too large, truncated by bridge", status: r.status };
      }
    } catch (e) {}
    return { id: cmd.id, ok: !!r.ok, status: r.status, result: result };
  }).catch(function (e) {
    return { id: cmd.id, ok: false, error: String(e && e.message || e).slice(0, 300) };
  });
}

function main() {
  var cfg = parseArgument(typeof $argument !== "undefined" ? $argument : "");
  if (!cfg.secret || !cfg.apiKey || !cfg.workerUrl) {
    console.log("surge-bridge: missing argument config");
    $done();
    return;
  }
  var pendingResults = loadResults();
  collectStatus(cfg.apiKey).then(function (status) {
    var round = 0;
    function step(resultsToSend) {
      round++;
      return pollWorker(cfg, status, resultsToSend).then(function (r) {
        if (r.ok && resultsToSend.length) {
          var sentIds = {};
          resultsToSend.forEach(function (x) { sentIds[x.id] = true; });
          pendingResults = pendingResults.filter(function (x) { return !sentIds[x.id]; });
          saveResults(pendingResults);
        }
        var commands = r.ok && r.json && Array.isArray(r.json.commands) ? r.json.commands : [];
        if (!commands.length || round >= MAX_ROUNDS) return null;
        var chain = Promise.resolve();
        var newResults = [];
        commands.forEach(function (cmd) {
          chain = chain.then(function () {
            return executeCommand(cmd, cfg.apiKey).then(function (res) { newResults.push(res); });
          });
        });
        return chain.then(function () {
          pendingResults = pendingResults.concat(newResults);
          saveResults(pendingResults);
          // Immediately report results so latency is about one poll, not two.
          return step(newResults);
        });
      });
    }
    return step(pendingResults.slice());
  }).then(function () { $done(); }).catch(function () { $done(); });
}

if (typeof $httpClient !== "undefined" && typeof $done !== "undefined") {
  main();
}
if (typeof module !== "undefined" && module.exports) {
  module.exports = { parseArgument: parseArgument, summarizeTraffic: summarizeTraffic, summarizeRules: summarizeRules, summarizeExternalResources: summarizeExternalResources };
}
