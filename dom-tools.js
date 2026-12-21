import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { waitDomEvent } from './dom-bridge.js'

// eval_file 脚本超时上限（扩展侧 withTimeout 的 cap=240000；宿主工具层预算 300000）
const EVAL_FILE_MAX_TIMEOUT = 240000

const PICK_TARGET = (selector, text) => `(function(){
  var norm = function (value) { return (value || '').replace(/\\s+/g, ' ').trim() };
  var visible = function (el) { if (!el || !el.getBoundingClientRect) return false; var r = el.getBoundingClientRect(); var s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' };
  var actionable = function (el) {
    if (!el || !el.tagName) return false;
    var tag = el.tagName.toUpperCase();
    if (['A', 'BUTTON', 'INPUT', 'LABEL', 'LI', 'SUMMARY', 'SELECT'].indexOf(tag) >= 0) return true;
    if ((el.getAttribute('role') || '') === 'button') return true;
    if (el.hasAttribute('onclick') || el.hasAttribute('tabindex')) return true;
    try { if (getComputedStyle(el).cursor === 'pointer') return true } catch (e) {}
    return false;
  };
  var selector = ${JSON.stringify(selector ?? '')};
  var wanted = norm(${JSON.stringify(text ?? '')});
  var target = null;
  if (selector) {
    target = document.querySelector(selector);
    if (target && !visible(target)) target = null;
  } else if (wanted) {
    var candidates = [...document.querySelectorAll('a,button,[role="button"],input,label,li,summary,select,[onclick],[tabindex],[class*=btn],[class*=button]')].filter(function (el) { return visible(el) && actionable(el) });
    var exact = candidates.filter(function (el) { return norm(el.innerText || el.value) === wanted });
    var partial = candidates.filter(function (el) { return norm(el.innerText || el.value).indexOf(wanted) >= 0 });
    var pool = exact.length ? exact : partial;
    var rank = function (el) { var t = (el.tagName || '').toUpperCase(); if (t === 'BUTTON' || t === 'INPUT' || t === 'A') return 0; if (t === 'LABEL' || t === 'LI' || t === 'SUMMARY') return 1; return 2 };
    pool.sort(function (a, b) { var ra = rank(a), rb = rank(b); if (ra !== rb) return ra - rb; return norm(a.innerText || a.value).length - norm(b.innerText || b.value).length });
    target = pool[0] || null;
    if (!target) return { notClickable: true, candidates: candidates.map(function (el) { return norm(el.innerText || el.value).slice(0, 20) }).filter(Boolean).slice(0, 10) };
  }
  if (!target) return null;
  target.scrollIntoView({ block: 'center', inline: 'center' });
  var rect = target.getBoundingClientRect();
  return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), w: Math.round(rect.width), h: Math.round(rect.height), tag: target.tagName, text: norm(target.innerText || target.value).slice(0, 100) };
})()`

const SELECT_TRIGGER = (selector, label) => `(function(){
  var norm = function (value) { return (value || '').replace(/\\s+/g, ' ').trim() };
  var visible = function (el) { if (!el) return false; var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 };
  var label = ${JSON.stringify(label ?? '')};
  var base = ${JSON.stringify(selector ?? '')} ? document.querySelector(${JSON.stringify(selector ?? '')}) : null;
  if (!base && label) { var drawers = [...document.querySelectorAll('.base-form-drawer, .elp-drawer')].filter(visible); var scope = drawers.length ? drawers[drawers.length - 1] : document; var item = [...scope.querySelectorAll('.elp-form-item, .el-form-item')].filter(function (f) { return f.getBoundingClientRect().width > 0 && norm(f.innerText).indexOf(label) >= 0 })[0]; base = item ? item.querySelector('.elp-select, .el-select') : null }
  if (!base) return null;
  var inner = base.querySelector('.elp-select__wrapper, .el-select__wrapper, .elp-select__input, .el-select__input, input') || base;
  if (!visible(inner)) return null;
  inner.scrollIntoView({ block: 'center', inline: 'center' });
  var rect = inner.getBoundingClientRect();
  return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
})()`

const READ_TRIGGER_TEXT = (selector, label) => `(function(){
  var norm = function (value) { return (value || '').replace(/\\s+/g, ' ').trim() };
  var label = ${JSON.stringify(label ?? '')};
  if (label) { var drawers = [...document.querySelectorAll('.base-form-drawer, .elp-drawer')].filter(function (el) { var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }); var scope = drawers.length ? drawers[drawers.length - 1] : document; var item = [...scope.querySelectorAll('.elp-form-item, .el-form-item')].filter(function (f) { return norm(f.innerText).indexOf(label) >= 0 })[0]; return item ? norm(item.innerText).slice(0, 60) : '' }
  var el = document.querySelector(${JSON.stringify(selector ?? '')});
  return el ? norm(el.innerText).slice(0, 60) : '';
})()`

const FILL_EXPR = (selector, value) => `(function(){
  var visible = function (el) { var r = el.getBoundingClientRect(); var s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' };
  var selector = ${JSON.stringify(selector ?? '')};
  var target = null;
  if (selector) { var all = [...document.querySelectorAll(selector)].filter(visible); target = all.length ? all[all.length - 1] : document.querySelector(selector); }
  if (!target) { var inputs = [...document.querySelectorAll('input,textarea')].filter(visible); target = inputs[inputs.length - 1] || null; }
  if (!target) return { ok: false, error: 'TARGET_NOT_FOUND' };
  target.focus({ preventScroll: true });
  var proto = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  var setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  if (setter) setter.call(target, ${JSON.stringify(value)}); else target.value = ${JSON.stringify(value)};
  target.dispatchEvent(new Event('input', { bubbles: true }));
  target.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, tag: target.tagName, value: String(target.value).slice(0, 200) };
})()`

const COUNT_EXPR = (inputSelector) => `(function(){ var input = document.querySelector(${JSON.stringify(inputSelector ?? 'input[type="file"]')}); return { ok: true, files: input ? input.files.length : -1, images: document.images.length } })()`

// 注意：插件进程的 cwd 不是用户工作区（可能是 DSH 安装目录），所以把常用工作区显式列出
const FILE_ROOTS = [process.cwd(), 'D:\\agentWork', 'D:\\code', 'D:\\repo', resolvePath(homedir(), '.dsh'), resolvePath(homedir(), 'Documents'), tmpdir()].map((p) => String(p).toLowerCase())

function assertLocalPath(value, { allowOutside = false, maxBytes = 0, label = 'path' } = {}) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(label + ' 不能为空。')
  const abs = resolvePath(value.trim())
  if (!allowOutside) {
    const lower = abs.toLowerCase()
    const inside = FILE_ROOTS.some((root) => lower === root || lower.startsWith(root.endsWith('\\') ? root : root + '\\'))
    if (!inside) throw new Error(label + ' 不在白名单目录内（允许：cwd、D:\\agentWork、D:\\code、D:\\repo、~/.dsh、~/Documents、TEMP）。确需访问白名单外位置请显式传 allowOutsideRoots="true"。')
  }
  if (maxBytes > 0) {
    // 大小在读取后用字节数校验，避免额外 stat 往返
    return { abs, maxBytes }
  }
  return { abs, maxBytes }
}

function decode(result) {
  const failure = result?.result?.exceptionDetails ?? result?.exceptionDetails ?? null
  if (failure) {
    const description = failure.exception?.description || failure.text || '页面脚本抛出异常'
    throw new Error('页面脚本异常：' + String(description).split('\n')[0].slice(0, 300))
  }
  const inner = result?.result?.result
  if (inner && Object.prototype.hasOwnProperty.call(inner, 'value')) return inner.value
  if (result?.result && Object.prototype.hasOwnProperty.call(result.result, 'value')) return result.result.value
  return null
}

export function registerDomTools(register, callRaw, options) {
  const disposers = []
  const reg = (...args) => { disposers.push(register(...args)) }
  // 统一入口：所有命令的定位串都可能是 '#tab:<id>'（tabId 精确定位）。
  // 旧实现把 '#tab:' 原样当 urlContains 传给扩展，扩展按 URL 片段匹配不到 → 指令被静默丢弃
  //（Page.navigate 变成空操作却报成功）。这里集中翻译，避免任何 call 站点漏改。
  const call = (method, params = {}, urlContains = '', timeoutMs = 20000, tabId = 0) => {
    if (typeof urlContains === 'string' && urlContains.startsWith('#tab:')) {
      return callRaw(method, params, '', timeoutMs, Number(urlContains.slice(5)) || tabId)
    }
    return callRaw(method, params, urlContains, timeoutMs, tabId)
  }
  const ensure = (urlContains) => {
    if (!urlContains || typeof urlContains !== 'string' || urlContains.length > 200) throw new Error('请给出 urlContains（标签页地址中的一段文本，最多 200 字符），或用 tabId。')
    return urlContains
  }
  // 统一定位：tabId 必须纯数字；同时给 urlContains 直接报错，避免"以为操作的是 A 页"
  const targetOf = (args = {}) => {
    const rawTab = args.tabId === undefined || args.tabId === null ? '' : String(args.tabId).trim()
    const hasUrl = typeof args.urlContains === 'string' && args.urlContains.trim().length > 0
    if (rawTab) {
      if (!/^[0-9]+$/.test(rawTab)) throw new Error('tabId 必须是纯数字（edge_dom_ping 返回的 [id=...]）。')
      if (hasUrl) throw new Error('tabId 与 urlContains 只能给一个：请只保留更精确的那个。')
      return '#tab:' + rawTab
    }
    return ensure(args.urlContains)
  }
  const evaluate = async (urlContains, expression, timeout = 20000, options = {}) => {
    await ensureActive(urlContains)
    const retryable = options.retry !== false
    let result
    try {
      result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, urlContains, timeout)
    } catch (error) {
      if (!retryable) throw error
      if (!/BRIDGE_TIMEOUT|CDP_TIMEOUT|Execution context|Cannot find context|target closed/i.test(String(error && error.message || error))) throw error
      await ensureActive(urlContains, true)
      result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, urlContains, timeout)
    }
    if (result && result.ok === false) {
      const text = String(result.error || 'BRIDGE_ERROR')
      if (/NO_TAB_FOR/.test(text)) throw new Error('没有匹配的标签页（' + text.replace(/NO_TAB_FOR\s*/, '') + '）：该页可能已关闭，请用 edge_dom_ping 确认；或改用 tabId 精确定位。')
      throw new Error('桥接调用失败：' + text.slice(0, 200))
    }
    const value = decode(result)
    // eval_file 这类"脚本自己 return"的入口允许返回 null；其余工具仍视为失败
    if ((value === undefined || value === null) && !options.allowNull) throw new Error('页面执行失败：返回空值（元素/选择器可能不存在，或页面刚跳转）')
    return value
  }
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const poll = async (urlContains, expression, timeoutMs = 2500, intervalMs = 30) => {
    const deadline = Date.now() + timeoutMs
    let last = null
    while (Date.now() < deadline) {
      const remain = Math.max(1200, deadline - Date.now())
      last = await evaluate(urlContains, expression, remain).catch(() => null)
      if (last && last.ok === true) return last
      await sleep(intervalMs)
    }
    return last ?? { ok: false }
  }
  const cdp = (method, params, target, timeout = 20000) => call(method, params, typeof target === 'string' ? target : '', timeout)
  // 后台标签会被 Chrome 冻结 + 节流（隐藏标签 setTimeout 最小 1s：实测 100ms→1s，visible≈107ms）：
  //   - Page.setWebLifecycleState('active') 取消冻结
  //   - Emulation.setFocusEmulationEnabled(true) 让页面「看起来」是 focused/visible —— 纯页面内模拟，
  //     不激活窗口、不改标签页可见性、不抢系统焦点（实测前台窗口不变），但定时器不再被节流；跨导航仍有效。
  // 每个目标首次接触时执行一次（缓存 60s；出错重试会 force=true 强制重来）。
  const revivedAt = new Map()
  const ensureActive = async (target, force = false) => {
    const seen = revivedAt.get(target) || 0
    if (!force && Date.now() - seen < 60000) return
    revivedAt.set(target, Date.now())
    const tabId = typeof target === 'string' && target.startsWith('#tab:') ? Number(target.slice(5)) : 0
    const urlContains = typeof target === 'string' && target.startsWith('#tab:') ? '' : String(target || '')
    await call('Page.setWebLifecycleState', { state: 'active' }, urlContains, 5000, tabId).catch(() => {})
    await call('Emulation.setFocusEmulationEnabled', { enabled: true }, urlContains, 5000, tabId).catch(() => {})
  }
  const transient = (value) => {
    const text = JSON.stringify(value ?? '')
    return /Execution context was destroyed|Cannot find context|NO_TAB_FOR|Cannot access contents|target closed|CDP_TIMEOUT|BRIDGE_TIMEOUT|No tab with given id|-32000/i.test(text)
  }
  const awaitInPage = async (target, expression, timeoutMs = 5000) => {
    await ensureActive(target)
    const deadline = Date.now() + timeoutMs + 3000
    let last = null
    let attempt = 0
    while (Date.now() < deadline && attempt < 40) {
      attempt++
      const remaining = Math.max(1200, deadline - Date.now())
      const perAttempt = Math.min(remaining, 2500)
      let value = null
      try {
        const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, target, perAttempt)
        value = decode(result)
      } catch (error) {
        value = { ok: false, error: String(error && error.message || error) }
      }
      if (value && value.ok === true) return value
      last = value
      if (!transient(value)) return value
      await sleep(120)
    }
    return last
  }
  const awaitSelector = async (target, selector, timeoutMs = 8000, interval = 40) => awaitInPage(target, `(async () => { const until = Date.now() + ${timeoutMs}; while (Date.now() < until) { const el = document.querySelector(${JSON.stringify(selector)}); if (el) { const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0) return { ok: true }; } await new Promise((r) => setTimeout(r, ${interval})); } return { ok: false }; })()`, timeoutMs)
  const awaitText = async (target, text, timeoutMs = 8000, interval = 40) => awaitInPage(target, `(async () => { const norm = (v) => (v || '').replace(/\s+/g, ' ').trim(); const wanted = norm(${JSON.stringify(text)}); const until = Date.now() + ${timeoutMs}; while (Date.now() < until) { const hit = [...document.querySelectorAll('a,button,[role="button"],li,span,div,td')].some((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && norm(el.textContent).indexOf(wanted) >= 0 }); if (hit) return { ok: true }; await new Promise((r) => setTimeout(r, ${interval})); } return { ok: false }; })()`, timeoutMs)
  const probeHealth = async (target) => awaitInPage(target, `(async () => { const t0 = performance.now(); await new Promise((r) => setTimeout(r, 0)); const lag = performance.now() - t0; const visible = function (el) { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }; const buttons = [...document.querySelectorAll('button,span')].filter(function (el) { return visible(el) && /^(新建|保存|查询|搜索|New|Save|Search|Query)$/.test((el.innerText || '').replace(/\\s+/g, '')) }).length; const rows = document.querySelectorAll('table tbody tr, .elp-table__row').length; const ready = document.readyState !== 'loading'; const textLen = (document.body && document.body.innerText || '').trim().length; const hasForm = document.querySelectorAll('input,textarea,select,.elp-form-item').length; return { ok: ready && lag < 1200 && (rows > 0 || buttons > 0 || textLen > 20 || hasForm > 0), ready, lag: Math.round(lag), rows, buttons, textLen }; })()`, 6000)

  const ensureHealthy = async (target, opts) => {
    const reload = !opts || opts.reload !== false
    let health = null
    try { health = await probeHealth(target) } catch (error) { health = { ok: false, error: String(error && error.message || error) } }
    if (health && health.ok) return { reloaded: false, health }
    if (!reload) return { reloaded: false, health }
    await cdp('Page.reload', { ignoreCache: false }, target, 20000).catch(() => {})
    for (let attempt = 0; attempt < 30; attempt++) {
      await sleep(400)
      try { const current = await probeHealth(target); if (current && current.ok) return { reloaded: true, health: current } } catch (e) {}
    }
    return { reloaded: true, health }
  }

  const TRACKER = `(function () {
    if (window.__dshTracker && window.__dshTracker.v >= 2) return 'v2';
    if (window.__dshTracker) return 'v1';
    var LIMIT = 6000;
    var TEXTY = /json|text|xml|javascript|urlencoded/i;
    var state = { v: 2, inflight: 0, lastActivity: Date.now(), lastMutation: Date.now(), reqs: [] };
    var push = function (item) { state.reqs.push(item); if (state.reqs.length > 120) state.reqs.shift(); };
    window.__dshTracker = state;
    var bump = function (delta) { state.inflight = Math.max(0, state.inflight + delta); state.lastActivity = Date.now(); };
    var hdrs = function (raw) {
      try {
        if (!raw) return {};
        var out = {};
        var put = function (k, v) { if (Object.keys(out).length >= 40) return; out[String(k).slice(0, 60)] = String(v).slice(0, 300); };
        if (typeof raw.forEach === 'function' && typeof raw.get === 'function') raw.forEach(function (v, k) { put(k, v); });
        else if (Object.prototype.toString.call(raw) === '[object Array]') raw.forEach(function (pair) { if (pair && pair.length >= 2) put(pair[0], pair[1]); });
        else Object.keys(raw).forEach(function (k) { put(k, raw[k]); });
        return out;
      } catch (e) { return {}; }
    };
    var readCapped = function (res) {
      try {
        var type = String((res.headers && res.headers.get('content-type')) || '');
        if (type && !TEXTY.test(type)) return Promise.resolve('[非文本响应 ' + type.slice(0, 60) + '，未捕获]');
        var len = Number((res.headers && res.headers.get('content-length')) || 0);
        if (len && len > 2 * 1024 * 1024) return Promise.resolve('[响应 ' + Math.round(len / 1024) + ' KB，超过 2MB 未捕获]');
        if (!res.body || !res.body.getReader || typeof TextDecoder === 'undefined') {
          return res.text().then(function (t) { var full = String(t); return full.slice(0, LIMIT) + (full.length > LIMIT ? '…[已截断]' : '') });
        }
        var reader = res.body.getReader();
        var dec = new TextDecoder('utf-8');
        var out = '';
        var pump = function () {
          return reader.read().then(function (r) {
            if (r.done) { out += dec.decode(); return out.slice(0, LIMIT); }
            out += dec.decode(r.value, { stream: true });
            if (out.length >= LIMIT) { try { reader.cancel(); } catch (e) {} return out.slice(0, LIMIT) + '…[已截断]'; }
            return pump();
          });
        };
        return pump();
      } catch (e) { return Promise.resolve(null) }
    };
    var rawFetch = window.fetch;
    if (rawFetch) {
      window.fetch = function (input, init) {
        bump(1);
        var url = typeof input === 'string' ? input : (input && input.url) || '';
        var method = (init && init.method) || (input && input.method) || 'GET';
        var rawBody = init && init.body ? init.body : null;
        var body = rawBody == null ? '' : (typeof rawBody === 'string' ? rawBody.slice(0, 2000) : '[不可重放 body：' + String((rawBody && rawBody.constructor && rawBody.constructor.name) || typeof rawBody) + ']');
        var rec = { kind: 'fetch', url: url, method: String(method).toUpperCase(), body: body, at: Date.now() };
        try { rec.reqHeaders = hdrs(init && init.headers) } catch (e) {}
        push(rec);
        var p = rawFetch.apply(this, arguments);
        p.then(function (res) {
          rec.status = res.status;
          rec.ms = Date.now() - rec.at;
          rec.resUrl = res.url || url;
          try { rec.resType = (res.headers && res.headers.get('content-type')) || ''; rec.resHeaders = hdrs(res.headers) } catch (e) {}
          try { readCapped(res.clone()).then(function (t) { if (t != null) rec.res = t }).catch(function () {}) } catch (e) {}
        }).catch(function (e) { rec.error = String(e && e.message || e) });
        return p.finally(function () { bump(-1) });
      };
    }
    var open = XMLHttpRequest.prototype.open;
    var send = XMLHttpRequest.prototype.send;
    var setH = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.open = function (method, url) { this.__dshCounted = true; this.__dshMethod = method; this.__dshUrl = url; this.__dshH = {}; return open.apply(this, arguments) };
    XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
      try { if (this.__dshH && Object.keys(this.__dshH).length < 40) this.__dshH[String(k).slice(0, 60)] = String(v).slice(0, 300) } catch (e) {}
      return setH.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (body) {
      if (this.__dshCounted) {
        bump(1);
        var self = this;
        var xb = body == null ? '' : (typeof body === 'string' ? body.slice(0, 2000) : '[不可重放 body：' + String((body && body.constructor && body.constructor.name) || typeof body) + ']');
        var rec = { kind: 'xhr', url: self.responseURL || self.__dshUrl || '', method: String(self.__dshMethod || 'GET').toUpperCase(), body: xb, at: Date.now(), reqHeaders: self.__dshH || {} };
        push(rec);
        self.addEventListener('loadend', function () {
          bump(-1);
          rec.status = self.status;
          rec.ms = Date.now() - rec.at;
          rec.resUrl = self.responseURL || rec.url;
          try {
            rec.resType = self.getResponseHeader('content-type') || '';
            var raw = self.getAllResponseHeaders() || '';
            var rh = {};
            raw.split(/\\r?\\n/).forEach(function (line) { var i = line.indexOf(':'); if (i > 0 && Object.keys(rh).length < 40) rh[line.slice(0, i).trim().slice(0, 60)] = line.slice(i + 1).trim().slice(0, 300) });
            if (Object.keys(rh).length) rec.resHeaders = rh;
          } catch (e) {}
          try {
            var rt = self.responseType;
            var ct = String(rec.resType || '');
            var cl = Number(self.getResponseHeader('content-length') || 0);
            if (cl && cl > 2 * 1024 * 1024) rec.res = '[响应 ' + Math.round(cl / 1024) + ' KB，超过 2MB 未捕获]'
            else if (ct && !TEXTY.test(ct) && rt !== 'json') rec.res = '[非文本响应 ' + ct.slice(0, 60) + '，未捕获]'
            else if (!rt || rt === 'text') { var txt = self.responseText; if (typeof txt === 'string') rec.res = txt.slice(0, LIMIT) + (txt.length > LIMIT ? '…[已截断]' : '') }
            else if (rt === 'json') { var js = JSON.stringify(self.response); if (typeof js === 'string') rec.res = js.slice(0, LIMIT) + (js.length > LIMIT ? '…[已截断]' : '') }
            else if (rt === 'arraybuffer' || rt === 'blob') { rec.res = '[二进制 ' + (self.response ? (self.response.byteLength || self.response.size || 0) : 0) + ' 字节，未捕获]' }
            else { rec.res = '[responseType=' + rt + '，未捕获]' }
          } catch (e) {}
        }, { once: true });
      }
      return send.apply(this, arguments);
    };
    try {
      new MutationObserver(function () { state.lastMutation = Date.now() }).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    } catch (e) {}
    return 'v2';
  })()`

  const injectRequestTracker = async (target) => {
    try { return await evaluate(target, TRACKER) } catch { return null }
  }

  const awaitAppIdle = async (target, timeoutMs = 20000) => {
    const expression = `(async () => { const t0 = Date.now(); const until = t0 + ${Math.max(2000, timeoutMs)}; let stableSince = 0; while (Date.now() < until) { const s = window.__dshTracker; const lagStart = Date.now(); await new Promise((r) => setTimeout(r, 0)); const lag = Date.now() - lagStart; const ready = document.readyState === 'complete'; const inflight = s ? s.inflight : 0; const quiet = s ? (Date.now() - Math.max(s.lastActivity, s.lastMutation)) : 0; if (ready && inflight === 0 && quiet >= 350 && lag < 250) { if (!stableSince) stableSince = Date.now(); if (Date.now() - stableSince >= 200) return { ok: true, quiet: quiet, lag: lag }; } else { stableSince = 0; } await new Promise((r) => setTimeout(r, 120)); } return { ok: false, timeout: true, ready: document.readyState, inflight: window.__dshTracker ? window.__dshTracker.inflight : -1 }; })()`
    const result = await awaitInPage(target, expression, timeoutMs + 4000).catch(() => null)
    return result
  }

  const awaitReady = async (target, timeoutMs = 15000) => awaitInPage(target, `(async () => { const until = Date.now() + ${timeoutMs}; while (Date.now() < until) { if (document.readyState !== 'loading') return { ok: true }; await new Promise((r) => setTimeout(r, 40)); } return { ok: false }; })()`, timeoutMs)
  // 统一导航：翻译定位串为 cdp 通道 + 校验结果。Page.navigate 在没有匹配标签时会被扩展静默丢弃，
  // 旧代码只看 errorText 就会报"已跳转"却没动页面（实测发现）。这里补三层校验。
  const stripUrl = (text) => String(text || '').split('#')[0].replace(/[?#].*$/, '').replace(/\/+$/, '')
  const navigateChecked = async (target, url, waitMs = 8000) => {
    const previous = await evaluate(target, 'location.href').catch(() => '')
    const navigated = await call('Page.navigate', { url }, target, 20000)
    if (navigated && navigated.ok === false) throw new Error('桥接调用失败：' + String(navigated.error || 'BRIDGE_ERROR').slice(0, 200))
    const navError = navigated?.result?.errorText ?? navigated?.errorText ?? ''
    if (navError) throw new Error('导航失败：' + String(navError).slice(0, 200))
    await awaitReady(target, waitMs)
    const landed = await evaluate(target, 'location.href').catch(() => '')
    if (landed) {
      try {
        if (new URL(landed).origin !== new URL(url).origin) throw new Error('导航失败：实际停留在 ' + String(landed).slice(0, 160))
      } catch (error) { if (error instanceof Error && error.message.startsWith('导航失败')) throw error }
      if (previous && stripUrl(landed) === stripUrl(previous) && stripUrl(url) !== stripUrl(previous)) {
        throw new Error('导航失败：页面未跳转（仍停留在 ' + String(landed).slice(0, 160) + '）')
      }
    }
    return landed
  }
  const stablePoint = async (urlContains, pointExpr, timeoutMs = 900) => {
    let prev = null
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const first = await evaluate(urlContains, pointExpr)
      if (!first) { prev = null; await sleep(60); continue }
      await sleep(60)
      const second = await evaluate(urlContains, pointExpr)
      if (second && first.x === second.x && first.y === second.y) return second
      prev = second
      await sleep(50)
    }
    return prev
  }
  const trustedClick = async (urlContains, point) => {
    if (!point || point.x == null || point.y == null) throw new Error('没有拿到元素坐标（元素可能不存在或不可见）。')
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none' }, urlContains, 10000)
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 }, urlContains, 10000)
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 }, urlContains, 10000)
  }

  // ---- shared action primitives (used by single tools and edge_dom_batch) ----
  const JS_CLICK = (selector, text) => `(function () {
    var norm = function (v) { return (v || '').replace(/\\s+/g, ' ').trim() };
    var visible = function (el) { var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 };
    var selector = ${JSON.stringify(selector)};
    var wanted = norm(${JSON.stringify(text)});
    var rank = function (el) { var t = (el.tagName || '').toUpperCase(); if (t === 'BUTTON' || t === 'INPUT' || t === 'A') return 0; if (t === 'LABEL' || t === 'LI' || t === 'SUMMARY') return 1; return 2 };
    var candidates;
    if (selector) { candidates = [...document.querySelectorAll(selector)].filter(visible) }
    else { candidates = [...document.querySelectorAll('a,button,[role="button"],input,label,li,summary,select,[onclick],[tabindex]')].filter(visible) }
    if (!selector) { candidates = candidates.filter(function (el) { return norm(el.innerText || el.value).indexOf(wanted) >= 0 }) }
    if (!candidates.length) return { clicked: false, reason: 'no-candidate' };
    var exact = candidates.filter(function (el) { return norm(el.innerText || el.value) === wanted });
    var pool = (selector || !exact.length) ? candidates : exact;
    pool.sort(function (a, b) { var ra = rank(a), rb = rank(b); if (ra !== rb) return ra - rb; return norm(a.innerText || a.value).length - norm(b.innerText || b.value).length });
    var el = pool[pool.length - 1];
    if (!el) return { clicked: false, reason: 'no-element' };
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return { clicked: false, reason: 'disabled' };
    var r = el.getBoundingClientRect();
    try { el.click() } catch (e) { return { clicked: false, reason: 'click-threw' } }
    return { clicked: true, tag: (el.tagName || '').toUpperCase(), label: norm(el.innerText || el.value).slice(0, 60), size: Math.round(r.width) + 'x' + Math.round(r.height) };
  })()`

  const awaitUrlChange = async (target, fromUrl, timeoutMs = 12000) => {
    const deadline = Date.now() + timeoutMs
    let sawNavigationError = false
    while (Date.now() < deadline) {
      try {
        const href = await evaluate(target, 'location.href')
        if (typeof href === 'string' && href && href !== fromUrl) return { ok: true, href }
      } catch (error) {
        const text = String(error && error.message || error)
        if (/BRIDGE_TIMEOUT|CDP_TIMEOUT|Execution context|Cannot find context|target closed/i.test(text)) sawNavigationError = true
      }
      if (sawNavigationError && Date.now() - (deadline - timeoutMs) > 800) return { ok: true, navigating: true }
      await sleep(180)
    }
    return { ok: false }
  }

  const actClick = async (urlContains, { selector = '', text = '', waitFor, trusted = false, waitEnabled = false, waitEnabledMs = 12000, waitUrlChange = false, submitFallback = false } = {}) => {
    const fromUrl = waitUrlChange ? await evaluate(urlContains, 'location.href').catch(() => '') : ''
    if (waitEnabled) {
      const enabledExpr = `(async () => { const until = Date.now() + ${waitEnabledMs}; const norm = function (v) { return (v || '').replace(/\\s+/g, ' ').trim() }; const sel = ${JSON.stringify(selector)}; const wanted = norm(${JSON.stringify(text)}); while (Date.now() < until) { const visible = function (el) { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }; const list = sel ? [...document.querySelectorAll(sel)].filter(visible) : [...document.querySelectorAll('a,button,[role=button],input,label,li,summary,select,[onclick],[tabindex]')].filter(visible).filter(function (el) { return norm(el.innerText || el.value).indexOf(wanted) >= 0 }); const el = list[list.length - 1]; if (el && !el.disabled && el.getAttribute('aria-disabled') !== 'true') return { ok: true }; await new Promise((r) => setTimeout(r, 60)); } return { ok: false }; })()`
      await awaitInPage(urlContains, enabledExpr, waitEnabledMs + 2000).catch(() => null)
    }
    if (!trusted) {
      const jsClicked = await evaluate(urlContains, JS_CLICK(selector, text), 20000, { retry: false }).catch(() => null)
      if (jsClicked && jsClicked.clicked) {
        if (waitUrlChange) {
          const moved = await awaitUrlChange(urlContains, fromUrl, 12000)
          if (moved.ok) return `已点击 <${jsClicked.tag}>「${jsClicked.label}」(${jsClicked.size}，JS，页面已跳转)`
          // 点击未触发提交：默认不再补提交（避免重复提交）；只有显式 submitFallback:"true" 才尝试
          if (submitFallback) {
            await evaluate(urlContains, `(function(){ const el = [...document.querySelectorAll('button')].filter(function(b){const r=b.getBoundingClientRect();return r.width>0&&r.height>0&&b.disabled!==true&&(b.innerText||'').replace(/\\s+/g,'')===${JSON.stringify(text || '保存')}}).pop(); const form = el && el.closest('form'); if (form && form.requestSubmit) { form.requestSubmit(); return true } if (el) { el.click(); return true } return false })()`).catch(() => null)
            const moved2 = await awaitUrlChange(urlContains, fromUrl, 8000)
            if (moved2.ok) return `已点击 <${jsClicked.tag}>「${jsClicked.label}」(${jsClicked.size}，表单提交，页面已跳转)`
          }
        }
        if (!waitFor) return `已点击 <${jsClicked.tag}>「${jsClicked.label}」(${jsClicked.size}，JS)`
        const hit = await waitSomething(urlContains, waitFor).then(() => true).catch(() => false)
        if (hit) return `已点击 <${jsClicked.tag}>「${jsClicked.label}」(${jsClicked.size}，JS，已等到结果)`
        // 已经真实点过一次：不能再补鼠标点击（否则"保存/提交"会被点第二次）
        return `已点击 <${jsClicked.tag}>「${jsClicked.label}」(${jsClicked.size}，JS)；未在 ${waitFor.timeoutMs ?? 5000}ms 内观察到预期变化，已停止（未重复点击）`
      }
    }
    let point = await stablePoint(urlContains, PICK_TARGET(selector, text)).catch(() => null)
    if (!point) throw new Error('没有找到要点击的元素（也可能该标签页已不存在）：' + (selector || text))
    if (point.notClickable) throw new Error('没有找到可点击元素（只接受 a/button/[role=button]/input/label/li/[onclick]/[tabindex]/cursor:pointer）。页面上含该文本的元素：' + (point.candidates || []).join(' | '))
    await trustedClick(urlContains, point)
    if (!waitFor) return `已点击 <${point.tag}>「${point.text}」(${point.w}×${point.h})`
    try {
      await waitSomething(urlContains, waitFor)
    } catch {
      // 真实鼠标已经点过一次：不能再补第二次点击（"保存/提交"会被点两遍）
      return `已点击 <${point.tag}>「${point.text}」(${point.w}×${point.h})；未在 ${waitFor.timeoutMs ?? 5000}ms 内观察到预期变化，已停止（未重复点击）`
    }
    return `已点击 <${point.tag}>「${point.text}」(${point.w}×${point.h})`
  }
  const waitSomething = async (target, wait) => {
    const timeoutMs = Number.isFinite(wait.timeoutMs) ? Math.min(Math.max(wait.timeoutMs, 200), 120000) : 5000
    if (wait.selector) { const hit = await awaitSelector(target, wait.selector, timeoutMs); if (!hit || hit.ok !== true) throw new Error('等待超时：' + wait.selector + ' raw=' + JSON.stringify(hit).slice(0, 200)); return }
    if (wait.text) { const hit = await awaitText(target, wait.text, timeoutMs); if (!hit || hit.ok !== true) throw new Error('等待超时：' + wait.text + ' raw=' + JSON.stringify(hit).slice(0, 200)) }
  }
  const actFill = async (urlContains, { selector = '', value = '' }) => {
    const kind = await evaluate(urlContains, `(function () { const sel = ${JSON.stringify(selector)}; if (!sel) return 'plain'; const el = document.querySelector(sel); if (!el) return 'none'; const ce = el.getAttribute && el.getAttribute('contenteditable'); const editor = el.closest('.ql-editor') || el.closest('[contenteditable="true"]') || (ce === 'true' ? el : null); return editor ? 'rich' : 'plain'; })()`).catch(() => 'plain')
    if (kind === 'rich') {
      const readback = await fillRichText(urlContains, selector, value)
      if (readback !== null) return `已写入富文本，当前内容：${readback}`
    }
    const data = await evaluate(urlContains, FILL_EXPR(selector, value), 20000, { retry: false })
    if (!data || data.ok !== true) throw new Error('写入失败：' + (data?.error ?? JSON.stringify(data)))
    return `已写入 <${data.tag}>，当前值：${data.value}`
  }
  const actSelect = async (urlContains, { label = '', triggerSelector = '', option = '', fast = false }) => {
    if ((!label && !triggerSelector) || !option) throw new Error('请给出 label（或 triggerSelector）与 option。')
    let opened = null
    let lastTrigger = null
    for (let attempt = 0; attempt < 3; attempt++) {
      const triggerPoint = await stablePoint(urlContains, SELECT_TRIGGER(triggerSelector, label), attempt === 0 ? 900 : 400)
      if (!triggerPoint) { await sleep(120); continue }
      lastTrigger = triggerPoint
      // Element Plus 下拉在 mousedown 时展开：先把标签切到前台（避免后台输入 5s 节流），再用 CDP 真实点击
      // ZERO-FOCUS-EXCEPTION：Element Plus 下拉在 mousedown 时展开，后台标签会被节流，需短暂切前台（不移动真实鼠标）
      await cdp('Page.bringToFront', {}, urlContains, 4000).catch(() => {}) // ZERO-FOCUS-EXCEPTION
        await trustedClick(urlContains, triggerPoint)
      opened = await awaitInPage(urlContains, `(async () => { const norm = (v) => (v || '').replace(/\s+/g, ' ').trim(); const wanted = norm(${JSON.stringify(option)}); const until = Date.now() + ${attempt === 0 ? 1500 : 1000}; while (Date.now() < until) { const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }; const boxes = [...document.querySelectorAll('.elp-popper, .el-popper, .elp-select-dropdown, .el-select-dropdown, [role="listbox"]')].filter(visible); let items = []; boxes.forEach((b) => { items = items.concat([...b.querySelectorAll('.elp-select-dropdown__item, .el-select-dropdown__item, [role="option"], li')].filter(visible)) }); const target = items.filter((el) => norm(el.innerText).indexOf(wanted) >= 0)[0] || items[0]; if (target) { const r = target.getBoundingClientRect(); return { ok: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; } await new Promise((r) => setTimeout(r, 35)); } return { ok: false, error: 'OPTION_NOT_FOUND' }; })()`, attempt === 0 ? 1800 : 1200)
      if (opened && opened.ok === true) break
      await sleep(100)
    }
    if (!lastTrigger) throw new Error('没有找到下拉触发器。')
    if (!opened || opened.ok !== true) throw new Error('没有找到选项（已重定位重试 3 次）：' + JSON.stringify(opened).slice(0, 300))
    await trustedClick(urlContains, opened)
    // 选中后确保下拉弹层关闭（fast 模式也要），避免残留白色浮层挡住后续字段
    await awaitInPage(urlContains, `(async () => { const visible = function (el) { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }; const until = Date.now() + 700; while (Date.now() < until) { const open = [...document.querySelectorAll('.elp-popper, .el-popper, .elp-select-dropdown, .el-select-dropdown')].some(visible); if (!open) return { ok: true }; await new Promise((r) => setTimeout(r, 30)); } const drawers = [...document.querySelectorAll('.base-form-drawer, .elp-drawer')].filter(visible); if (drawers.length) { const header = drawers[drawers.length - 1].querySelector('.elp-drawer__header, .drawer-header, header'); if (header) header.click() } if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); return { ok: true, forced: true }; })()`, 1500).catch(() => null)
    // 收起弹层：按 Escape 并等弹层消失，避免下一次点击被残留遮罩挡住
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }, urlContains, 8000)
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }, urlContains, 8000)
    await awaitInPage(urlContains, `(async () => { const until = Date.now() + 600; while (Date.now() < until) { const open = [...document.querySelectorAll('.elp-popper, .el-popper, .elp-select-dropdown, .el-select-dropdown')].some((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }); if (!open) return { ok: true }; await new Promise((r) => setTimeout(r, 30)); } return { ok: true }; })()`, 800)
    if (fast) return `已选择「${option}」`
    await poll(urlContains, READ_TRIGGER_TEXT(triggerSelector, label), 2500, 35)
    const shown = await evaluate(urlContains, READ_TRIGGER_TEXT(triggerSelector, label))
    return `已选择「${option}」→ ${shown || '(空)'}`
  }
  const fillRichText = async (target, selector, value) => {
    const prep = await evaluate(target, `(function () { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; const editor = el.closest('.ql-editor') || el.closest('[contenteditable="true"]') || el; editor.focus(); try { const sel = window.getSelection(); const range = document.createRange(); range.selectNodeContents(editor); sel.removeAllRanges(); sel.addRange(range); document.execCommand('delete', false, null); } catch (e) {} return true; })()`).catch(() => false)
    if (!prep) return null
    const apply = `(function () { const el = document.querySelector(${JSON.stringify(selector)}); const editor = el.closest('.ql-editor') || el.closest('[contenteditable="true"]') || el; try { const done = document.execCommand('insertText', false, ${JSON.stringify(value)}); return Boolean(done); } catch (e) { return false; } })()`
    let applied = await evaluate(target, apply, 20000, { retry: false }).catch(() => false)
    if (!applied) {
      applied = await evaluate(target, `(function () { const el = document.querySelector(${JSON.stringify(selector)}); const editor = el.closest('.ql-editor') || el.closest('[contenteditable="true"]') || el; const p = document.createElement('p'); p.textContent = ${JSON.stringify(value)}; editor.innerHTML = ''; editor.appendChild(p); editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ${JSON.stringify(value)} })); return true; })()`).catch(() => false)
    }
    if (!applied) return null
    const readback = await evaluate(target, `(function () { const el = document.querySelector(${JSON.stringify(selector)}); const editor = el.closest('.ql-editor') || el.closest('[contenteditable="true"]') || el; return (editor.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60); })()`).catch(() => '')
    return readback
  }

  const actUpload = async (target, { path, triggerText = '', triggerSelector = '', inputSelector = 'input[type="file"]', fast = false }) => {
    const drawerHealth = await awaitInPage(target, `(async () => { const visible = function (el) { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }; const until = Date.now() + 3000; let last = { ok: true, drawer: false }; while (Date.now() < until) { const drawers = [...document.querySelectorAll('.base-form-drawer, .elp-drawer')].filter(visible); if (!drawers.length) return { ok: true, drawer: false }; const drawer = drawers[drawers.length - 1]; const fileInput = drawer.querySelector('input[type=file]'); const items = drawer.querySelectorAll('.elp-form-item, .el-form-item').length; last = { ok: Boolean(fileInput) && items >= 5, hasFileInput: Boolean(fileInput), items: items }; if (last.ok) return last; await new Promise((r) => setTimeout(r, 80)); } return last; })()`, 5000).catch(() => null)
    if (drawerHealth && drawerHealth.ok === false && drawerHealth.drawer !== false) throw new Error('DRAWER_UNHEALTHY（抽屉未渲染完整：formItems=' + drawerHealth.items + ' fileInput=' + drawerHealth.hasFileInput + '），请换新标签页重试。')
    const before = await evaluate(target, COUNT_EXPR(inputSelector)).catch(() => ({ files: -1, images: 0 }))
    // 上传成功后：等「保存」按钮从 disabled 变可用（组件异步状态回填）
    const saveReadyExpr = `(async () => { const visible = function (el) { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }; const until = Date.now() + 60000; while (Date.now() < until) { const btn = [...document.querySelectorAll('button')].filter(function (b) { return (b.innerText || '').replace(/\s+/g, '') === '保存' }).pop(); if (btn && !btn.disabled) return { ok: true, enabled: true }; if (!btn) return { ok: true, enabled: false, noButton: true }; await new Promise((r) => setTimeout(r, 100)); } return { ok: false, enabled: false }; })()`

    function withSaveReady(message) {
      return message
    }


    const failures = []
    const acceptedNow = async () => {
      const deadline = Date.now() + 6000
      let after = null
      while (Date.now() < deadline) {
        after = await poll(target, COUNT_EXPR(inputSelector), 400, 40).catch(() => null)
        const okFiles = after && after.files > 0
        const okImages = after && before.images >= 0 && after.images > before.images
        let coverChanged = false
        try {
          const cover = await evaluate(target, `(function(){ const d = [...document.querySelectorAll('.base-form-drawer, .elp-drawer')].filter(function(el){const r=el.getBoundingClientRect();return r.width>0&&r.height>0}); const scope = d.length ? d[d.length-1] : document; const el = scope.querySelector('.pocket-cover-upload, .elp-upload'); const txt = el ? (el.innerText || '') : ''; return txt.indexOf('选择图片') < 0 && txt.length > 0; })()`)
          coverChanged = cover === true
        } catch {}
        if (okFiles || okImages || coverChanged) return { ok: true, after: after || { files: -1, images: before.images }, coverChanged }
        await sleep(150)
      }
      return { ok: false, after: after || { files: -1, images: before.images } }
    }

    // 路径 1（最真实，优先）：拦截文件选择器 —— 组件走自己的 onSuccess，model 会被正确赋值
    if (triggerText || triggerSelector) {
      try {
        const point = await evaluate(target, PICK_TARGET(triggerSelector, triggerText))
        if (!point || point.notClickable) throw new Error('没有找到上传按钮')
        const enabled = await cdp('Page.enable', {}, target, 8000).catch((e) => ({ error: 'Page.enable ' + String(e && e.message || e) }))
        if (enabled && enabled.error) failures.push('chooser: ' + enabled.error)
        await cdp('Page.setInterceptFileChooserDialog', { enabled: true }, target, 8000)
        // ZERO-FOCUS-EXCEPTION：原生文件选择器只在标签处于前台时触发，需短暂切前台
        await cdp('Page.bringToFront', {}, target, 4000).catch(() => {}) // ZERO-FOCUS-EXCEPTION
        await awaitInPage(target, `(async () => { const until = Date.now() + 2500; while (Date.now() < until) { if (document.hasFocus() && document.visibilityState === 'visible') return { ok: true }; await new Promise((r) => setTimeout(r, 40)); } return { ok: true }; })()`, 3000).catch(() => null)
        try {
          // 触发方式 1：聚焦隐藏的 file input，用键盘（Enter）打开原生选择器（比点按钮更可靠）
          let event = null
          const targetTabId = typeof target === 'string' && target.startsWith('#tab:') ? Number(target.slice(5)) : 0
          const triggerSince = Date.now()
          try {
            const docNode = await cdp('DOM.getDocument', { depth: -1, pierce: true }, target, 15000)
            const rootId = docNode && docNode.result && docNode.result.root ? docNode.result.root.nodeId : null
            if (rootId) {
              const q = await cdp('DOM.querySelector', { nodeId: rootId, selector: inputSelector }, target, 15000).catch(() => null)
              const inputNodeId = q && q.result ? q.result.nodeId : null
              if (inputNodeId) {
                await cdp('DOM.focus', { nodeId: inputNodeId }, target, 8000).catch(() => {})
                await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }, target, 8000).catch(() => {})
                await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }, target, 8000).catch(() => {})
                event = await waitDomEvent('Page.fileChooserOpened', 6000, { tabId: targetTabId, since: triggerSince })
              }
            }
          } catch (error) {
            failures.push('chooser-key: ' + String(error && error.message || error).slice(0, 80))
          }
          // 触发方式 2：点 label（若 input 被 label 包裹）或按钮本体
          if (!event) {
            const labelPoint = await evaluate(target, `(function(){ const visible = function (el) { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }; const input = [...document.querySelectorAll(${JSON.stringify(inputSelector)})].pop(); const label = input ? (input.closest('label') || (input.id ? document.querySelector('label[for=' + input.id + ']') : null)) : null; if (!label || !visible(label)) return null; const r = label.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`).catch(() => null)
            const targetPoint = labelPoint && labelPoint.x ? labelPoint : point
            await trustedClick(target, targetPoint)
            event = await waitDomEvent('Page.fileChooserOpened', 7000, { tabId: targetTabId, since: triggerSince })
          }
          const backendNodeId = event && event.params ? event.params.backendNodeId : null
          if (!backendNodeId) throw new Error('未收到 fileChooserOpened 事件')
          await cdp('DOM.setFileInputFiles', { backendNodeId, files: [path] }, target, 20000)
        } finally {
          await cdp('Page.setInterceptFileChooserDialog', { enabled: false }, target, 8000).catch(() => {})
        }
        const verdict = await acceptedNow()
        if (verdict.ok) {
          const saveState = await awaitInPage(target, saveReadyExpr, 17000).catch(() => null)
          return `已上传 ${path}（方式：chooser-intercept）；files=${verdict.after.files}，图片 ${before.images}→${verdict.after.images}，保存可用=${saveState && saveState.enabled ? '是' : '否'}`
                  }
        failures.push('chooser-intercept 组件未接收')
      } catch (error) {
        failures.push('chooser: ' + String(error && error.message || error).slice(0, 120))
      }
    }

    // 路径 2：页面内 DataTransfer（零焦点、无对话框；组件若监听 change 也能收）
    try {
      const bytes = await readFile(path)
      const ext = (path.split('.').pop() || 'png').toLowerCase()
      const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : 'image/png'
      const base64 = bytes.toString('base64')
      const injected = await evaluate(target, `(async () => { const selector = ${JSON.stringify(inputSelector)}; const visible = function (el) { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }; const drawers = [...document.querySelectorAll('.base-form-drawer, .elp-drawer')].filter(visible); const scope = drawers.length ? drawers[drawers.length - 1] : document; const scoped = [...scope.querySelectorAll(selector)]; const all = scoped.length ? scoped : [...document.querySelectorAll(selector)]; const input = all[all.length - 1]; if (!input) return { ok: false, reason: 'no-input' }; const bin = atob(${JSON.stringify(base64)}); const arr = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i); const file = new File([arr], ${JSON.stringify(path.split(/[\\/]/).pop())}, { type: ${JSON.stringify(mime)} }); const dt = new DataTransfer(); dt.items.add(file); input.files = dt.files; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); return { ok: true, files: input.files.length }; })()`).catch(() => null)
      if (injected && injected.ok) {
        const verdict = await acceptedNow()
        if (verdict.ok) {
          const saveState = await awaitInPage(target, saveReadyExpr, 17000).catch(() => null)
          return `已上传 ${path}（方式：page-datatransfer）；files=${verdict.after.files}，图片 ${before.images}→${verdict.after.images}，保存可用=${saveState && saveState.enabled ? '是' : '否'}`
                  }
        failures.push('page-datatransfer 组件未接收')
      } else {
        failures.push('page-datatransfer: ' + String(injected && injected.reason || 'inject-failed'))
      }
    } catch (error) {
      failures.push('page-datatransfer: ' + String(error && error.message || error).slice(0, 100))
    }

    // 路径 3（最后兜底）：找到 file input 节点直接注入 + 补发 change
    try {
      const documentNode = await cdp('DOM.getDocument', { depth: -1, pierce: true }, target, 20000)
      const rootId = documentNode && documentNode.result && documentNode.result.root ? documentNode.result.root.nodeId : null
      if (!rootId) throw new Error('DOM root 不可用')
      const query = await cdp('DOM.querySelector', { nodeId: rootId, selector: inputSelector }, target, 20000)
      const nodeId = query && query.result ? query.result.nodeId : null
      if (!nodeId) throw new Error('未找到 ' + inputSelector)
      await cdp('DOM.setFileInputFiles', { nodeId, files: [path] }, target, 20000)
      await evaluate(target, `(function(){ const inputs = [...document.querySelectorAll(${JSON.stringify(inputSelector)})]; const input = inputs[inputs.length - 1]; if (!input) return false; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`)
      const verdict = await acceptedNow()
      if (verdict.ok) {
          const saveState = await awaitInPage(target, saveReadyExpr, 17000).catch(() => null)
          return `已上传 ${path}（方式：direct-node-inject）；files=${verdict.after.files}，图片 ${before.images}→${verdict.after.images}，保存可用=${saveState && saveState.enabled ? '是' : '否'}`
                  }
      failures.push('direct-node-inject 组件未接收')
    } catch (error) {
      failures.push('direct-node: ' + String(error && error.message || error).slice(0, 100))
    }

    throw new Error('UPLOAD_NOT_ACCEPTED（' + failures.join('；') + '）。页面可能已失活，请换新标签页或刷新后重试。')
  }

  reg('edge_dom_requests', '读取页面内已被记录的 fetch/XHR 请求（method/url/状态/请求体；detail 模式附请求头、响应头、响应体），用于发现并复现后端接口。配合 batch 自动注入的跟踪器。', {
    type: 'object', properties: {
      urlContains: { type: 'string', description: '标签页地址中的一段文本（或 tabId）' },
      tabId: { type: 'string', description: '标签页 id' },
      filter: { type: 'string', description: '只返回 URL 含该子串的请求' },
      url: { type: 'string', description: 'filter 的别名（与 edge_dom_request_detail / edge_dom_replay 一致）' },
      max: { type: 'string', description: '最多返回条数，默认 20' },
      detail: { type: 'string', description: '"true" 时附带请求头/响应头/响应体（默认只给一行摘要）' },
      bodyMax: { type: 'string', description: 'detail 模式下响应体最多字符数，默认 600' },
      clear: { type: 'string', description: 'true 时返回后清空记录' },
    }, required: [], additionalProperties: false,
  }, async (args) => {
    const target = targetOf(args)
    const filter = typeof args.filter === 'string' && args.filter ? args.filter.slice(0, 200) : (typeof args.url === 'string' ? args.url.slice(0, 200) : '')
    const max = typeof args.max === 'string' && args.max.trim() ? Math.min(Math.max(Number.parseInt(args.max, 10), 1), 120) : 20
    const clear = args.clear === 'true'
    const detail = args.detail === 'true'
    const bodyMax = Number.isFinite(Number(args.bodyMax)) && Number(args.bodyMax) > 0 ? Math.min(Number(args.bodyMax), 8000) : 600
    const injected = await injectRequestTracker(target).catch(() => null)
    const expression = `(function(){ var s = window.__dshTracker; if (!s) return { ok: false, error: '未注入跟踪器（页面可能刚刷新，重试一次即可）' }; var list = s.reqs.slice(); ${filter ? `list = list.filter(function (r) { return String(r.url || '').indexOf(${JSON.stringify(filter)}) >= 0 });` : ''} list = list.slice(-${max}); var out = list.map(function (r) { return { m: r.method || 'GET', s: r.status, u: String(r.url || '').slice(0, 400), b: r.body ? String(r.body).slice(0, 2000) : '', rh: r.reqHeaders || null, sh: r.resHeaders || null, t: r.resType || '', rs: r.res == null ? null : String(r.res), ms: r.ms || 0 }; }); ${clear ? 's.reqs = [];' : ''} return { ok: true, count: out.length, list: out, total: s.reqs.length, ver: s.v || 1 }; })()`
    const value = await evaluate(target, expression)
    if (!value || value.ok === false) throw new Error(String(value && value.error || '读取失败'))
    const stale = !(value.ver >= 2) || injected === 'v1'
    const lines = (value.list || []).map((r) => {
      const head = r.m + ' ' + (r.s || '?') + ' ' + String(r.u || '').slice(0, 160) + (r.b ? ' BODY=' + String(r.b).slice(0, 160) : '')
      if (!detail) return head
      const extra = []
      if (r.rh && Object.keys(r.rh).length) extra.push('    REQ_H ' + JSON.stringify(r.rh))
      if (r.sh && Object.keys(r.sh).length) extra.push('    RES_H ' + JSON.stringify(r.sh))
      if (r.rs != null) extra.push('    RES ' + String(r.rs).slice(0, bodyMax))
      return extra.length ? head + '\n' + extra.join('\n') : head + '\n    （该条没有捕获到响应头/响应体）'
    })
    if (!lines.length) {
      if (filter && value.total > 0) return '没有匹配 "' + filter + '" 的请求（本页已记录 ' + value.total + ' 条，可去掉 filter 再查一次）。'
      return '没有记录到请求（先在页面上触发一次操作）。'
    }
    const note = stale ? '\n注：本页跟踪器为旧版（v1），响应头/响应体要等页面重新加载或重新导航后才开始记录。' : ''
    return '共 ' + lines.length + ' 条' + (detail ? '（detail 模式）' : '') + '：\n' + lines.join('\n') + note
  })

  const pickTrackedRequest = async (target, { url = '', index = 1 } = {}) => {
    const expression = `(function(){ var s = window.__dshTracker; if (!s) return { ok: false, error: '未注入跟踪器（页面可能刚刷新，重试一次即可）' }; var list = s.reqs.slice(); ${url ? `list = list.filter(function (r) { return String(r.url || '').indexOf(${JSON.stringify(url)}) >= 0 });` : ''} if (!list.length) return { ok: true, rec: null, total: 0 }; var picked = list[list.length - ${index}]; if (!picked) return { ok: true, rec: null, total: list.length }; return { ok: true, total: list.length, rec: { kind: picked.kind, m: picked.method || 'GET', s: picked.status, u: String(picked.url || ''), body: picked.body ? String(picked.body).slice(0, 4000) : '', rh: picked.reqHeaders || null, sh: picked.resHeaders || null, t: picked.resType || '', rs: picked.res == null ? null : String(picked.res), ms: picked.ms || 0, resUrl: picked.resUrl || '', error: picked.error || null } }; })()`
    const value = await evaluate(target, expression)
    if (!value || value.ok === false) throw new Error(String(value && value.error || '读取请求失败'))
    return value
  }

  reg('edge_dom_request_detail', '取一条已记录请求的完整细节（请求头、请求体、响应头、响应体、耗时、响应类型），可选把响应体写到文件。index=1 表示最新一条。', {
    type: 'object', properties: {
      urlContains: { type: 'string', description: '标签页地址中的一段文本（或用 tabId）' },
      tabId: { type: 'string', description: '标签页 id' },
      url: { type: 'string', description: '只在这类 URL（含该子串）里挑选，例如 /api/order' },
      index: { type: 'string', description: '倒数第几条，默认 1（最新一条）' },
      bodyMax: { type: 'string', description: '响应体最多字符数，默认 4000，上限 6000' },
      saveTo: { type: 'string', description: '可选：把响应体写成该路径的文件（UTF-8）' },
      allowOutsideRoots: { type: 'string', description: 'saveTo 在白名单目录之外时需要 "true"' },
    }, required: [], additionalProperties: false,
  }, async (a) => {
    const target = targetOf(a)
    const url = typeof a.url === 'string' ? a.url.slice(0, 200) : ''
    const index = Number.isFinite(Number(a.index)) && Number(a.index) > 0 ? Math.min(Number(a.index), 120) : 1
    const bodyMax = Number.isFinite(Number(a.bodyMax)) && Number(a.bodyMax) > 0 ? Math.min(Number(a.bodyMax), 6000) : 4000
    const injected = await injectRequestTracker(target).catch(() => null)
    const picked = await pickTrackedRequest(target, { url, index })
    if (!picked.rec) throw new Error(picked.total ? ('没有倒数第 ' + index + ' 条请求（本页共 ' + picked.total + ' 条）') : '没有匹配的请求记录（先在页面触发一次操作）。')
    const r = picked.rec
    const out = []
    out.push('请求：' + r.m + ' ' + (r.s || '?') + ' ' + r.u + (r.resUrl && r.resUrl !== r.u ? '\n  最终地址：' + r.resUrl : ''))
    out.push('类型：' + (r.kind || 'fetch') + '　耗时 ' + (r.ms || 0) + 'ms' + (r.t ? '　响应类型 ' + r.t : '') + (r.error ? '　错误：' + r.error : ''))
    out.push('请求头：' + (r.rh && Object.keys(r.rh).length ? JSON.stringify(r.rh) : '（无）'))
    out.push('请求体：' + (r.body ? String(r.body) : '（无）'))
    out.push('响应头：' + (r.sh && Object.keys(r.sh).length ? JSON.stringify(r.sh) : '（无）'))
    out.push(r.rs == null ? '响应体：未捕获（旧版跟踪器，或二进制/超 2MB 响应）' : '响应体（最多 ' + bodyMax + ' 字符）：\n' + String(r.rs).slice(0, bodyMax))
    if (injected === 'v1') out.push('注：本页跟踪器为旧版（v1），响应头/响应体要等页面重新加载或重新导航后才记录。')
    if (typeof a.saveTo === 'string' && a.saveTo.trim()) {
      if (r.rs == null) throw new Error('该条没有捕获到响应体，无法保存。')
      const file = assertLocalPath(a.saveTo, { allowOutside: a.allowOutsideRoots === 'true', label: 'saveTo' }).abs
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, String(r.rs), 'utf-8')
      out.push('已保存响应体：' + file + '（' + Buffer.byteLength(String(r.rs), 'utf-8') + ' 字节）')
    }
    return out.join('\n')
  })

  reg('edge_dom_replay', '把已记录的一条请求原样重发（复用其 method / 请求头 / 请求体，cookie 由页面自动带），返回状态码与响应体片段。非 GET/HEAD 必须显式 allowWrite:"true"。', {
    type: 'object', properties: {
      urlContains: { type: 'string', description: '标签页地址中的一段文本（或用 tabId）' },
      tabId: { type: 'string', description: '标签页 id' },
      url: { type: 'string', description: '只在这类 URL（含该子串）里挑选' },
      index: { type: 'string', description: '倒数第几条，默认 1（最新一条）' },
      allowWrite: { type: 'string', description: '非 GET/HEAD 的重放必须传 "true"（防止误提交写操作）' },
      body: { type: 'string', description: '可选：覆盖原来的请求体' },
      headers: { type: 'string', description: '可选：额外请求头，JSON 字符串，例如 {"x-tenant":"a"}' },
      maxChars: { type: 'string', description: '响应体最多返回字符数，默认 2000，上限 20000' },
    }, required: [], additionalProperties: false,
  }, async (a) => {
    const target = targetOf(a)
    const url = typeof a.url === 'string' ? a.url.slice(0, 200) : ''
    const index = Number.isFinite(Number(a.index)) && Number(a.index) > 0 ? Math.min(Number(a.index), 120) : 1
    const allowWrite = a.allowWrite === 'true'
    const maxChars = Number.isFinite(Number(a.maxChars)) && Number(a.maxChars) > 0 ? Math.min(Number(a.maxChars), 20000) : 2000
    let extraHeaders = {}
    if (typeof a.headers === 'string' && a.headers.trim()) {
      try { extraHeaders = JSON.parse(a.headers) } catch { throw new Error('headers 必须是 JSON 字符串。') }
      if (!extraHeaders || typeof extraHeaders !== 'object' || Array.isArray(extraHeaders)) throw new Error('headers 必须是 JSON 对象。')
    }
    const bodyOverride = typeof a.body === 'string' ? a.body : null
    await injectRequestTracker(target).catch(() => null)
    const expression = `(async function(){ var s = window.__dshTracker; if (!s) return { ok: false, error: '未注入跟踪器（页面可能刚刷新，重试一次即可）' }; var list = s.reqs.slice(); ${url ? `list = list.filter(function (r) { return String(r.url || '').indexOf(${JSON.stringify(url)}) >= 0 });` : ''} if (!list.length) return { ok: false, error: '没有匹配的请求记录（先在页面触发一次操作）' }; var rec = list[list.length - ${index}]; if (!rec) return { ok: false, error: '没有倒数第 ${index} 条请求（共 ' + list.length + ' 条）' }; var method = String(rec.method || 'GET').toUpperCase(); var write = ${allowWrite}; if (method !== 'GET' && method !== 'HEAD' && !write) return { ok: false, code: 'WRITE_BLOCKED', method: method, url: String(rec.url || '') }; var drop = { host: 1, 'content-length': 1, cookie: 1, origin: 1, referer: 1, connection: 1, 'accept-encoding': 1, 'transfer-encoding': 1, 'if-none-match': 1, 'if-modified-since': 1, 'if-range': 1, range: 1 }; var h = {}; var src = rec.reqHeaders || {}; Object.keys(src).forEach(function (k) { if (!drop[String(k).toLowerCase()]) h[k] = src[k] }); var extra = ${JSON.stringify(extraHeaders)}; Object.keys(extra).forEach(function (k) { h[k] = extra[k] }); var body = ${JSON.stringify(bodyOverride)}; if (body === null) body = rec.body ? rec.body : undefined; if (typeof body === 'string' && body.indexOf('[不可重放 body') === 0) return { ok: false, code: 'BODY_NOT_REPLAYABLE', method: method, url: String(rec.url || '') }; if (method === 'GET' || method === 'HEAD') body = undefined; var t0 = Date.now(); var res; try { res = await fetch(rec.url, { method: method, headers: h, body: body, credentials: 'include', cache: 'no-store' }) } catch (e) { return { ok: false, code: 'FETCH_ERROR', method: method, url: String(rec.url || ''), msg: String((e && e.message) || e) } } var txt = ''; try { txt = await res.text() } catch (e) { txt = '[' + String(e && e.message || e) + ']' } return { ok: true, status: res.status, ms: Date.now() - t0, type: (res.headers && res.headers.get('content-type')) || '', len: txt.length, txt: txt.slice(0, ${maxChars}), method: method }; })()`
    const value = await evaluate(target, expression, 60000, { retry: false })
    if (!value || value.ok === false || value.status === undefined) {
      if (value && value.code === 'WRITE_BLOCKED') throw new Error('WRITE_BLOCKED：重放 ' + value.method + ' ' + value.url + ' 属于写操作，必须显式传 allowWrite:"true"。')
      if (value && value.code === 'BODY_NOT_REPLAYABLE') throw new Error('BODY_NOT_REPLAYABLE：该请求的 body 是 FormData/Blob 等非字符串类型，无法原样重发；请用 edge_dom_fetch 手工构造请求。')
      if (value && value.code === 'FETCH_ERROR') throw new Error('重放 ' + value.method + ' ' + value.url + ' 失败：' + value.msg + '（页面或网络拒绝了该请求，常见于网关拦截、跨域无 CORS、地址不可达；这类请求建议直接在页面上操作触发）')
      if (value && value.error) throw new Error(String(value.error))
      if (!value || value.status === undefined) throw new Error('重放没有得到有效响应：' + JSON.stringify(value).slice(0, 240))
      throw new Error('重放失败')
    }
    const emptyNote = value.status === 304 || value.len === 0 ? '\n注：状态 ' + value.status + ' 未返回响应体（缓存命中/条件请求/204 等），服务端不一定真的执行了该请求。' : ''
    return '已重放 ' + value.method + ' → ' + value.status + '（' + value.ms + 'ms' + (value.type ? '，' + value.type : '') + '，' + value.len + ' 字符）\n' + value.txt + emptyNote
  })

  reg('edge_dom_eval_file', '在页面上下文执行一个本地 JS 文件（文件里写 return 返回值），可通过 args 传参；避免超长表达式，适合业务脚本。', {
    type: 'object', properties: {
      urlContains: { type: 'string', description: '标签页地址中的一段文本（或用 tabId）' },
      tabId: { type: 'string', description: '标签页 id' },
      path: { type: 'string', description: '本地 JS 文件绝对路径' },
      args: { type: 'string', description: 'JSON 字符串，脚本里用 __args 访问' },
      attachPath: { type: 'string', description: '可选：本地文件路径，内容以 base64 注入脚本的 __fileBase64（另有 __fileName/__fileType）' },
      timeoutMs: { type: 'string', description: '超时毫秒，默认 20000；最大 240000（扩展侧上限，宿主工具层预算 300000）' },
      allowOutsideRoots: { type: 'string', description: 'true 时允许读取白名单目录（cwd、D:\\agentWork、D:\\code、D:\\repo、~/.dsh、~/Documents、TEMP）以外的文件；默认拒绝' },
    }, required: ['path'], additionalProperties: false,
  }, async (a) => {
    const target = targetOf(a)
    const allowOutside = a.allowOutsideRoots === 'true'
    const script = assertLocalPath(a.path, { allowOutside, label: 'path' })
    const scriptSize = (await stat(script.abs)).size
    if (scriptSize > 2 * 1024 * 1024) throw new Error('脚本文件过大（上限 2MB）：' + script.abs + '（' + Math.round(scriptSize / 1024) + ' KB）')
    const code = await readFile(script.abs, 'utf-8')
    let parsedArgs = {}
    if (typeof a.args === 'string' && a.args.trim()) { try { parsedArgs = JSON.parse(a.args) } catch { throw new Error('args 必须是 JSON。') } }
    const timeout = Number.isFinite(Number(a.timeoutMs)) && Number(a.timeoutMs) > 0 ? Number(a.timeoutMs) : 20000
    if (timeout > EVAL_FILE_MAX_TIMEOUT) throw new Error('timeoutMs 最大 ' + EVAL_FILE_MAX_TIMEOUT + '（扩展侧上限；宿主工具层预算 300000ms）：请把长任务拆成多次调用，或改用接口脚本（页面内 fetch，不依赖 UI 等待）。')
    let attach = {}
    if (typeof a.attachPath === 'string' && a.attachPath.trim()) {
      const attachFile = assertLocalPath(a.attachPath, { allowOutside, label: 'attachPath' })
      const attachSize = (await stat(attachFile.abs)).size
      if (attachSize > 12 * 1024 * 1024) throw new Error('附件过大（上限 12MB）：' + attachFile.abs + '（' + Math.round(attachSize / 1024) + ' KB）')
      const bytes = await readFile(attachFile.abs)
      const ext = (a.attachPath.split('.').pop() || 'png').toLowerCase()
      const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png'
      attach = { __fileBase64: bytes.toString('base64'), __fileName: a.attachPath.split(/[\\/]/).pop(), __fileType: mime }
    }
    await ensureActive(target)
    const expression = `(async () => { const __args = ${JSON.stringify(parsedArgs)}; const __fileBase64 = ${JSON.stringify(attach.__fileBase64 || '')}; const __fileName = ${JSON.stringify(attach.__fileName || '')}; const __fileType = ${JSON.stringify(attach.__fileType || '')}; ${code} })()`
    // 走 evaluate() 而不是裸 cdp()：桥接错误（NO_TAB_FOR/413 等）会如实上抛，不再打印 null
    const result = await evaluate(target, expression, timeout, { retry: false, allowNull: true })
    return typeof result === 'object' && result !== null ? JSON.stringify(result).slice(0, 2000) : String(result ?? 'null').slice(0, 2000)
  })

  reg('edge_dom_fetch', '在页面上下文里用同源凭据发起 HTTP 请求（走页面 cookie，绕开 UI），返回状态与文本，适合直接读接口。', {
    type: 'object', properties: {
      urlContains: { type: 'string', description: '标签页地址中的一段文本（也可以用 tabId）' },
      tabId: { type: 'string', description: '标签页 id（与 urlContains 二选一）' },
      url: { type: 'string', description: '要请求的地址（绝对或与页面同源的相对路径）' },
      method: { type: 'string', description: 'GET（默认）/ POST / PUT / DELETE' },
      body: { type: 'string', description: '请求体（JSON 字符串或表单串）' },
      headers: { type: 'string', description: 'JSON 字符串形式的请求头' },
      maxChars: { type: 'string', description: '最多返回多少字符，默认 2000' },
      timeoutMs: { type: 'string', description: '超时毫秒，默认 20000（长接口可调大）' },
      allowWrite: { type: 'string', description: 'true 时才允许 POST/PUT/DELETE；默认只允许 GET/HEAD' },
    }, required: ['url'], additionalProperties: false,
  }, async (args) => {
    const target = targetOf(args)
    const url = typeof args.url === 'string' ? args.url.trim() : ''
    if (!url || url.length > 3000) throw new Error('url 不能为空。')
    const method = (typeof args.method === 'string' && args.method.trim() ? args.method.trim().toUpperCase() : 'GET')
    if (!['GET', 'HEAD'].includes(method) && args.allowWrite !== 'true') {
      throw new Error('安全限制：' + method + ' 是写操作，需要显式传 allowWrite="true" 才会发出（防止被页面内容诱导改动后端数据）。')
    }
    const body = typeof args.body === 'string' ? args.body.slice(0, 200000) : ''
    let headers = {}
    if (typeof args.headers === 'string' && args.headers.trim()) {
      try { headers = JSON.parse(args.headers) } catch { throw new Error('headers 必须是 JSON 字符串。') }
    }
    const limit = typeof args.maxChars === 'string' && args.maxChars.trim() ? Math.min(Math.max(Number.parseInt(args.maxChars, 10), 100), 200000) : 2000
    const fetchTimeout = Number.isFinite(Number(args.timeoutMs)) && Number(args.timeoutMs) > 0 ? Math.min(Number(args.timeoutMs), 240000) : 20000
    const expression = `(async () => { const t0 = Date.now(); try { const res = await fetch(${JSON.stringify(url)}, { method: ${JSON.stringify(method)}, credentials: 'include', headers: ${JSON.stringify(headers)}, ${body ? `body: ${JSON.stringify(body)},` : ''} }); const text = await res.text(); return { ok: res.ok, status: res.status, ms: Date.now() - t0, text: text.slice(0, ${limit}) }; } catch (e) { return { ok: false, status: 0, ms: Date.now() - t0, text: 'ERR: ' + String(e && e.message || e) }; } })()`
    const value = await evaluate(target, expression, fetchTimeout, { retry: false })
    const status = value?.status ?? 0
    const ms = value?.ms ?? 0
    const text = String(value?.text ?? '')
    return `HTTP ${status}（${ms}ms）\n${text}`
  })

  reg('edge_dom_open', '在真实 Edge 里后台打开一个新标签页（不激活、不抢焦点），返回 tabId 与匹配串；比 edge_open_site 快得多（约 0.1s）。', {
    type: 'object', properties: {
      url: { type: 'string', description: '要打开的完整 https 地址' },
      token: { type: 'string', description: '可选区分串，会拼成 ?dsh=<token>（放在 hash 之前）' },
    }, required: ['url'], additionalProperties: false,
  }, async (args) => {
    const base = typeof args.url === 'string' ? args.url.trim() : ''
    if (!/^https:\/\//i.test(base) || base.length > 2000) throw new Error('url 必须是 https 地址。')
    const token = typeof args.token === 'string' ? args.token.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) : ''
    let target = base
    if (token) {
      const [beforeHash, hash = ''] = base.split('#')
      // 已带 dsh 参数时先删除，避免拼出 ?dsh=a&dsh=b
      const cleaned = beforeHash.replace(/([?&])dsh=[^&]*&?/g, '$1')
      const sep = cleaned.includes('?') ? (/[?&]$/.test(cleaned) ? '' : '&') : '?'
      target = cleaned + sep + 'dsh=' + token + (hash ? '#' + hash : '')
    }
    const opened = await call('dsh.openTab', { url: target }, '', 15000)
    const tabId = opened?.result?.tabId ?? opened?.result?.result?.tabId ?? null
    if (!tabId) throw new Error('打开标签页失败：' + JSON.stringify(opened).slice(0, 200))
    return `已后台打开标签页 tabId=${tabId}。后续用 tabId=${tabId}（或 urlContains="${token ? 'dsh=' + token : target.split('#')[0]}"）操作它。`
  })

  reg('edge_dom_ping', '列出当前真实 Edge 的所有标签页（id、标题、地址）。用 chrome.debugger 连接，不激活窗口、不抢焦点。', {
    type: 'object', properties: {}, additionalProperties: false,
  }, async () => {
    const value = await call('dsh.ping', {}, '', 3000)
    const tabs = value?.result?.tabs ?? value?.result?.result?.tabs ?? []
    const extVersion = value?.result?.extVersion ?? value?.result?.result?.extVersion ?? ''
    const suffix = extVersion ? `\n\n扩展版本：${extVersion}（DSH Edge Bridge）` : ''
    if (!tabs.length) return '没有取到标签页；请确认扩展已加载、且 DSH 桥接服务在运行。' + suffix
    return tabs.map((tab, index) => `${index + 1}. [id=${tab.id}] ${tab.title || '(无标题)'}\n   ${tab.url}`).join('\n') + suffix
  })

  reg('edge_dom_read', '通过扩展读取指定的真实 Edge 标签页文本（不激活窗口）。可用 selector 只读某个区域，用 maxChars 限制返回长度。', {
    type: 'object', properties: {
      urlContains: { type: 'string', description: '标签页地址中的一段文本（与 tabId 二选一）' },
      tabId: { type: 'string', description: '标签页 id（edge_dom_ping 的 [id=...]）；与 urlContains 二选一，给了 tabId 更稳' },
      selector: { type: 'string', description: '可选：只读该 CSS 选择器对应的区域' },
      maxChars: { type: 'string', description: '最多返回多少字符，默认 20000' },
    }, required: [], additionalProperties: false,
  }, async (args) => {
    const urlContains = targetOf(args)
    const selector = typeof args.selector === 'string' ? args.selector.slice(0, 400) : ''
    const raw = typeof args.maxChars === 'string' && args.maxChars.trim() ? Number.parseInt(args.maxChars.trim(), 10) : 20000
    const limit = Number.isFinite(raw) ? Math.min(Math.max(raw, 50), 120000) : 20000
    const data = await evaluate(urlContains, `(function(){ var norm = function (v) { return (v || '').replace(/\\s+/g, ' ').trim() }; var selector = ${JSON.stringify(selector)}; var el = selector ? document.querySelector(selector) : (document.body || document.documentElement); var text = norm(el ? el.innerText : ''); return { title: document.title, url: location.href, length: text.length, text: text.slice(0, ${limit}) }; })()`)
    return `标题：${data.title}\n地址：${data.url}\n字符数：${data.length}\n----\n${data.text}`
  })

  reg('edge_dom_click', '通过扩展点击元素（CDP 受信任鼠标事件，不激活窗口）。可用 waitFor 同步等待点击后的结果，省一次往返。', {
    type: 'object', properties: {
      urlContains: { type: 'string', description: '标签页地址中的一段文本（与 tabId 二选一）' },
      tabId: { type: 'string', description: '标签页 id（edge_dom_ping 的 [id=...]）；与 urlContains 二选一，给了 tabId 更稳' },
      text: { type: 'string', description: '要点击元素的可见文本（精确优先，其次包含）' },
      selector: { type: 'string', description: 'CSS 选择器；与 text 二选一，selector 优先' },
      waitForSelector: { type: 'string', description: '可选：点击后等待该选择器出现' },
      waitForText: { type: 'string', description: '可选：点击后等待该文本出现' },
      waitTimeoutMs: { type: 'string', description: '等待上限毫秒，默认 5000' },
      waitEnabled: { type: 'string', description: 'true 时先等目标变可用再点（保存类按钮必用）' },
    }, required: [], additionalProperties: false,
  }, async (args) => {
    const urlContains = targetOf(args)
    const text = typeof args.text === 'string' ? args.text.slice(0, 200) : ''
    const selector = typeof args.selector === 'string' ? args.selector.slice(0, 400) : ''
    if (!text && !selector) throw new Error('请给出 text 或 selector。')
    const wait = { selector: typeof args.waitForSelector === 'string' ? args.waitForSelector.slice(0, 400) : '', text: typeof args.waitForText === 'string' ? args.waitForText.slice(0, 200) : '', timeoutMs: args.waitTimeoutMs ? Number.parseInt(args.waitTimeoutMs, 10) : 5000 }
    return await actClick(urlContains, { selector, text, waitFor: (wait.selector || wait.text) ? wait : null, waitEnabled: args.waitEnabled === 'true' })
  })

  reg('edge_dom_hover', '在指定真实 Edge 标签页里把 CDP 鼠标移到元素上（触发 hover 菜单），不激活窗口。', {
    type: 'object', properties: {
      urlContains: { type: 'string', description: '标签页地址中的一段文本（与 tabId 二选一）' },
      tabId: { type: 'string', description: '标签页 id（edge_dom_ping 的 [id=...]）；与 urlContains 二选一，给了 tabId 更稳' },
      text: { type: 'string', description: '目标元素文本' },
      selector: { type: 'string', description: '目标元素 CSS 选择器' },
    }, required: [], additionalProperties: false,
  }, async (args) => {
    const urlContains = targetOf(args)
    const text = typeof args.text === 'string' ? args.text.slice(0, 200) : ''
    const selector = typeof args.selector === 'string' ? args.selector.slice(0, 400) : ''
    if (!text && !selector) throw new Error('请给出 text 或 selector。')
    const point = await evaluate(urlContains, PICK_TARGET(selector, text)).catch(() => null)
    if (point && point.notClickable) throw new Error('没有找到可悬停元素（只接受可点击/可聚焦元素）。')
    if (!point) throw new Error('没有找到目标元素（也可能该标签页已不存在）：' + (selector || text))
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none' }, urlContains, 10000)
    await sleep(150)
    return `已悬停 <${point.tag}>「${point.text}」`
  })

  reg('edge_dom_fill', '给输入框写值并触发 input/change（原生 setter，兼容 Vue/React；不激活窗口、不发键盘）。', {
    type: 'object', properties: {
      urlContains: { type: 'string', description: '标签页地址中的一段文本（与 tabId 二选一）' },
      tabId: { type: 'string', description: '标签页 id（edge_dom_ping 的 [id=...]）；与 urlContains 二选一，给了 tabId 更稳' },
      selector: { type: 'string', description: '输入框 CSS 选择器；省略时取页面上最后一个可见输入框' },
      value: { type: 'string', description: '要写入的文本（可含换行）' },
    }, required: ['value'], additionalProperties: false,
  }, async (args) => actFill(targetOf(args), { selector: typeof args.selector === 'string' ? args.selector.slice(0, 400) : '', value: typeof args.value === 'string' ? args.value : '' }))

  reg('edge_dom_select', '在自绘下拉里按选项文本选择：点开 → 点选项 → 回读显示值。内部用条件轮询代替固定等待。', {
    type: 'object', properties: {
      urlContains: { type: 'string', description: '标签页地址中的一段文本（与 tabId 二选一）' },
      tabId: { type: 'string', description: '标签页 id（edge_dom_ping 的 [id=...]）；与 urlContains 二选一，给了 tabId 更稳' },
      triggerSelector: { type: 'string', description: '下拉容器的 CSS 选择器' },
      label: { type: 'string', description: '表单字段标签文本（如“年级”）；与 triggerSelector 二选一，label 优先' },
      option: { type: 'string', description: '要选中的选项文本（可只给关键片段）' },
      fast: { type: 'string', description: 'true 时不回读显示值（更快，适合批量里后接校验步骤）' },
    }, required: ['option'], additionalProperties: false,
  }, async (args) => actSelect(targetOf(args), { label: typeof args.label === 'string' ? args.label.trim().slice(0, 40) : '', triggerSelector: typeof args.triggerSelector === 'string' ? args.triggerSelector.slice(0, 400) : '', option: typeof args.option === 'string' ? args.option.trim().slice(0, 100) : '', fast: args.fast === 'true' }))

  reg('edge_dom_upload', '把本地文件塞进页面 file input：优先拦截文件选择器，失败自动注入并补发 input/change，回读确认。', {
    type: 'object', properties: {
      urlContains: { type: 'string', description: '标签页地址中的一段文本（与 tabId 二选一）' },
      tabId: { type: 'string', description: '标签页 id（edge_dom_ping 的 [id=...]）；与 urlContains 二选一，给了 tabId 更稳' },
      path: { type: 'string', description: '本地文件绝对路径' },
      triggerText: { type: 'string', description: '触发上传的按钮文本，例如“选择图片”' },
      triggerSelector: { type: 'string', description: '触发上传的按钮 CSS 选择器' },
      inputSelector: { type: 'string', description: '兜底注入用的 file input 选择器，默认 input[type=file]' },
      fast: { type: 'string', description: 'true 时上传后不回读预览（更快）' },
    }, required: ['path'], additionalProperties: false,
  }, async (args) => {
    const urlContains = targetOf(args)
    const filePath = typeof args.path === 'string' ? args.path : ''
    if (!filePath) throw new Error('请给出本地文件路径。')
    const triggerText = typeof args.triggerText === 'string' ? args.triggerText.slice(0, 100) : ''
    const triggerSelector = typeof args.triggerSelector === 'string' ? args.triggerSelector.slice(0, 400) : ''
    if (!triggerText && !triggerSelector) throw new Error('请给出 triggerText 或 triggerSelector。')
    return await actUpload(urlContains, { path: filePath, triggerText, triggerSelector, inputSelector: typeof args.inputSelector === 'string' && args.inputSelector ? args.inputSelector.slice(0, 400) : 'input[type="file"]', fast: args.fast === 'true' })
  })

  reg('edge_dom_wait', '等待标签页里出现某个选择器或文本（条件轮询，不激活窗口），超时返回失败。', {
    type: 'object', properties: {
      urlContains: { type: 'string', description: '标签页地址中的一段文本（与 tabId 二选一）' },
      tabId: { type: 'string', description: '标签页 id（edge_dom_ping 的 [id=...]）；与 urlContains 二选一，给了 tabId 更稳' },
      text: { type: 'string', description: '等待出现的文本' },
      selector: { type: 'string', description: '等待出现的 CSS 选择器' },
      timeoutMs: { type: 'string', description: '超时毫秒数，默认 15000，最大 120000' },
    }, required: [], additionalProperties: false,
  }, async (args) => {
    const urlContains = targetOf(args)
    const text = typeof args.text === 'string' ? args.text.slice(0, 200) : ''
    const selector = typeof args.selector === 'string' ? args.selector.slice(0, 400) : ''
    if (!text && !selector) throw new Error('请给出 text 或 selector。')
    const raw = typeof args.timeoutMs === 'string' && args.timeoutMs.trim() ? Number.parseInt(args.timeoutMs.trim(), 10) : 15000
    const budget = Number.isFinite(raw) ? Math.min(Math.max(raw, 1000), 120000) : 15000
    await waitSomething(urlContains, { selector, text, timeoutMs: budget })
    return `已出现：${selector || text}`
  })

  reg('edge_dom_navigate', '让现有标签页跳转到新地址（Page.navigate），并等文档就绪后返回，不激活窗口。', {
    type: 'object', properties: {
      urlContains: { type: 'string', description: '用于定位现有标签页的地址片段（与 tabId 二选一）' },
      tabId: { type: 'string', description: '标签页 id（与 urlContains 二选一）' },
      url: { type: 'string', description: '要打开的完整 https 地址' },
      waitUntilReady: { type: 'string', description: 'true（默认）等 load 完成；false 立即返回' },
    }, required: ['url'], additionalProperties: false,
  }, async (args) => {
    const urlContains = targetOf(args)
    const url = typeof args.url === 'string' ? args.url.trim() : ''
    if (!/^https:\/\//i.test(url) || url.length > 2000) throw new Error('url 必须是 https 地址。')
    if (args.waitUntilReady !== 'false') {
      const landed = await navigateChecked(urlContains, url, 8000)
      await injectRequestTracker(urlContains).catch(() => null)
      return '已跳转到 ' + (landed || url)
    }
    const navigated = await call('Page.navigate', { url }, urlContains, 20000)
    if (navigated && navigated.ok === false) throw new Error('桥接调用失败：' + String(navigated.error || 'BRIDGE_ERROR').slice(0, 200))
    const navError = navigated?.result?.errorText ?? navigated?.errorText ?? ''
    if (navError) throw new Error('导航失败：' + String(navError).slice(0, 200))
    return '已发起跳转到 ' + url
  })

  reg('edge_dom_batch', '一次调用内顺序执行多个 DOM 动作（点击/填写/下拉/上传/等待/跳转），每步内部用条件轮询；大幅减少往返次数，比逐个工具调用快 3~5 倍。steps 为 JSON 数组，元素形如 {"op":"click","text":"..."}。', {
    type: 'object', properties: {
      urlContains: { type: 'string', description: '标签页地址中的一段文本（与 tabId 二选一）' },
      tabId: { type: 'string', description: '标签页 id（edge_dom_ping 返回的 [id=...]）；指定后不再依赖 URL 匹配，最稳' },
      autoRecover: { type: 'string', description: '"true" 时失败后自动换新标签页重试（默认关闭；只重跑失败步及后续，不重放已成功的写操作）' },
      healthCheck: { type: 'string', description: '"true" 时批次开始前先做一次页面健康检查（默认关闭）' },
      appIdle: { type: 'string', description: '"false" 时跳过批次开始前的页面空闲等待（默认开启，最多约 20 秒）' },
      steps: { type: ['string', 'array'], description: 'JSON 数组（或其字符串形式）。op 支持：click(text|selector, waitForSelector/waitForText, trusted, waitEnabled, waitUrlChange, submitFallback)、fill(selector,value)、select(label|triggerSelector,option)、upload(path,triggerText|triggerSelector)、waitFor(selector|text,timeoutMs)、navigate(url)、eval(expression)' },
      stopOnError: { type: 'string', description: 'true（默认）遇错即停；false 继续并把错误写进结果' },
      noAnimations: { type: 'string', description: 'true 时注入 CSS 关闭页面过渡/动画，自绘组件响应更快（测试站上可省 100~300ms/次交互）' },
    }, required: ['steps'], additionalProperties: false,
  }, async (args) => {
    let urlContains = targetOf(args)
    let currentTarget = urlContains
    let steps = []
    const rawSteps = args.steps
    if (Array.isArray(rawSteps)) steps = rawSteps
    else if (rawSteps && typeof rawSteps === 'object' && Array.isArray(rawSteps.steps)) steps = rawSteps.steps
    else if (typeof rawSteps === 'string') { try { steps = JSON.parse(rawSteps) } catch { throw new Error('steps 必须是 JSON 数组字符串。') } }
    else throw new Error('steps 必须是 JSON 数组（或其字符串形式）。')
    if (!Array.isArray(steps) || steps.length === 0) throw new Error('steps 不能为空。')
    if (steps.length > 60) throw new Error('steps 最多 60 步。')
    const stopOnError = args.stopOnError !== 'false'
    const noAnimations = args.noAnimations === 'true'
    await ensureActive(currentTarget)
    if (args.healthCheck === 'true') await ensureHealthy(currentTarget).catch(() => null)
    if (args.appIdle !== 'false') { await injectRequestTracker(currentTarget); await awaitAppIdle(currentTarget, 20000) }
    if (noAnimations) await evaluate(currentTarget, `(function(){ var id = 'dsh-no-anim'; if (document.getElementById(id)) return true; var style = document.createElement('style'); style.id = id; style.textContent = 'html{scroll-behavior:auto!important} .elp-drawer,.elp-drawer__body,.elp-overlay,.base-form-drawer{transition:none!important;animation:none!important}'; document.head.appendChild(style); return true; })()`)
    const dispatchStep = async (step) => {
        if (step.op === 'click' && !step.text && !step.selector) throw new Error('click 步需要 text 或 selector（否则会点中页面最后一个元素）')
        if (step.op === 'fill' && !step.selector) throw new Error('fill 步需要 selector')
        if (step.op === 'click') return await actClick(currentTarget, { selector: typeof step.selector === 'string' ? step.selector.slice(0, 400) : '', text: typeof step.text === 'string' ? step.text.slice(0, 200) : '', waitFor: (step.waitForSelector || step.waitForText) ? { selector: step.waitForSelector, text: step.waitForText, timeoutMs: Number(step.timeoutMs) || 5000 } : null, trusted: step.trusted === true || step.trusted === 'true', waitEnabled: step.waitEnabled === true || step.waitEnabled === 'true', waitUrlChange: step.waitUrlChange === true || step.waitUrlChange === 'true', submitFallback: step.submitFallback === true || step.submitFallback === 'true' })
        else if (step.op === 'fill') return await actFill(currentTarget, { selector: typeof step.selector === 'string' ? step.selector.slice(0, 400) : '', value: typeof step.value === 'string' ? step.value : '' })
        else if (step.op === 'select') return await actSelect(currentTarget, { label: typeof step.label === 'string' ? step.label.slice(0, 40) : '', triggerSelector: typeof step.triggerSelector === 'string' ? step.triggerSelector.slice(0, 400) : '', option: typeof step.option === 'string' ? step.option.slice(0, 100) : '', fast: step.fast === true || step.fast === 'true' })
        else if (step.op === 'upload') return await actUpload(currentTarget, { path: typeof step.path === 'string' ? step.path : '', triggerText: typeof step.triggerText === 'string' ? step.triggerText.slice(0, 100) : '', triggerSelector: typeof step.triggerSelector === 'string' ? step.triggerSelector.slice(0, 400) : '', inputSelector: typeof step.inputSelector === 'string' && step.inputSelector ? step.inputSelector.slice(0, 400) : 'input[type="file"]', fast: step.fast === true || step.fast === 'true' })
        else if (step.op === 'waitFor') { await waitSomething(currentTarget, { selector: typeof step.selector === 'string' ? step.selector.slice(0, 400) : '', text: typeof step.text === 'string' ? step.text.slice(0, 200) : '', timeoutMs: Number(step.timeoutMs) || 15000 }); return '已出现' }
        else if (step.op === 'navigate') { const target = typeof step.url === 'string' ? step.url.trim() : ''; if (!/^https:\/\//i.test(target)) throw new Error('url 必须是 https'); await navigateChecked(currentTarget, target, 8000); await injectRequestTracker(currentTarget); await awaitAppIdle(currentTarget, 20000); return '已跳转 ' + target }
        else if (step.op === 'eval') { const expr = typeof step.expression === 'string' ? step.expression : ''; if (expr.length > 4000) throw new Error('eval 步表达式过长（' + expr.length + ' 字符，上限 4000），请改用 edge_dom_eval_file 跑脚本文件'); const value = await evaluate(currentTarget, expr || 'undefined'); return typeof value === 'string' ? value.slice(0, 300) : JSON.stringify(value).slice(0, 300) }
        else throw new Error('未知 op：' + String(step.op))

    }

    const runAll = async (startIndex = 0) => {
    const results = []
    for (let index = startIndex; index < steps.length; index++) {
      const step = steps[index] ?? {}
      const label = `#${index + 1} ${step.op ?? '?'}`
      const startedAt = Date.now()
      const defaultBudget = (step.op === 'upload' || step.op === 'select' || step.op === 'navigate') ? 45000 : 15000
      const budget = Number.isFinite(Number(step.stepTimeoutMs)) && Number(step.stepTimeoutMs) > 0 ? Number(step.stepTimeoutMs) : defaultBudget
      try {
        const stepBudget = budget
        const output = await Promise.race([
          dispatchStep(step),
          new Promise((_, reject) => setTimeout(() => reject(new Error('STEP_TIMEOUT ' + (step.op || '?') + ' 超过 ' + stepBudget + 'ms')), stepBudget)),
        ])
        results.push({ step: index + 1, op: step.op, ok: true, ms: Date.now() - startedAt, output: String(output).slice(0, 220) })
      } catch (error) {
        const message = String(error?.message ?? error).slice(0, 260)
        results.push({ step: index + 1, op: step.op, ok: false, ms: Date.now() - startedAt, error: message })
        // 步骤超时说明它可能还在页面上继续执行：必须停下整批，否则会和下一步并发写同一个页面
        if (stopOnError || /STEP_TIMEOUT/.test(message)) break
      }
    }
    return results
    }

    let results = await runAll()
    let recoveredByNewTab = false
    const RECOVERABLE = /OPTION_NOT_FOUND|UPLOAD_NOT_ACCEPTED|CDP_TIMEOUT|DRAWER_UNHEALTHY|NO_TAB_FOR|等待超时|没有找到/
    const failedStep = results.find((item) => !item.ok && RECOVERABLE.test(String(item.error || '')))
    if (failedStep && args.autoRecover === 'true') {
      try {
        const currentUrl = await evaluate(currentTarget, 'location.href').catch(() => '')
        if (currentUrl && /^https?:\/\//i.test(currentUrl)) {
          const opened = await call('dsh.openTab', { url: currentUrl }, '', 20000)
          const newTabId = opened?.result?.tabId ?? opened?.result?.result?.tabId ?? null
          if (newTabId) {
            const previousTarget = currentTarget
            currentTarget = '#tab:' + newTabId
            await awaitReady(currentTarget, 20000)
            await injectRequestTracker(currentTarget)
            await awaitAppIdle(currentTarget, 20000)
            const resumeFrom = Math.max(0, (failedStep?.step ?? 1) - 1)
            results = await runAll(resumeFrom)
            recoveredByNewTab = true
            if (typeof previousTarget === 'string' && previousTarget.startsWith('#tab:')) {
              await call('dsh.closeTab', { tabId: Number(previousTarget.slice(5)) }, '', 10000).catch(() => {})
            }
          }
        }
      } catch (error) {
        results.push({ step: results.length + 1, op: 'recover', ok: false, ms: 0, error: '自动换页失败：' + String(error?.message ?? error).slice(0, 160) })
      }
    }
    if (noAnimations) await evaluate(currentTarget, `(function(){ var style = document.getElementById('dsh-no-anim'); if (style) style.remove(); return true; })()`).catch(() => {})
    const okCount = results.filter((item) => item.ok).length
    const totalMs = results.reduce((sum, item) => sum + (item.ms ?? 0), 0)
    const lines = results.map((item) => `${item.ok ? '✓' : '✗'} ${item.step}.${item.op} (${item.ms}ms) ${item.ok ? item.output : item.error}`)
    const recoverSuffix = recoveredByNewTab ? '（失败后已自动换新标签页重跑）' : ''
    return `批次完成 ${okCount}/${results.length}，耗时 ${totalMs}ms${recoverSuffix}\n` + lines.join('\n')
  })

  reg('edge_dom_parallel', '【实验性，勿用于生产】并行多标签执行同一套步骤（例如批量打开并操作多个同构页面）：按 urlTemplate 为每个 item 开一个后台标签页（不激活），每个标签页内顺序执行 steps，多个标签页并发。步骤中的 {item} 会被替换。', {
    type: 'object', properties: {
      urlTemplate: { type: 'string', description: '目标地址模板，必须含 {item}，建议放在 query 里（如 https://site/?dsh={item}#/path），这样 SPA 换路由后仍能定位到该标签页' },
      items: { type: 'string', description: 'JSON 数组字符串，例如 ["a1","a2","a3"]' },
      steps: { type: 'string', description: 'JSON 数组字符串，步骤同 edge_dom_batch；text/value/selector/option/path 支持 {item}' },
      concurrency: { type: 'string', description: '并行标签页数，默认 5，最大 8' },
      closeTabs: { type: 'string', description: 'true（默认）跑完关闭标签页；false 保留便于人工检查' },
    }, required: ['urlTemplate', 'items', 'steps'], additionalProperties: false,
  }, async (args) => {
    const urlTemplate = typeof args.urlTemplate === 'string' ? args.urlTemplate : ''
    if (!/^https:\/\//i.test(urlTemplate) || urlTemplate.indexOf('{item}') < 0) throw new Error('urlTemplate 必须是含 {item} 的 https 地址。')
    let items = []
    let steps = []
    try { items = JSON.parse(typeof args.items === 'string' ? args.items : '[]') } catch { throw new Error('items 必须是 JSON 数组字符串。') }
    try { steps = JSON.parse(typeof args.steps === 'string' ? args.steps : '[]') } catch { throw new Error('steps 必须是 JSON 数组字符串。') }
    if (!Array.isArray(items) || items.length === 0) throw new Error('items 不能为空。')
    if (!Array.isArray(steps) || steps.length === 0) throw new Error('steps 不能为空。')
    if (items.length > 200) throw new Error('items 最多 200 个。')
    const rawConc = Number.parseInt(typeof args.concurrency === 'string' ? args.concurrency : '5', 10)
    const concurrency = Number.isFinite(rawConc) ? Math.min(Math.max(rawConc, 1), 8) : 5
    const closeTabs = args.closeTabs !== 'false'
    const subst = (value, item) => (typeof value === 'string' ? value.split('{item}').join(String(item)) : value)
    const substituteStep = (step, item) => {
      const output = {}
      for (const [key, value] of Object.entries(step)) output[key] = subst(value, item)
      return output
    }
    const startedAt = Date.now()
    const tasks = items.map((item) => {
      const url = subst(urlTemplate, item)
      const matchKey = '#tab:' + '0'
      return { item: String(item), url, matchKey, steps: steps.map((step) => substituteStep(step, item)), tabId: null, ok: false, error: '', ms: 0, done: 0 }
    })

    // 唤醒扩展的 service worker（休眠后最多要等 1 分钟心跳），避免首批指令超时
    let warm = false
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        const ping = await call('dsh.ping', {}, '', 3000)
        if (ping && ping.ok === true) { warm = true; break }
      } catch {}
      await sleep(1500)
    }
    if (!warm) throw new Error('扩展未响应（service worker 未唤醒）。请在 edge://extensions 重新加载 DSH Edge Bridge 后重试。')

    const openResults = await Promise.all(tasks.map(async (task) => {
      try {
        const opened = await call('dsh.openTab', { url: task.url }, '', 20000)
        const tabId = opened?.result?.tabId ?? opened?.result?.result?.tabId ?? null
        task.tabId = tabId
        task.matchKey = tabId ? '#tab:' + tabId : task.url.split('#')[0]
        return tabId
      } catch (error) {
        task.error = '打开标签页失败：' + String(error?.message ?? error)
        return null
      }
    }))
    const live = tasks.filter((task, index) => openResults[index] !== null)

    const waitTabLoaded = async (urlKey, timeoutMs = 25000) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        try {
          const ping = await call('dsh.ping', {}, '', 6000)
          const tabs = ping?.result?.tabs ?? ping?.result?.result?.tabs ?? []
          const hit = tabs.find((tab) => tab.url && tab.url.includes(urlKey) && String(tab.title || '').length > 0)
          if (hit) return hit
        } catch {}
        await sleep(200)
      }
      return null
    }

    const runOne = async (task) => {
      const stepStart = Date.now()
      try {
        const loaded = await waitTabLoaded(task.url.split('#')[0], 30000)
        if (!loaded) throw new Error('标签页加载超时：' + task.url)
        await awaitReady(task.matchKey, 10000)
        for (let index = 0; index < task.steps.length; index++) {
          const step = task.steps[index]
          if (step.op === 'click') await actClick(task.matchKey, { selector: typeof step.selector === 'string' ? step.selector.slice(0, 400) : '', text: typeof step.text === 'string' ? step.text.slice(0, 200) : '', waitFor: (step.waitForSelector || step.waitForText) ? { selector: step.waitForSelector, text: step.waitForText, timeoutMs: Number(step.timeoutMs) || 5000 } : null })
          else if (step.op === 'fill') await actFill(task.matchKey, { selector: typeof step.selector === 'string' ? step.selector.slice(0, 400) : '', value: typeof step.value === 'string' ? step.value : '' })
          else if (step.op === 'select') await actSelect(task.matchKey, { label: typeof step.label === 'string' ? step.label.slice(0, 40) : '', triggerSelector: typeof step.triggerSelector === 'string' ? step.triggerSelector.slice(0, 400) : '', option: typeof step.option === 'string' ? step.option.slice(0, 100) : '', fast: step.fast === true || step.fast === 'true' })
          else if (step.op === 'upload') await actUpload(task.matchKey, { path: typeof step.path === 'string' ? step.path : '', triggerText: typeof step.triggerText === 'string' ? step.triggerText.slice(0, 100) : '', triggerSelector: typeof step.triggerSelector === 'string' ? step.triggerSelector.slice(0, 400) : '', inputSelector: 'input[type="file"]', fast: step.fast === true || step.fast === 'true' })
          else if (step.op === 'waitFor') await waitSomething(task.matchKey, { selector: typeof step.selector === 'string' ? step.selector.slice(0, 400) : '', text: typeof step.text === 'string' ? step.text.slice(0, 200) : '', timeoutMs: Number(step.timeoutMs) || 15000 })
          else if (step.op === 'navigate') { const target = typeof step.url === 'string' ? step.url.trim() : ''; if (!/^https:\/\//i.test(target)) throw new Error('url 必须是 https'); await navigateChecked(task.matchKey, target, 15000) }
          else if (step.op === 'eval') await evaluate(task.matchKey, typeof step.expression === 'string' ? step.expression.slice(0, 4000) : 'undefined')
          else throw new Error('未知 op：' + String(step.op))
          task.done = index + 1
        }
        task.ok = true
      } catch (error) {
        task.error = String(error?.message ?? error).slice(0, 200)
      }
      task.ms = Date.now() - stepStart
    }

    let cursor = 0
    const workers = []
    for (let slot = 0; slot < Math.min(concurrency, live.length); slot++) {
      workers.push((async () => {
        while (cursor < live.length) {
          const task = live[cursor++]
          if (task) await runOne(task)
        }
      })())
    }
    await Promise.all(workers)
    if (closeTabs) await Promise.all(live.map((task) => task.tabId ? call('dsh.closeTab', { tabId: task.tabId }, '', 10000).catch(() => {}) : Promise.resolve()))

    const wall = Date.now() - startedAt
    const okCount = tasks.filter((task) => task.ok).length
    const failed = tasks.filter((task) => !task.ok)
    const perItem = Math.round(wall / Math.max(tasks.length, 1))
    const head = `并行完成 ${okCount}/${tasks.length}，并发 ${concurrency}，总耗时 ${wall}ms，平均 ${perItem}ms/个`
    const failLines = failed.slice(0, 8).map((task) => `✗ ${task.item} (${task.done}/${steps.length} 步) ${task.error}`)
    return [head, ...failLines].join('\n')
  })

  // ---- 截图：给视觉模型看，或留档给人看。全程不激活窗口、不抢焦点。 ----
  const rawOutcome = (payload) => payload?.result?.result?.value ?? payload?.result ?? payload
  const shotDims = async (target, timeoutMs = 20000) => {
    const view = await evaluate(target, '(function(){ var de = document.documentElement; return { w: Math.max(de ? de.clientWidth : 0, window.innerWidth || 0), h: Math.max(de ? de.clientHeight : 0, window.innerHeight || 0) } })()', timeoutMs).catch(() => null)
    return view && view.w > 0 ? view : null
  }

  reg('edge_dom_shot', '给标签页截图（整页 / 指定元素 / 指定区域），保存为本地 PNG/JPEG 并返回路径，供视觉模型查看或留档验证。用 selector 只截关键区域最省 token。', {
    type: 'object', properties: {
      urlContains: { type: 'string', description: '标签页地址中的一段文本（与 tabId 二选一）' },
      tabId: { type: 'string', description: '标签页 id' },
      selector: { type: 'string', description: '只截该 CSS 选择器对应的元素（推荐，最省 token）' },
      fullPage: { type: 'string', description: '"true" 时截整页（自动降到 maxWidth/maxHeight 以内）' },
      crop: { type: 'string', description: '只截指定区域，格式 "x,y,宽,高"（页面坐标，CSS 像素）' },
      maxWidth: { type: 'string', description: '最大输出宽度，默认 1400（超出等比缩小，最小 100）' },
      maxHeight: { type: 'string', description: '最大输出高度，默认 2000（最小 100）' },
      format: { type: 'string', description: 'png（默认）或 jpeg（更小，适合大图）' },
      quality: { type: 'string', description: 'jpeg 质量 30~100，默认 80' },
      path: { type: 'string', description: '可选：保存到指定本地路径（白名单目录内）' },
      allowOutsideRoots: { type: 'string', description: '"true" 时允许保存到白名单目录以外' },
    }, required: [], additionalProperties: false,
  }, async (a) => {
    const target = targetOf(a)
    const fullPage = a.fullPage === 'true'
    const formatRaw = typeof a.format === 'string' ? a.format.trim().toLowerCase() : ''
    if (formatRaw && formatRaw !== 'png' && formatRaw !== 'jpeg' && formatRaw !== 'jpg') throw new Error('format 只支持 png / jpeg（jpg 同义），收到：' + formatRaw)
    const format = formatRaw === 'jpeg' || formatRaw === 'jpg' ? 'jpeg' : 'png'
    const maxW = Math.min(4000, Math.max(100, Number(a.maxWidth) || 1400))
    const maxH = Math.min(8000, Math.max(100, Number(a.maxHeight) || 2000))
    const selector = typeof a.selector === 'string' ? a.selector.trim().slice(0, 400) : ''
    const cropGiven = typeof a.crop === 'string' && a.crop.trim().length > 0
    const scopes = [selector ? 'selector' : '', cropGiven ? 'crop' : '', a.fullPage === 'true' ? 'fullPage' : ''].filter(Boolean)
    if (scopes.length > 1) throw new Error('selector / crop / fullPage 只能给一个，收到：' + scopes.join(' + '))

    let clip = null
    if (selector) {
      const box = await evaluate(target, `(function(){ var el = document.querySelector(${JSON.stringify(selector)}); if (!el) return { ok: false, error: 'ELEMENT_NOT_FOUND' }; try { el.scrollIntoView({ block: 'center', inline: 'center' }) } catch (e) {} var r = el.getBoundingClientRect(); return { ok: true, x: r.left + (window.scrollX || 0), y: r.top + (window.scrollY || 0), w: Math.round(r.width), h: Math.round(r.height) } })()`)
      if (!box || box.ok !== true) throw new Error('截图元素未找到：' + selector)
      if (box.w < 1 || box.h < 1) throw new Error('元素尺寸为 0（可能不可见）：' + selector)
      clip = { x: box.x, y: box.y, width: box.w, height: box.h }
    } else if (typeof a.crop === 'string' && a.crop.trim()) {
      const parts = a.crop.split(',').map((v) => Math.round(Number(v)))
      if (parts.length !== 4 || parts.some((v) => !Number.isFinite(v))) throw new Error('crop 需为 "x,y,宽,高"（页面坐标，CSS 像素）。')
      const [x, y, w, h] = parts
      if (w < 1 || h < 1) throw new Error('crop 的宽高必须大于 0。')
      clip = { x, y, width: w, height: h }
    }

    // 先量一次视口：既能给出“找不到标签页”的准确报错，也能在缩放截图后核对页面是否复原。
    const viewBefore = await shotDims(target)
    if (clip && !selector) {
      const metrics = await cdp('Page.getLayoutMetrics', {}, target, 15000).catch(() => null)
      const cs = rawOutcome(metrics)?.cssContentSize ?? null
      if (cs && cs.width > 0 && cs.height > 0) {
        if (clip.x < 0 || clip.y < 0) throw new Error('crop 起点不能为负（页面坐标从 0,0 开始）：' + clip.x + ',' + clip.y + '。')
        if (clip.x + clip.width > cs.width + 2 || clip.y + clip.height > cs.height + 2) {
          throw new Error('crop 超出页面范围：页面约 ' + Math.ceil(cs.width) + 'x' + Math.ceil(cs.height) + '，crop 是 ' + clip.x + ',' + clip.y + ' + ' + clip.width + 'x' + clip.height + '。')
        }
      }
    }
    let width = clip ? clip.width : 0
    let height = clip ? clip.height : 0
    if (!clip && fullPage) {
      const metrics = await cdp('Page.getLayoutMetrics', {}, target, 15000).catch(() => null)
      const size = rawOutcome(metrics)?.cssContentSize ?? rawOutcome(metrics)?.contentSize ?? null
      if (!size || !size.width || !size.height) throw new Error('拿不到页面尺寸，无法整页截图；可改用 selector 或 crop。')
      width = Math.ceil(size.width)
      height = Math.ceil(size.height)
    }
    if (!clip && !fullPage && viewBefore) { width = viewBefore.w; height = viewBefore.h }
    if (!width || !height) {
      if (!viewBefore) throw new Error('找不到标签页或页面无法测量（' + target + '）：确认该页仍然打开，或用 urlContains / tabId 重新指定。')
      throw new Error('无法确定截图范围；请给出 selector、crop 或 fullPage="true"。')
    }

    const scale = Math.min(1, maxW / width, maxH / height)
    const estPixels = Math.round(width * scale) * Math.round(height * scale)
    if (estPixels > 40000000) throw new Error('预计截图 ' + Math.round(estPixels / 1000000) + ' 百万像素，过大；请降低 maxWidth/maxHeight，或改用 selector / crop。')
    const params = { format, captureBeyondViewport: true, clip: { x: clip ? clip.x : 0, y: clip ? clip.y : 0, width, height, scale } }
    if (format === 'jpeg') params.quality = Math.min(100, Math.max(30, Number(a.quality) || 80))

    // Chrome 在 clip.scale<1 截图后可能把该页留在“缩放模拟视口”状态（页面被压成小尺寸、排版错乱），
    // 必须在截图后清掉，否则该页后续的尺寸测量和点击全部错位。
    const restoreViewport = async () => {
      await cdp('Emulation.clearDeviceMetricsOverride', {}, target, 10000).catch(() => null)
      let after = await shotDims(target, 5000)
      const off = (v) => !viewBefore || !v || Math.abs(v.w - viewBefore.w) > 1 || Math.abs(v.h - viewBefore.h) > 1
      if (off(after)) {
        await cdp('Emulation.clearDeviceMetricsOverride', {}, target, 10000).catch(() => null)
        await sleep(120)
        after = await shotDims(target, 5000)
      }
      return after
    }
    let shot
    let viewAfter = viewBefore
    try {
      shot = await cdp('Page.captureScreenshot', params, target, 30000)
    } catch (error) {
      const text = String(error && error.message || error)
      if (!/BRIDGE_TIMEOUT|CDP_TIMEOUT|Execution context|Cannot find context|target closed|Not attached/i.test(text)) throw error
      await ensureActive(target)
      shot = await cdp('Page.captureScreenshot', params, target, 30000)
    } finally {
      const beyondViewport = fullPage || (clip && viewBefore && (clip.width > viewBefore.w + 4 || clip.height > viewBefore.h + 4))
      if (scale < 0.999 || beyondViewport) viewAfter = await restoreViewport()
    }
    const base64 = rawOutcome(shot)?.data
    if (typeof base64 !== 'string' || !base64) throw new Error('截图失败：' + JSON.stringify(rawOutcome(shot)).slice(0, 300))
    if (base64.length > 12 * 1024 * 1024) throw new Error('截图过大（' + Math.round(base64.length / 1024) + ' KB 编码后），请改用 selector 或 crop 缩小范围。')

    const buffer = Buffer.from(base64, 'base64')
    let file
    if (typeof a.path === 'string' && a.path.trim()) {
      file = assertLocalPath(a.path, { allowOutside: a.allowOutsideRoots === 'true', label: 'path' }).abs
      await mkdir(dirname(file), { recursive: true })
    } else {
      const dir = join(tmpdir(), 'dsh-shots')
      await mkdir(dir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      file = join(dir, 'shot-' + stamp + '-' + Math.random().toString(36).slice(2, 6) + (format === 'jpeg' ? '.jpg' : '.png'))
    }
    await writeFile(file, buffer)

    const pxW = Math.round(width * scale)
    const pxH = Math.round(height * scale)
    const kb = Math.max(1, Math.round(buffer.length / 1024))
    const viewportBroken = viewBefore && viewAfter && (Math.abs(viewAfter.w - viewBefore.w) > 1 || Math.abs(viewAfter.h - viewBefore.h) > 1)
    const restoreNote = viewportBroken ? '\\n注：该页视口未复原（' + viewBefore.w + 'x' + viewBefore.h + ' → ' + viewAfter.w + 'x' + viewAfter.h + '），刷新一次即可恢复；后续点击/读数前请先核对。' : ''
    const scope = selector ? '元素 ' + selector : (clip ? '区域' : (fullPage ? '整页' : '可视区'))
    const scaleNote = scale < 0.999 ? '（按 ' + Math.round(scale * 100) + '% 缩放以适应 ' + maxW + 'x' + maxH + '）' : ''
    return '已保存截图：' + file + '\n范围：' + scope + '，尺寸 ' + pxW + 'x' + pxH + scaleNote + '，' + format.toUpperCase() + ' ' + kb + ' KB\n用 read_image 打开该路径即可查看。' + restoreNote
  })

  return disposers
}