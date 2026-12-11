/*
 * Mihomo Flagship 0.3.0 — 合并版
 * clash.yaml 旗舰配置 + 订阅增强脚本合二为一。
 *
 * 用法（Clash Verge / Mihomo Party 等支持 Merge 脚本的客户端）：
 *   把本文件内容粘贴到订阅的「Merge / 扩展脚本」里，入口 main(config)。
 *   脚本保留你订阅里的 proxies 与 proxy-providers（节点不动），
 *   注入旗舰配置的 DNS / TUN / 嗅探 / 策略组 / 规则集 / 分流规则。
 *
 * 策略组采用 include-all + include-all-providers + filter 按地区自动归组，
 * 节点来自 proxies 还是 proxy-providers 都能进组；信息节点（剩余流量、
 * 到期、官网公告等）由 exclude-filter 排除，带「倍率」的正常节点不受影响。
 *
 * 安全：external-controller 的 secret 与 socks5 监听密码为占位符，
 * 请改成你自己的；不要把改好的真实值提交到公开仓库。
 */
(function (root) {
  'use strict';

  var VERSION = '0.3.0';
  var EXCLUDE_INFO = '(?i)剩余|到期|过期|重置|官网|公告|客服|邀请';

  var REGIONS = [
    { name: '🇭🇰 香港节点', filter: '^(?=.*((?i)🇭🇰|香港|(\\b(HK|Hong)\\b))).*$',
      icon: 'https://raw.githubusercontent.com/Valiumlove/lanxu-icons/main/icons/orz3-face/HK.png' },
    { name: '🇺🇸 美国节点', filter: '^(?=.*((?i)🇺🇸|美国|波特兰|达拉斯|俄勒冈|凤凰城|费利蒙|硅谷|拉斯维加斯|洛杉矶|圣何塞|圣克拉拉|西雅图|芝加哥|(\\b(US|United States)\\b))).*$',
      icon: 'https://raw.githubusercontent.com/Valiumlove/lanxu-icons/main/icons/orz3-face/US.png' },
    { name: '🇯🇵 日本节点', filter: '^(?=.*((?i)🇯🇵|日本|川日|东京|大阪|泉日|埼玉|(\\b(JP|Japan)\\b))).*$',
      icon: 'https://raw.githubusercontent.com/Valiumlove/lanxu-icons/main/icons/orz3-face/JP.png' },
    { name: '🇰🇷 韩国节点', filter: '^(?=.*((?i)🇰🇷|韩国|韓|首尔|(\\b(KR|Korea)\\b))).*$',
      icon: 'https://raw.githubusercontent.com/Valiumlove/lanxu-icons/main/icons/orz3-face/KR.png' },
    { name: '🇸🇬 新加坡节点', filter: '^(?=.*((?i)🇸🇬|新加坡|狮|(\\b(SG|Singapore)\\b))).*$',
      icon: 'https://raw.githubusercontent.com/Valiumlove/lanxu-icons/main/icons/orz3-face/SG.png' },
    { name: '🇹🇼 台湾节点', filter: '^(?=.*((?i)🇹🇼|台湾|台灣|台北|新北|桃园|桃園|台中|台南|高雄|彰化|(\\b(TW|Taiwan)\\b))).*$',
      icon: 'https://raw.githubusercontent.com/Valiumlove/lanxu-icons/main/icons/orz3-face/TW.png' }
  ];

  var FILTER_ALL = "^(?=.*((?i)🇭🇰|🇹🇼|🇺🇸|🇯🇵|🇰🇷|🇸🇬|🇬🇧|🇩🇪|🇫🇷|🇨🇦|🇦🇺|🇮🇳|🇷🇺|🇹🇷|🇦🇷|🇧🇷|🇳🇱|🇨🇭|🇸🇪|🇮🇹|🇪🇸|🇵🇹|🇵🇱|🇺🇦|🇹🇭|🇻🇳|🇲🇾|🇮🇩|🇵🇭|🇰🇭|🇲🇲|🇲🇳|🇳🇵|🇵🇰|🇧🇩|🇱🇰|🇰🇿|🇮🇱|🇦🇪|🇸🇦|🇶🇦|🇰🇼|🇪🇬|🇿🇦|🇳🇬|🇰🇪|🇲🇽|🇨🇱|🇨🇴|🇵🇪|🇳🇿|🇮🇪|🇮🇸|🇳🇴|🇩🇰|🇫🇮|🇦🇹|🇧🇪|🇨🇿|🇭🇺|🇷🇴|🇧🇬|🇬🇷|🇱🇹|🇱🇻|🇪🇪|🇨🇳|香港|台湾|台灣|美国|日本|韩国|韓國|新加坡|英国|英國|德国|德國|法国|法國|加拿大|澳大利亚|澳洲|印度|俄罗斯|俄羅斯|土耳其|阿根廷|巴西|荷兰|荷蘭|瑞士|瑞典|意大利|西班牙|葡萄牙|波兰|波蘭|乌克兰|烏克蘭|泰国|泰國|越南|马来西亚|馬來西亞|大马|印尼|印度尼西亚|菲律宾|菲律賓|柬埔寨|缅甸|緬甸|蒙古|尼泊尔|巴基斯坦|孟加拉|斯里兰卡|哈萨克斯坦|以色列|阿联酋|阿聯酋|迪拜|沙特|卡塔尔|卡塔爾|科威特|埃及|南非|尼日利亚|肯尼亚|墨西哥|智利|哥伦比亚|哥倫比亞|秘鲁|秘魯|新西兰|新西蘭|爱尔兰|愛爾蘭|冰岛|冰島|挪威|丹麦|丹麥|芬兰|芬蘭|奥地利|奧地利|比利时|比利時|捷克|匈牙利|罗马尼亚|羅馬尼亞|保加利亚|保加利亞|希腊|希臘|立陶宛|拉脱维亚|拉脫維亞|爱沙尼亚|愛沙尼亞|中国|中國|大陆|大陸|内地|伦敦|倫敦|法兰克福|巴黎|东京|東京|大阪|首尔|首爾|洛杉矶|洛杉磯|纽约|紐約|西雅图|西雅圖|芝加哥|硅谷|多伦多|多倫多|温哥华|溫哥華|悉尼|墨尔本|墨爾本|曼谷|吉隆坡|雅加达|雅加達|马尼拉|馬尼拉|河内|河內|胡志明|莫斯科|伊斯坦布尔|圣保罗|聖保羅|阿姆斯特丹|苏黎世|蘇黎世|斯德哥尔摩|米兰|米蘭|马德里|馬德里|奥克兰|奧克蘭|约翰内斯堡|約翰內斯堡|特拉维夫|(\\b(HK|TW|US|JP|KR|SG|UK|GB|DE|FR|CA|AU|IN|RU|TR|AR|BR|NL|CH|SE|IT|ES|PT|PL|UA|TH|VN|MY|ID|PH|KH|MM|MN|NP|PK|BD|LK|KZ|IL|AE|SA|QA|KW|EG|ZA|NG|KE|MX|CL|CO|PE|NZ|IE|IS|NO|DK|FI|AT|BE|CZ|HU|RO|BG|GR|LT|LV|EE|CN)\\b)|(\\b(Hong Kong|United States|United Kingdom|Germany|France|Canada|Australia|India|Russia|Turkey|Argentina|Brazil|Netherlands|Switzerland|Sweden|Italy|Spain|Portugal|Poland|Ukraine|Thailand|Vietnam|Malaysia|Indonesia|Philippines|Cambodia|Myanmar|Mongolia|Nepal|Pakistan|Bangladesh|Sri Lanka|Kazakhstan|Israel|UAE|Saudi Arabia|Qatar|Kuwait|Egypt|South Africa|Nigeria|Kenya|Mexico|Chile|Colombia|Peru|New Zealand|Ireland|Iceland|Norway|Denmark|Finland|Austria|Belgium|Czech|Hungary|Romania|Bulgaria|Greece|Lithuania|Latvia|Estonia|China|Singapore|Japan|Korea|London|Frankfurt|Paris|Tokyo|Seoul|Toronto|Vancouver|Sydney|Melbourne|Bangkok|Jakarta|Manila|Hanoi|Moscow|Istanbul|Amsterdam|Zurich|Stockholm|Milan|Madrid|Auckland|Dubai)\\b))).*$";

  var REGION_NAMES = REGIONS.map(function (r) { return r.name; }).concat(['🌍 全部节点']);

  function serviceGroup(name, icon, directFirst, regions) {
    var proxies = (regions || REGION_NAMES).slice();
    if (directFirst) proxies.unshift('DIRECT');
    return { name: name, type: 'select', proxies: proxies, icon: icon };
  }

  var ICON = 'https://raw.githubusercontent.com/Valiumlove/lanxu-icons/main/icons/qure-color/';

  function buildGroups() {
    var groups = [
      serviceGroup('Proxy', ICON + 'Proxy.png', false),
      serviceGroup('Apple', ICON + 'Apple.png', true),
      serviceGroup('AIGC', 'https://raw.githubusercontent.com/Valiumlove/lanxu-icons/main/icons/ginibond-forward/Openai.png', false),
      serviceGroup('Telegram', ICON + 'Telegram.png', false),
      serviceGroup('Netflix', ICON + 'Netflix.png', false),
      serviceGroup('Disney+', ICON + 'Disney%2B.png', false),
      serviceGroup('YouTube', ICON + 'YouTube.png', false),
      serviceGroup('Spotify', ICON + 'Spotify.png', false),
      serviceGroup('TikTok', ICON + 'TikTok.png', false),
      serviceGroup('BiliBili', ICON + 'bilibili.png', true, ['🇭🇰 香港节点', '🇹🇼 台湾节点']),
      serviceGroup('GlobalMedia', ICON + 'Media.png', false),
      serviceGroup('Microsoft', ICON + 'Microsoft.png', true),
      serviceGroup('Game', ICON + 'Game.png', false)
    ];
    REGIONS.forEach(function (r) {
      groups.push({
        name: r.name, type: 'fallback',
        'include-all': true, 'include-all-providers': true,
        filter: r.filter, 'exclude-filter': EXCLUDE_INFO,
        url: 'http://cp.cloudflare.com/generate_204',
        interval: 60, lazy: true, timeout: 3000,
        'max-failed-times': 2, 'disable-udp': false, hidden: false,
        icon: r.icon
      });
    });
    groups.push({
      name: '🌍 全部节点', type: 'fallback',
      'include-all': true, 'include-all-providers': true,
      filter: FILTER_ALL, 'exclude-filter': EXCLUDE_INFO,
      url: 'http://cp.cloudflare.com/generate_204',
      interval: 60, lazy: true, timeout: 3000,
      'max-failed-times': 2, 'disable-udp': false, hidden: false,
      icon: ICON + 'Global.png'
    });
    return groups;
  }

  var RULE_BASE = 'https://raw.githubusercontent.com/Valiumlove/MultiClientProxyCore/release/rules/Mihomo/';
  function ruleProvider(url, path) {
    return { type: 'http', behavior: 'classical', format: 'yaml',
      interval: 86400, proxy: 'Proxy', url: url, path: path };
  }
  function mcpc(name, file) {
    return ruleProvider(RULE_BASE + file + '.yaml', './RuleSet/' + name + '.yaml');
  }

  function buildRuleProviders() {
    return {
      AIGC: mcpc('AIGC', 'GlobalAI'),
      Apple: mcpc('Apple', 'Apple'),
      Microsoft: mcpc('Microsoft', 'Microsoft'),
      Telegram: mcpc('Telegram', 'Telegram'),
      Game: mcpc('Game', 'Game'),
      YouTube: mcpc('YouTube', 'YouTube'),
      Netflix: mcpc('Netflix', 'Netflix'),
      'Disney+': mcpc('Disney+', 'Disney'),
      Spotify: mcpc('Spotify', 'Spotify'),
      TikTok: mcpc('TikTok', 'TikTok'),
      BiliBili: mcpc('BiliBili', 'BiliBili'),
      ChinaMedia: mcpc('ChinaMedia', 'ChinaMedia'),
      GlobalMedia: mcpc('GlobalMedia', 'GlobalMedia'),
      Proxy: mcpc('Proxy', 'Global'),
      China: mcpc('China', 'China'),
      LAN: mcpc('LAN', 'Lan'),
      ChinaCIDR: mcpc('ChinaCIDR', 'ChinaIPs')
    };
  }

  var RULES = [
    'RULE-SET,LAN,DIRECT',
    'RULE-SET,AIGC,AIGC',
    'RULE-SET,Apple,Apple',
    'RULE-SET,Microsoft,Microsoft',
    'RULE-SET,Telegram,Telegram',
    'RULE-SET,Game,Game',
    'RULE-SET,YouTube,YouTube',
    'RULE-SET,Netflix,Netflix',
    'RULE-SET,Disney+,Disney+',
    'RULE-SET,Spotify,Spotify',
    'RULE-SET,TikTok,TikTok',
    'RULE-SET,BiliBili,BiliBili',
    'RULE-SET,ChinaMedia,DIRECT',
    'RULE-SET,GlobalMedia,GlobalMedia',
    'RULE-SET,Proxy,Proxy',
    'RULE-SET,China,DIRECT',
    'RULE-SET,ChinaCIDR,DIRECT',
    'GEOIP,CN,DIRECT',
    'MATCH,Proxy'
  ];

  function main(config) {
    if (!config || typeof config !== 'object') throw new Error('[Mihomo Flagship ' + VERSION + '] config must be an object');
    var c = JSON.parse(JSON.stringify(config));

    // 基础
    c.port = 7890;
    c['socks-port'] = 7891;
    c['mixed-port'] = 7892;
    c['redir-port'] = 7893;
    c['tproxy-port'] = 7894;
    c['unified-delay'] = true;
    c['geodata-mode'] = false;
    c['geodata-loader'] = 'standard';
    c['geo-auto-update'] = true;
    c['geo-update-interval'] = 24;
    c['tcp-concurrent'] = true;
    c['find-process-mode'] = 'strict';
    c['global-client-fingerprint'] = 'chrome';
    c['allow-lan'] = true;
    c.mode = 'rule';
    c['log-level'] = 'info';
    c.ipv6 = false;
    c.udp = true;
    c['external-controller'] = '0.0.0.0:9090';
    if (!c.secret) c.secret = '改成你自己的 secret';
    c['geox-url'] = {
      geosite: 'https://raw.githubusercontent.com/Loyalsoldier/v2ray-rules-dat/release/geosite.dat',
      mmdb: 'https://geodata.kelee.one/Country-Masaiki.mmdb',
      asn: 'https://geodata.kelee.one/GeoLite2-ASN-P3TERX.mmdb'
    };
    c.profile = { 'store-selected': true, 'store-fake-ip': true };

    // 嗅探
    c.sniffer = {
      enable: true,
      'force-dns-mapping': true,
      'parse-pure-ip': true,
      'override-destination': true,
      sniff: {
        HTTP: { ports: [80, '8080-8880'], 'override-destination': true },
        TLS: { ports: [443, 8443] },
        QUIC: { ports: [443, 8443] }
      },
      'force-domain': ['+.v2ex.com'],
      'skip-domain': ['+.mijia.com', '+.io.mijia.com']
    };

    // TUN
    c.tun = {
      enable: true, stack: 'mixed',
      'dns-hijack': ['any:53'],
      'auto-route': true,
      'auto-detect-interface': true
    };

    // P2P 下载端口（密码改成你自己的）
    c.listeners = [{
      name: 'socks5-in-1', type: 'socks', port: 10808,
      listen: '0.0.0.0', udp: true,
      users: [{ username: 'p2p', password: '改成你自己的密码' }],
      proxy: 'DIRECT'
    }];

    // DNS
    c.dns = {
      enable: true,
      'prefer-h3': true,
      listen: '0.0.0.0:1053',
      'respect-rules': true,
      ipv6: false,
      'enhanced-mode': 'fake-ip',
      'fake-ip-range': '28.0.0.1/8',
      'fake-ip-filter': ['*.lan', '*.local', '*.msftconnecttest.com',
        '*.msftncsi.com', 'localhost.ptlogin2.qq.com', 'time.*.com',
        'time.*.gov', '+.ntp.org', '+.pool.ntp.org'],
      'default-nameserver': ['223.5.5.5', '119.29.29.29'],
      nameserver: ['https://223.5.5.5/dns-query', 'https://doh.pub/dns-query'],
      'proxy-server-nameserver': ['223.5.5.5', '119.29.29.29'],
      'nameserver-policy': {
        'geosite:cn,private': ['https://223.5.5.5/dns-query', 'https://doh.pub/dns-query'],
        'geosite:geolocation-!cn': ['https://dns.google/dns-query#Proxy', 'https://cloudflare-dns.com/dns-query#Proxy']
      }
    };

    // 节点保留订阅原样（proxies / proxy-providers 不动）；
    // 策略组、规则集、分流规则整体换成旗舰配置。
    c['proxy-groups'] = buildGroups();
    c['rule-providers'] = buildRuleProviders();
    c.rules = RULES.slice();

    return c;
  }

  var api = { version: VERSION, main: main };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.MihomoFlagship = api;
  if (typeof module === 'undefined' && typeof exports === 'undefined' && root) {
    root.main = function (config) { return main(config); };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
