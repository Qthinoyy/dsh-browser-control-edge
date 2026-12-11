import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'

const DEFAULT_PORT = 48231
let server = null
let listening = null
const pending = []
let holdResponse = null
const waiters = new Map()
let sequence = 1
const stats = { polls: 0, commands: 0, results: 0, events: 0, lastPollAt: null, lastResultAt: null, lastError: null }
const eventBuffer = []
const eventWaiters = new Set()

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

function flush() {
  if (!holdResponse) return
  const response = holdResponse
  holdResponse = null
  clearTimeout(response.timer)
  const commands = pending.splice(0, pending.length)
  try {
    sendJson(response.res, 200, { commands, concurrency: 8 })
  } catch {
    // 轮询端已经断开：命令必须放回队列，否则调用方只能等到超时
    pending.unshift(...commands)
  }
}

function guardRequest(req, res) {
  const host = String(req.headers.host || '')
  if (!/^(127\.0\.0\.1|localhost):48231$/i.test(host)) return sendJson(res, 403, { error: 'bad host' })
  const origin = String(req.headers.origin || '')
  if (!origin) return true
  if (/^chrome-extension:\/\//i.test(origin)) return true
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) return true
  return sendJson(res, 403, { error: 'bad origin' })
}

// 本地回环 + Origin 校验，按"大结果/大附件"需求放宽到 32MB：
// 截图 base64、eval 返回值、eval_file 附件（≤12MB → base64 ≤16MB）都要能过。
export const MAX_BODY_BYTES = 32 * 1024 * 1024

function handleRequest(req, res) {
  if (guardRequest(req, res) === undefined) return
  res.on('error', () => {})
  req.on('error', () => {})
  req.on('aborted', () => {})
  const declared = Number(req.headers['content-length'] || 0)
  if (declared > MAX_BODY_BYTES) {
    try { sendJson(res, 413, { error: 'BODY_TOO_LARGE', limit: MAX_BODY_BYTES }) } catch {}
    try { req.destroy() } catch {}
    return
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (req.method === 'GET' && url.pathname === '/stats') {
    return sendJson(res, 200, { ...stats, pending: pending.length, waiters: waiters.size })
  }
  if (req.method === 'GET' && url.pathname === '/next') {
    stats.polls++
    stats.lastPollAt = new Date().toISOString()
    if (pending.length) {
      const commands = pending.splice(0, pending.length)
      try { return sendJson(res, 200, { commands, concurrency: 8 }) } catch { pending.unshift(...commands); return }
    }
    if (holdResponse) { try { clearTimeout(holdResponse.timer); sendJson(holdResponse.res, 200, { commands: [], concurrency: 8 }) } catch {} holdResponse = null }
    const timer = setTimeout(flush, 8000)
    holdResponse = { res, timer }
    try {
      res.on('close', () => {
        if (holdResponse && holdResponse.res === res) { clearTimeout(holdResponse.timer); holdResponse = null }
      })
    } catch {}
    return
  }
  if (req.method === 'POST' && url.pathname === '/event') {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      let payload = null
      try { payload = JSON.parse(raw) } catch { return sendJson(res, 400, { error: 'bad json' }) }
      stats.events++
      const entry = { ...payload, receivedAt: Date.now() }
      eventBuffer.push(entry)
      if (eventBuffer.length > 50) eventBuffer.shift()
      for (const waiter of [...eventWaiters]) {
        if (!waiter.match(entry)) continue
        eventWaiters.delete(waiter)
        clearTimeout(waiter.timer)
        waiter.resolve(entry)
      }
      sendJson(res, 200, { ok: true })
    })
    return
  }
  if (req.method === 'GET' && url.pathname === '/events') {
    return sendJson(res, 200, { events: eventBuffer.slice(-20), statsEvents: stats.events })
  }
  if (req.method === 'POST' && url.pathname === '/call') {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', async () => {
      let payload
      try { payload = JSON.parse(raw) } catch { return sendJson(res, 400, { error: 'bad json' }) }
      try {
        const value = await callDom(payload.method, payload.params ?? {}, payload.urlContains ?? '', payload.timeoutMs ?? 25000, Number(payload.tabId) || 0)
        return sendJson(res, 200, value)
      } catch (error) {
        return sendJson(res, 200, { ok: false, error: String(error?.message ?? error) })
      }
    })
    return
  }
  if (req.method === 'POST' && url.pathname === '/result') {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      let payload = null
      try { payload = JSON.parse(raw) } catch { return sendJson(res, 400, { error: 'bad json' }) }
      stats.results++
      stats.lastResultAt = new Date().toISOString()
      if (payload.ok === false) stats.lastError = String(payload.error || '').slice(0, 300)
      const waiter = waiters.get(payload.id)
      if (waiter) { waiters.delete(payload.id); waiter(payload) }
      sendJson(res, 200, { ok: true })
    })
    return
  }
  if (req.method === 'GET' && url.pathname === '/update.xml') {
    try {
      const body = readFileSync(new URL('./public/update.xml', import.meta.url))
      res.writeHead(200, { 'content-type': 'text/xml; charset=utf-8', 'content-length': body.length })
      return res.end(body)
    } catch { return sendJson(res, 404, { error: 'missing update.xml' }) }
  }
  if (req.method === 'GET' && /^\/[a-z0-9]+\.crx$/i.test(url.pathname)) {
    try {
      const name = url.pathname.slice(1)
      const body = readFileSync(new URL('./public/' + name, import.meta.url))
      res.writeHead(200, { 'content-type': 'application/x-chrome-extension', 'content-length': body.length })
      return res.end(body)
    } catch { return sendJson(res, 404, { error: 'missing crx' }) }
  }
  sendJson(res, 404, { error: 'not found' })
}

export function startDomBridge(port = DEFAULT_PORT) {
  if (listening) return listening
  server = createServer(handleRequest)
  listening = new Promise((resolve, reject) => {
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        reject(new Error('PORT_IN_USE: 127.0.0.1:' + port + ' 已被占用（可能是另一个 DSH 实例或残留进程）。同机只允许一个 DSH 提供浏览器桥；请关闭其它实例后重启 DSH。'))
        return
      }
      reject(error)
    })
    server.listen(port, '127.0.0.1', () => resolve({ port, reused: false }))
  })
  return listening
}

export function waitDomEvent(method, timeoutMs = 15000, options = {}) {
  const wantTab = Number(options.tabId) || 0
  const since = Number(options.since) || 0
  const match = (entry) => entry.method === method && (!wantTab || Number(entry.tabId) === wantTab) && (!since || entry.receivedAt > since)
  const recent = [...eventBuffer].reverse().find((entry) => match(entry) && Date.now() - entry.receivedAt < 10000)
  if (recent) return Promise.resolve(recent)
  return new Promise((resolve, reject) => {
    const waiter = { method, match, resolve, timer: null }
    waiter.timer = setTimeout(() => {
      eventWaiters.delete(waiter)
      reject(new Error('EVENT_TIMEOUT ' + method))
    }, timeoutMs)
    eventWaiters.add(waiter)
  })
}

export function stopDomBridge() {
  for (const waiter of eventWaiters) { clearTimeout(waiter.timer); try { waiter.reject(new Error('BRIDGE_STOPPED')) } catch {} }
  eventWaiters.clear()
  for (const [, resolve] of waiters) { try { resolve({ ok: false, error: 'BRIDGE_STOPPED' }) } catch {} }
  waiters.clear()
  pending.splice(0, pending.length)
  if (holdResponse) { clearTimeout(holdResponse.timer); holdResponse = null }
  if (server) { server.close(); server = null; listening = null }
}

export function callDom(method, params = {}, urlContains = '', timeoutMs = 25000, tabId = 0) {
  return new Promise((resolve, reject) => {
    if (!listening) return reject(new Error('BRIDGE_NOT_STARTED'))
    const id = sequence++
    const timer = setTimeout(() => {
      waiters.delete(id)
      holdDelete(id)
      reject(new Error('BRIDGE_TIMEOUT'))
    }, timeoutMs)
    const resolveOnce = (value) => { clearTimeout(timer); resolve(value) }
    waiters.set(id, resolveOnce)
    stats.commands++
    pending.push({ id, method, params, urlContains, tabId, timeoutMs })
    flush()
  })
}

function holdDelete(id) {
  const index = pending.findIndex((command) => command.id === id)
  if (index >= 0) pending.splice(index, 1)
}