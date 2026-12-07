/*
  宝宝的童话书 · 后台（server.js）
  Node.js 18 及以上，零依赖。把它和「宝宝的童话书.html」放在同一个文件夹，运行：

      node server.js

  然后用手机打开 http://服务器地址:8787 ，页面会自动连上后台。
  Key 都放在后台，页面里什么都不用填，适合公开给别人用。

  配置（环境变量，也可以写在同文件夹的 .env 文件里，一行一个 KEY=VALUE）
    ARK_API_KEY           火山方舟 API Key：看图写故事 + 朗读 + 画图 + 动画片（必填）
    STORY_MODEL           看图写故事的模型，默认 doubao-seed-2-1-turbo-260628（已关闭深度思考）
    AUDIO_MODEL           朗读的模型，默认 doubao-seed-audio-1-5-261128；填 off 关闭
    IMAGE_MODEL           画背景、补画新角色的模型，默认 doubao-seedream-5-5-261028；填 off 关闭
    VIDEO_MODEL           童话书变动画片的视频模型，默认 doubao-seedance-2-5-260628；填 off 关闭
                          画好的片段会存到旁边的「动画片」文件夹（视频链接 24 小时就失效）
    SPEECH_API_KEY        豆包语音（新版控制台）的 API Key：只用于「听宝宝说话」（可选）
    SPEECH_APP_ID         或者用旧版控制台的 APP ID
    SPEECH_ACCESS_TOKEN   和 Access Token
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
  storyModel: trim(E.STORY_MODEL) || 'doubao-seed-2-1-turbo-260628',
  audioModel: trim(E.AUDIO_MODEL) || 'doubao-seed-audio-1-5-261128',
  imageModel: trim(E.IMAGE_MODEL) || 'doubao-seedream-5-5-261028',
  videoModel: trim(E.VIDEO_MODEL) || 'doubao-seedance-2-5-260628',
  spKey: trim(E.SPEECH_API_KEY),
  spAppId: trim(E.SPEECH_APP_ID),
  spToken: trim(E.SPEECH_ACCESS_TOKEN),
  code: trim(E.ACCESS_CODE),
  origins: trim(E.ALLOW_ORIGIN || '*').split(',').map(trim).filter(Boolean),
  rate: parseInt(E.RATE_LIMIT || '40', 10)
};
var MOVIE_DIR = path.join(__dirname, '动画片');   // 画好的动画片片段存在这里
var FEAT = {
  chat: !!CFG.arkKey,
  image: !!CFG.arkKey && CFG.imageModel !== 'off',
  tts: !!CFG.arkKey && CFG.audioModel !== 'off',
  video: !!CFG.arkKey && CFG.videoModel !== 'off',
  asr: !!(CFG.spKey || (CFG.spAppId && CFG.spToken))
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
  var h = {'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-Access-Code, Range', 'Access-Control-Expose-Headers': 'Content-Range, Content-Length', 'Access-Control-Max-Age': '600'};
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
/* ---------- 豆包朗读：Seed Audio 1.5（火山方舟） ---------- */
// 每种讲故事的声音 = 豆包固定音色，用 speaker:// 指定；页面上录的「自己的声音」会把录音一起发过来
var VOICES = {
  mom:     {speaker: 'zh_female_wenroumama_uranus_bigtts',    tone: '像妈妈哄宝宝一样温柔'},
  dad:     {speaker: 'zh_male_wennuanahu_uranus_bigtts',      tone: '温暖又有耐心'},
  sister:  {speaker: 'zh_female_kailangjiejie_uranus_bigtts', tone: '活泼开朗'},
  grandma: {speaker: 'zh_female_popo_uranus_bigtts',          tone: '慢悠悠的，很慈祥'},
  teacher: {speaker: 'zh_female_xiaoxue_uranus_bigtts',       tone: '像讲绘本一样生动'},
  kid:     {speaker: 'zh_male_naiqimengwa_uranus_bigtts',     tone: '奶声奶气、天真可爱'}
};
var PACE = {'-20': '语速慢一点', '-10': '语速稍慢', '0': '语速自然'};
var TCACHE = new Map(), TPEND = {}, TBYTES = 0, TMAX = 60 * 1024 * 1024;   // 读过的句子放内存里，同一句不重复花钱
var running = 0, queue = [];
function limited(fn) {
  return new Promise(function (ok, no) {
    function go() { running++; fn().then(function (v) { running--; next(); ok(v); }, function (e) { running--; next(); no(e); }); }
    function next() { if (queue.length && running < 3) queue.shift()(); }
    if (running < 3) go(); else queue.push(go);
  });
}
function seedAudio(text, voice, speed, ref, tone) {
  var v = VOICES[voice] || VOICES.mom, refUrl = 'speaker://' + v.speaker, t = v.tone;
  if (voice === 'custom') { refUrl = ref; t = String(tone || '亲切自然').slice(0, 30); }
  var prompt = '安静的室内，没有背景音乐，没有其他声音。@音频1 用给小朋友讲童话故事的语气，' + t + '，' + (PACE[String(speed)] || PACE['-10']) + '，带着笑意，一字不差地读出下面这段话：“' + text + '”';
  var key = crypto.createHash('sha1').update(refUrl + '|' + prompt + '|' + speed).digest('hex');
  if (TCACHE.has(key)) { var hit = TCACHE.get(key); TCACHE.delete(key); TCACHE.set(key, hit); return Promise.resolve(hit); }
  if (TPEND[key]) return TPEND[key];
  function once(tries) {
    return ark('/contents/generations', {model: CFG.audioModel, content: [{type: 'text', text: prompt}, {type: 'audio_url', audio_url: {url: refUrl}, role: 'reference_audio'}],
      output_format: 'mp3', audio_config: {sample_rate: 24000, speech_rate: speed}, watermark: false}, 150000).then(function (r) {
      var j = null; try { j = JSON.parse(r.text); } catch (e) {}
      var a = j && j.content && j.content.audios && j.content.audios[0];
      if (r.status === 429 && tries < 3) return new Promise(function (ok) { setTimeout(ok, 1500 * (tries + 1)); }).then(function () { return once(tries + 1); });
      if (r.status >= 400 || !a || !a.url) throw new Error('豆包朗读没成功：' + ((j && j.error && j.error.message) || r.status));
      // 豆包返回的是 24 小时有效的下载链接，后台把声音下载下来，页面做视频也能用
      return fetch(a.url, {signal: timeout(60000)}).then(function (d) { if (!d.ok) throw new Error('下载豆包声音失败 ' + d.status); return d.arrayBuffer(); }).then(function (ab) { return Buffer.from(ab); });
    });
  }
  TPEND[key] = limited(function () { return once(0); }).then(function (buf) {
    delete TPEND[key]; TCACHE.set(key, buf); TBYTES += buf.length;
    while (TBYTES > TMAX && TCACHE.size) { var k = TCACHE.keys().next().value; TBYTES -= TCACHE.get(k).length; TCACHE.delete(k); }
    return buf;
  }, function (e) { delete TPEND[key]; throw e; });
  return TPEND[key];
}

/* ---------- 路由 ---------- */
function handleApi(req, res, route) {
  if (!codeOk(req)) return fail(req, res, 403, '访问口令不对');
  if (route !== '/api/video/status' && !rateOk(req)) return fail(req, res, 429, '太频繁了，休息一分钟再试');   // 查动画进度很频繁，不算次数

  if (route === '/api/chat') {
    if (!FEAT.chat) return fail(req, res, 503, '后台还没配置 ARK_API_KEY');
    return readJSON(req, 12 * 1024 * 1024).then(function (body) {
      if (!Array.isArray(body.messages) || !body.messages.length || body.messages.length > 6) throw new Error('请求格式不对');
      var req2 = {model: CFG.storyModel, messages: body.messages, temperature: 0.85, thinking: {type: 'disabled'}};
      var mt = parseInt(body.max_tokens, 10); if (mt > 0) req2.max_tokens = Math.min(mt, 16000);   // 动画片的长剧本
      return ark('/chat/completions', req2, 150000);
    }).then(function (r) { send(req, res, r.status, r.text, 'application/json; charset=utf-8'); });
  }

  if (route === '/api/image') {
    if (!FEAT.image) return fail(req, res, 503, '后台没开画图（需要 ARK_API_KEY，且 IMAGE_MODEL 不是 off）');
    return readJSON(req, 12 * 1024 * 1024).then(function (body) {
      var prompt = String(body.prompt || '').slice(0, 2000); if (!prompt) throw new Error('缺少画面描述');
      var size = /^\d{3,4}x\d{3,4}$/.test(body.size || '') ? body.size : '2304x1728';
      var req2 = {model: CFG.imageModel, prompt: prompt, size: size, response_format: 'b64_json', output_format: 'jpeg', watermark: body.watermark !== false};
      // 补画新角色时带上宝宝的画当参考图，照着它的画风画（只收 3MB 以内的 jpeg/png）
      var okImg = function (x) { return typeof x === 'string' && x.length < 3 * 1024 * 1024 && /^data:image\/(jpeg|png);base64,[A-Za-z0-9+\/=]+$/.test(x); };
      if (okImg(body.image)) req2.image = body.image;
      else if (Array.isArray(body.image) && body.image.length <= 4 && body.image.every(okImg)) req2.image = body.image;   // 画分镜：参考定妆照
      return ark('/images/generations', req2, 180000);
    }).then(function (r) { send(req, res, r.status, r.text, 'application/json; charset=utf-8'); });
  }

  if (route === '/api/tts') {
    if (!FEAT.tts) return fail(req, res, 503, '后台没开朗读（需要 ARK_API_KEY，且 AUDIO_MODEL 不是 off）');
    return readJSON(req, 4 * 1024 * 1024).then(function (body) {
      var text = String(body.text || '').replace(/\s+/g, ' ').trim().slice(0, 600); if (!text) throw new Error('没有要读的字');
      var voice = String(body.voice || 'mom'), speed = String(body.speed) === '-20' ? -20 : String(body.speed) === '0' ? 0 : -10, ref = '';
      if (voice === 'custom') {
        ref = typeof body.ref === 'string' && /^data:audio\/(wav|mp3|mpeg);base64,[A-Za-z0-9+\/=]+$/.test(body.ref) ? body.ref : '';
        if (!ref) throw new Error('缺少自己的声音的录音');
      } else if (!VOICES[voice]) voice = 'mom';
      return seedAudio(text, voice, speed, ref, body.tone);
    }).then(function (buf) { send(req, res, 200, buf, 'audio/mpeg'); });
  }

  if (route === '/api/video') {   // 让分镜动起来：分镜图当第一帧交给 Seedance（异步任务）
    if (!FEAT.video) return fail(req, res, 503, '后台没开动画片（需要 ARK_API_KEY，且 VIDEO_MODEL 不是 off）');
    return readJSON(req, 8 * 1024 * 1024).then(function (body) {
      var prompt = String(body.prompt || '').slice(0, 800), img = String(body.image || '');
      if (!prompt || !/^data:image\/(jpeg|png);base64,[A-Za-z0-9+\/=]+$/.test(img) || img.length > 6 * 1024 * 1024) throw new Error('缺少分镜图或动作描述');
      var dur = Math.max(4, Math.min(15, parseInt(body.duration, 10) || 6)), res2 = /^(480p|720p|1080p)$/.test(body.resolution) ? body.resolution : '720p';
      // 首帧模式不传 ratio：画面比例跟着分镜图走
      return ark('/contents/generations/tasks', {model: CFG.videoModel, content: [{type: 'text', text: prompt}, {type: 'image_url', image_url: {url: img}, role: 'first_frame'}],
        duration: dur, resolution: res2, generate_audio: body.audio !== false, watermark: false}, 60000);
    }).then(function (r) { send(req, res, r.status, r.text, 'application/json; charset=utf-8'); });
  }
  if (route === '/api/video/status') {
    if (!FEAT.video) return fail(req, res, 503, '后台没开动画片');
    return readJSON(req, 64 * 1024).then(function (body) {
      var id = String(body.id || ''); if (!/^[\w-]{6,80}$/.test(id)) throw new Error('缺少任务编号');
      return fetch(CFG.arkBase + '/contents/generations/tasks/' + encodeURIComponent(id), {headers: {Authorization: 'Bearer ' + CFG.arkKey}, signal: timeout(30000)})
        .then(function (r) { return r.text().then(function (t) { send(req, res, r.status, t, 'application/json; charset=utf-8'); }); });
    });
  }
  if (route === '/api/keep') {   // 画好的片段只保留 24 小时：下载到后台的「动画片」文件夹，以后一直能看，也能合成整部动画片
    if (!FEAT.video) return fail(req, res, 503, '后台没开动画片');
    return readJSON(req, 64 * 1024).then(function (body) {
      var u; try { u = new URL(String(body.url || '')); } catch (e) { throw new Error('缺少视频地址'); }
      if (u.protocol !== 'https:' || !/(\.volces\.com|\.volccdn\.com|\.bytecdn\.cn|\.byteimg\.com)$/.test(u.hostname)) throw new Error('只能存火山引擎的视频');
      var name = String(body.name || '').replace(/[^\w-]/g, '').slice(0, 80); if (!name) throw new Error('缺少文件名');
      var file = path.join(MOVIE_DIR, name + '.mp4');
      if (fs.existsSync(file)) return send(req, res, 200, {path: '/movie/' + name + '.mp4'});
      return fetch(u.href, {signal: timeout(180000)}).then(function (d) {
        if (!d.ok) throw new Error('下载视频失败 ' + d.status);
        return d.arrayBuffer();
      }).then(function (ab) {
        fs.mkdirSync(MOVIE_DIR, {recursive: true}); fs.writeFileSync(file, Buffer.from(ab));
        send(req, res, 200, {path: '/movie/' + name + '.mp4'});
      });
    });
  }

  if (route === '/api/asr') {
    if (!FEAT.asr) return fail(req, res, 503, '后台还没配置豆包语音识别');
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
      chat: authed && FEAT.chat, image: authed && FEAT.image, tts: authed && FEAT.tts, asr: authed && FEAT.asr, video: authed && FEAT.video, keep: authed && FEAT.video,
      storyModel: CFG.storyModel, audioModel: FEAT.tts ? CFG.audioModel : '', imageModel: FEAT.image ? CFG.imageModel : '', videoModel: FEAT.video ? CFG.videoModel : '', voices: Object.keys(VOICES)});
  }
  if (req.method === 'POST' && route.indexOf('/api/') === 0) {
    var p;
    try { p = handleApi(req, res, route); } catch (e) { return fail(req, res, 500, e.message); }
    if (p && p.catch) p.catch(function (e) {
      var msg = e && e.name === 'TimeoutError' ? '豆包这次有点慢，超时了，再试一次' : (e && e.message) || '后台出错了';
      if (!res.headersSent) fail(req, res, /格式|缺少|没有要|太大/.test(msg) ? 400 : 502, msg);
    });
    return;
  }
  if (req.method === 'GET' && (route === '/' || route === '/index.html')) {
    var f = findHtml();
    if (!f) return send(req, res, 404, '没找到页面文件：请把「宝宝的童话书.html」放在 server.js 同一个文件夹');
    return send(req, res, 200, fs.readFileSync(f), 'text/html; charset=utf-8');
  }
  if (req.method === 'GET' && route.indexOf('/movie/') === 0) {
    var nm = route.slice(7); if (!/^[\w-]+\.mp4$/.test(nm)) return fail(req, res, 404, '没有这个片段');
    var fp = path.join(MOVIE_DIR, nm); if (!fs.existsSync(fp)) return fail(req, res, 404, '没有这个片段');
    var size = fs.statSync(fp).size, rg = /bytes=(\d*)-(\d*)/.exec(req.headers.range || ''), h = corsHeaders(req);
    h['Content-Type'] = 'video/mp4'; h['Accept-Ranges'] = 'bytes';
    if (rg) {
      var a = rg[1] ? parseInt(rg[1], 10) : 0, b = rg[2] ? parseInt(rg[2], 10) : size - 1; if (a >= size) { res.writeHead(416, h); return res.end(); }
      b = Math.min(b, size - 1); h['Content-Range'] = 'bytes ' + a + '-' + b + '/' + size; h['Content-Length'] = b - a + 1;
      res.writeHead(206, h); return fs.createReadStream(fp, {start: a, end: b}).pipe(res);
    }
    h['Content-Length'] = size; res.writeHead(200, h); return fs.createReadStream(fp).pipe(res);
  }
  if (route === '/favicon.ico') { res.writeHead(204); return res.end(); }
  fail(req, res, 404, '页面不存在');
});

server.listen(CFG.port, function () {
  console.log('宝宝的童话书 · 后台已启动：http://localhost:' + CFG.port);
  console.log('  看图写故事：' + (FEAT.chat ? '✓ ' + CFG.storyModel : '✗ 没配 ARK_API_KEY'));
  console.log('  豆包朗读：  ' + (FEAT.tts ? '✓ ' + CFG.audioModel + '（6 个固定音色 + 自己录的声音）' : '✗ 关闭，朗读会用手机自带的声音'));
  console.log('  画背景/新角色：' + (FEAT.image ? '✓ ' + CFG.imageModel : '✗ 关闭'));
  console.log('  动画片：    ' + (FEAT.video ? '✓ ' + CFG.videoModel + '（片段存在 ' + MOVIE_DIR + '）' : '✗ 关闭'));
  console.log('  听宝宝说话：' + (FEAT.asr ? '✓ 豆包语音识别（' + (CFG.spKey ? 'API Key' : 'APP ID + Access Token') + '）' : '✗ 没配（可选），宝宝可以打字'));
  console.log('  访问口令：  ' + (CFG.code ? '已设置' : '没设置（公开部署建议设置 ACCESS_CODE）'));
});
