/*
  宝宝的童话书 · 后台（server.js）
  Node.js 18 及以上，零依赖。把它和「宝宝的童话书.html」放在同一个文件夹，运行：

      node server.js

  然后用手机打开 http://服务器地址:8787 ，页面会自动连上后台。
  Key 都放在后台，页面里什么都不用填，适合公开给别人用。

  配置（环境变量，也可以写在同文件夹的 .env 文件里，一行一个 KEY=VALUE）
    ARK_API_KEY           火山方舟 API Key：看图写故事 + 画背景（必填）
    STORY_MODEL           看图写故事的模型，默认 doubao-seed-2-0-lite-260215
    IMAGE_MODEL           画背景的模型，默认 doubao-seedream-5-0-260128；填 off 关闭
    SPEECH_API_KEY        豆包语音（新版控制台）的 API Key：朗读 + 听宝宝说话
    SPEECH_APP_ID         或者用旧版控制台的 APP ID
    SPEECH_ACCESS_TOKEN   和 Access Token
    TTS_SPEAKER           默认朗读音色，默认 zh_female_xiaoxue_uranus_bigtts（儿童绘本 2.0）
    ACCESS_CODE           访问口令（可选）。公开部署建议设置，防止别人刷你的额度
    ALLOW_ORIGIN          允许哪些网页跨域调用，默认 *；多个用英文逗号隔开
    RATE_LIMIT            每个 IP 每分钟最多调用几次，默认 40
    PORT                  端口，默认 8787

  开源免费 · DEVELOPED by @赛博老爸
*/
'use strict';
var http = require('http');
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');

function trim(s) { return String(s || '').trim(); }
function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach(function (line) {
    var m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] != null) return;
    var v = m[2].replace(/^['"]|['"]$/g, '');
    process.env[m[1]] = v;
  });
}
loadDotEnv(path.join(__dirname, '.env'));

var E = process.env;
var CFG = {
  port: parseInt(E.PORT || '8787', 10),
  arkBase: trim(E.ARK_BASE || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/+$/, ''),
  speechBase: trim(E.SPEECH_BASE || 'https://openspeech.bytedance.com').replace(/\/+$/, ''),
  arkKey: trim(E.ARK_API_KEY),
  storyModel: trim(E.STORY_MODEL) || 'doubao-seed-2-0-lite-260215',
  imageModel: trim(E.IMAGE_MODEL) || 'doubao-seedream-5-0-260128',
  spKey: trim(E.SPEECH_API_KEY),
  spAppId: trim(E.SPEECH_APP_ID),
  spToken: trim(E.SPEECH_ACCESS_TOKEN),
  speaker: trim(E.TTS_SPEAKER) || 'zh_female_xiaoxue_uranus_bigtts',
  code: trim(E.ACCESS_CODE),
  origins: trim(E.ALLOW_ORIGIN || '*').split(',').map(trim).filter(Boolean),
  rate: parseInt(E.RATE_LIMIT || '40', 10)
};
var FEAT = {
  chat: !!CFG.arkKey,
  image: !!CFG.arkKey && CFG.imageModel !== 'off',
  speech: !!(CFG.spKey || (CFG.spAppId && CFG.spToken))
};

if (typeof fetch !== 'function') { console.error('需要 Node.js 18 或更新的版本（当前 ' + process.version + '）'); process.exit(1); }

/* ---------- 页面 ---------- */
function findHtml() {
  var names = ['index.html', '宝宝的童话书.html'];
  for (var i = 0; i < names.length; i++) { var f = path.join(__dirname, names[i]); if (fs.existsSync(f)) return f; }
  var any = fs.readdirSync(__dirname).filter(function (n) { return /\.html$/i.test(n); })[0];
  return any ? path.join(__dirname, any) : null;
}

/* ---------- 小工具 ---------- */
function corsHeaders(req) {
  var origin = req.headers.origin || '', allow = '';
  if (CFG.origins.indexOf('*') >= 0) allow = '*';
  else if (CFG.origins.indexOf(origin) >= 0) allow = origin;
  var h = {'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-Access-Code', 'Access-Control-Max-Age': '600'};
  if (allow) h['Access-Control-Allow-Origin'] = allow;
  if (allow && allow !== '*') h.Vary = 'Origin';
  return h;
}
function send(req, res, status, body, type) {
  var h = corsHeaders(req), buf;
  if (Buffer.isBuffer(body)) { buf = body; h['Content-Type'] = type || 'application/octet-stream'; }
  else if (typeof body === 'string') { buf = Buffer.from(body, 'utf8'); h['Content-Type'] = type || 'text/plain; charset=utf-8'; }
  else { buf = Buffer.from(JSON.stringify(body), 'utf8'); h['Content-Type'] = 'application/json; charset=utf-8'; }
  h['Content-Length'] = buf.length; h['Cache-Control'] = 'no-store';
  res.writeHead(status, h); res.end(buf);
}
function fail(req, res, status, msg) { send(req, res, status, {error: {message: msg}}); }
function readBody(req, limit) {
  return new Promise(function (resolve, reject) {
    var size = 0, chunks = [];
    req.on('data', function (c) { size += c.length; if (size > limit) { reject(new Error('内容太大了')); req.destroy(); return; } chunks.push(c); });
    req.on('end', function () { resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}
function readJSON(req, limit) { return readBody(req, limit).then(function (b) { try { return JSON.parse(b.toString('utf8') || '{}'); } catch (e) { throw new Error('请求格式不对'); } }); }
function clientIp(req) { return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(); }
function codeOk(req) {
  if (!CFG.code) return true;
  var got = String(req.headers['x-access-code'] || ''), a = Buffer.from(got), b = Buffer.from(CFG.code);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
var HITS = {};
function rateOk(req) {
  var ip = clientIp(req), now = Date.now(), h = HITS[ip];
  if (!h || now - h.t > 60000) { HITS[ip] = {t: now, n: 1}; return true; }
  h.n++; return h.n <= CFG.rate;
}
setInterval(function () { var now = Date.now(); Object.keys(HITS).forEach(function (k) { if (now - HITS[k].t > 120000) delete HITS[k]; }); }, 60000).unref();
function timeout(ms) { return typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined; }

/* ---------- 豆包：火山方舟 ---------- */
function ark(pathname, payload, ms) {
  return fetch(CFG.arkBase + pathname, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + CFG.arkKey}, body: JSON.stringify(payload), signal: timeout(ms)})
    .then(function (r) { return r.text().then(function (t) { return {status: r.status, text: t}; }); });
}

/* ---------- 豆包：语音 ---------- */
function speechHeaders(resource, appHeader) {
  var h = {'Content-Type': 'application/json', 'X-Api-Resource-Id': resource, 'X-Api-Request-Id': crypto.randomUUID()};
  if (CFG.spKey) h['X-Api-Key'] = CFG.spKey;
  else { h[appHeader] = CFG.spAppId; h['X-Api-Access-Key'] = CFG.spToken; }
  return h;
}
function jsonObjects(t) {
  var out = [], depth = 0, start = -1, inStr = false, esc = false;
  for (var i = 0; i < t.length; i++) {
    var ch = t.charAt(i);
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') { if (depth === 0) start = i; depth++; }
    else if (ch === '}') { depth--; if (depth === 0 && start >= 0) { try { out.push(JSON.parse(t.slice(start, i + 1))); } catch (e) {} start = -1; } }
  }
  return out;
}
function ttsResource(speaker, wanted) {
  if (wanted && /^[a-z0-9.\-]{3,40}$/.test(wanted)) return wanted;
  if (/^S_/.test(speaker)) return 'seed-icl-2.0';
  if (/uranus/.test(speaker)) return 'seed-tts-2.0';
  return 'seed-tts-1.0';
}

/* ---------- 路由 ---------- */
function handleApi(req, res, route) {
  if (!codeOk(req)) return fail(req, res, 403, '访问口令不对');
  if (!rateOk(req)) return fail(req, res, 429, '太频繁了，休息一分钟再试');

  if (route === '/api/chat') {
    if (!FEAT.chat) return fail(req, res, 503, '后台还没配置 ARK_API_KEY');
    return readJSON(req, 12 * 1024 * 1024).then(function (body) {
      if (!Array.isArray(body.messages) || !body.messages.length || body.messages.length > 6) throw new Error('请求格式不对');
      return ark('/chat/completions', {model: CFG.storyModel, messages: body.messages, temperature: 0.85, thinking: {type: 'disabled'}}, 120000);
    }).then(function (r) { send(req, res, r.status, r.text, 'application/json; charset=utf-8'); });
  }

  if (route === '/api/image') {
    if (!FEAT.image) return fail(req, res, 503, '后台没开画背景（需要 ARK_API_KEY，且 IMAGE_MODEL 不是 off）');
    return readJSON(req, 64 * 1024).then(function (body) {
      var prompt = String(body.prompt || '').slice(0, 1200); if (!prompt) throw new Error('缺少画面描述');
      var size = /^\d{3,4}x\d{3,4}$/.test(body.size || '') ? body.size : '2304x1728';
      return ark('/images/generations', {model: CFG.imageModel, prompt: prompt, size: size, response_format: 'b64_json', watermark: body.watermark !== false}, 180000);
    }).then(function (r) { send(req, res, r.status, r.text, 'application/json; charset=utf-8'); });
  }

  if (route === '/api/tts') {
    if (!FEAT.speech) return fail(req, res, 503, '后台还没配置豆包语音');
    return readJSON(req, 64 * 1024).then(function (body) {
      var text = String(body.text || '').slice(0, 600); if (!text) throw new Error('没有要读的字');
      var speaker = /^[A-Za-z0-9_.\-]{2,80}$/.test(body.speaker || '') ? body.speaker : CFG.speaker;
      var speed = Math.max(-50, Math.min(100, parseInt(body.speed, 10) || 0));
      return fetch(CFG.speechBase + '/api/v3/tts/unidirectional', {
        method: 'POST', headers: speechHeaders(ttsResource(speaker, body.resource), 'X-Api-App-Id'), signal: timeout(60000),
        body: JSON.stringify({user: {uid: 'bb-storybook'}, req_params: {text: text, speaker: speaker, audio_params: {format: 'mp3', sample_rate: 24000, speech_rate: speed}}})
      }).then(function (r) { return r.text().then(function (t) { return {status: r.status, text: t}; }); });
    }).then(function (r) {
      var parts = [], err = '';
      jsonObjects(r.text).forEach(function (o) {
        var code = o.code != null ? o.code : (o.header && o.header.code);
        if (o.data && typeof o.data === 'string') parts.push(Buffer.from(o.data, 'base64'));
        else if (code && code !== 0 && code !== 20000000) err = (o.message || (o.header && o.header.message) || '') + '（' + code + '）';
      });
      if (!parts.length) return fail(req, res, 502, '豆包朗读没成功' + (err ? '：' + err : '（' + r.status + '）'));
      send(req, res, 200, Buffer.concat(parts), 'audio/mpeg');
    });
  }

  if (route === '/api/asr') {
    if (!FEAT.speech) return fail(req, res, 503, '后台还没配置豆包语音');
    return readJSON(req, 12 * 1024 * 1024).then(function (body) {
      var audio = String(body.audio || ''); if (audio.length < 100) throw new Error('没有录到声音');
      var h = speechHeaders('volc.bigasr.auc_turbo', 'X-Api-App-Key'); h['X-Api-Sequence'] = '-1';
      return fetch(CFG.speechBase + '/api/v3/auc/bigmodel/recognize/flash', {
        method: 'POST', headers: h, signal: timeout(60000),
        body: JSON.stringify({user: {uid: CFG.spAppId || 'bb-storybook'}, audio: {data: audio}, request: {model_name: 'bigmodel', enable_itn: true, enable_punc: true}})
      }).then(function (r) {
        var code = r.headers.get('x-api-status-code') || '', msg = r.headers.get('x-api-message') || '';
        return r.text().then(function (t) {
          var j = null; try { j = JSON.parse(t); } catch (e) {}
          if (code === '20000003') return send(req, res, 200, {text: ''});
          if ((code && code !== '20000000') || r.status >= 400) return fail(req, res, 502, '豆包没听成功：' + (msg || code || r.status));
          send(req, res, 200, {text: (j && j.result && j.result.text) || ''});
        });
      });
    });
  }

  fail(req, res, 404, '没有这个接口');
}

var server = http.createServer(function (req, res) {
  var url = new URL(req.url, 'http://localhost'), route = url.pathname;
  if (req.method === 'OPTIONS') { res.writeHead(204, corsHeaders(req)); return res.end(); }

  if (req.method === 'GET' && route === '/api/health') {
    var authed = codeOk(req);
    return send(req, res, 200, {ok: true, app: 'bb-storybook', needCode: !!CFG.code, authed: authed,
      chat: authed && FEAT.chat, image: authed && FEAT.image, tts: authed && FEAT.speech, asr: authed && FEAT.speech,
      storyModel: CFG.storyModel, imageModel: FEAT.image ? CFG.imageModel : '', speaker: CFG.speaker});
  }
  if (req.method === 'POST' && route.indexOf('/api/') === 0) {
    var p;
    try { p = handleApi(req, res, route); } catch (e) { return fail(req, res, 500, e.message); }
    if (p && p.catch) p.catch(function (e) {
      var msg = e && e.name === 'TimeoutError' ? '豆包这次有点慢，超时了，再试一次' : (e && e.message) || '后台出错了';
      if (!res.headersSent) fail(req, res, /格式|缺少|没有|太大/.test(msg) ? 400 : 502, msg);
    });
    return;
  }
  if (req.method === 'GET' && (route === '/' || route === '/index.html')) {
    var f = findHtml();
    if (!f) return send(req, res, 404, '没找到页面文件：请把「宝宝的童话书.html」放在 server.js 同一个文件夹');
    return send(req, res, 200, fs.readFileSync(f), 'text/html; charset=utf-8');
  }
  if (route === '/favicon.ico') { res.writeHead(204); return res.end(); }
  fail(req, res, 404, '页面不存在');
});

server.listen(CFG.port, function () {
  console.log('宝宝的童话书 · 后台已启动：http://localhost:' + CFG.port);
  console.log('  看图写故事：' + (FEAT.chat ? '✓ ' + CFG.storyModel : '✗ 没配 ARK_API_KEY'));
  console.log('  画背景：    ' + (FEAT.image ? '✓ ' + CFG.imageModel : '✗ 关闭'));
  console.log('  豆包语音：  ' + (FEAT.speech ? '✓ 朗读 + 听宝宝说话（' + (CFG.spKey ? 'API Key' : 'APP ID + Access Token') + '）' : '✗ 没配，朗读会用手机自带的声音'));
  console.log('  访问口令：  ' + (CFG.code ? '已设置' : '没设置（公开部署建议设置 ACCESS_CODE）'));
});
