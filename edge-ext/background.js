const PORT = 48231
const BASE = `http://127.0.0.1:${PORT}`
const attached = new Set()
let looping = false
let failures = 0

async function fetchJson(path, options = {}, timeoutMs = 9000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(BASE + path, { ...options, signal: controller.signal, cache: 'no-store' })
    if (!response.ok) return null
    return await response.json()
  } catch {
    failures++
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function postJson(path, body) {
  try {
    const response = await fetch(BASE + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    })
    return { ok: response.ok, status: response.status }
  } catch {
    return { ok: false, status: 0 }
  }
}

async function ensureTab(urlContains) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const tabs = await chrome.tabs.query({})
    const matches = tabs.filter((tab) => tab.url && tab.url.includes(urlContains))
    if (matches.length) return matches[matches.length - 1]
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
  throw new Error('NO_TAB_FOR ' + urlContains)
}

async function attach(tabId) {
  if (attached.has(tabId)) return
  // SW 被回收后本地集合会失真：以浏览器侧真实附件状态为准，避免"以为没附着但已附着"或反之
  try {
    const targets = await chrome.debugger.getTargets()
    const live = targets.find((item) => item.tabId === tabId && item.attached)
    if (live) { attached.add(tabId); return }
  } catch {}
  try {
    await chrome.debugger.attach({ tabId }, '1.3')
  } catch (error) {
    const message = String(error?.message ?? error)
    if (!/already attached/i.test(message)) throw error
  }
  attached.add(tabId)
}

function withTimeout(promise, ms, label) {
  let timer = null
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('CDP_TIMEOUT ' + label)), ms) })
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer) })
}

async function runCommand(command) {
  if (command.method === 'dsh.openTab') {
    const tab = await chrome.tabs.create({ url: command.params.url, active: false })
    return { tabId: tab.id, result: { tabId: tab.id, url: command.params.url } }
  }
  if (command.method === 'dsh.closeTab') {
    try { await chrome.tabs.remove(command.params.tabId) } catch {}
    attached.delete(command.params.tabId)
    return { tabId: command.params.tabId, result: { closed: true } }
  }
  if (command.method === 'dsh.ping') {
    const tabs = await chrome.tabs.query({})
    return { tabId: 0, result: { ok: true, extVersion: chrome.runtime.getManifest().version, tabs: tabs.map((tab) => ({ id: tab.id, url: tab.url, title: tab.title })) } }
  }
  const tab = command.tabId ? { id: command.tabId } : await ensureTab(command.urlContains)
  await attach(tab.id)
  let outcome
  try {
    const longRunning = command.method === 'Runtime.evaluate' && command.params && command.params.awaitPromise === true
    const cap = longRunning ? 240000 : 120000
    const caller = Number(command.timeoutMs) || 0
    // 必须早于宿主侧超时先失败：否则宿主放弃后命令仍在页面执行，重试会重复提交
    const budget = caller > 0 ? Math.max(1500, Math.min(caller - 1000, cap)) : (longRunning ? 240000 : 20000)
    outcome = await withTimeout(chrome.debugger.sendCommand({ tabId: tab.id }, command.method, command.params ?? {}), budget, command.method)
  } catch (error) {
    if (/CDP_TIMEOUT/.test(String(error?.message ?? error))) {
      // 单条指令挂死：断开该标签的调试会话，避免后续指令继续排队
      try { await chrome.debugger.detach({ tabId: tab.id }) } catch {}
      attached.delete(tab.id)
    }
    throw error
  }
  return { tabId: tab.id, result: outcome ?? null }
}

async function pollOnce() {
  const data = await fetchJson('/next', {}, 9000)
  if (!data) return false
  failures = 0
  const commands = data.commands ?? []
  const execute = async (command) => {
    try {
      const value = await runCommand(command)
      const posted = await postJson('/result', { id: command.id, ok: true, ...value })
      // 结果太大被桥接拒绝（413）时必须补发一条说明，否则宿主只会看到"超时"
      if (!posted.ok) {
        const hint = posted.status === 413
          ? 'RESULT_TOO_LARGE 结果超过桥接上限（32MB）；截图请用 selector/crop 缩小，或改用 saveTo/落盘'
          : 'RESULT_POST_FAILED HTTP ' + posted.status
        await postJson('/result', { id: command.id, ok: false, error: hint })
      }
    } catch (error) {
      await postJson('/result', { id: command.id, ok: false, error: String(error?.message ?? error) })
    }
  }
  const limit = Math.max(1, Math.min(Number(data.concurrency) || 8, 12))
  let cursor = 0
  const workers = []
  for (let slot = 0; slot < Math.min(limit, commands.length); slot++) {
    workers.push((async () => {
      while (cursor < commands.length) {
        const command = commands[cursor++]
        if (command) await execute(command)
      }
    })())
  }
  await Promise.all(workers)
  return true
}

async function longPoll() {
  if (looping) return
  looping = true
  while (looping) {
    const ok = await pollOnce()
    if (!ok) await new Promise((resolve) => setTimeout(resolve, failures > 3 ? 2000 : 600))
  }
  looping = false
}

function kick() {
  if (!looping) longPoll()
}

const FORWARDED_EVENTS = new Set(['Page.fileChooserOpened', 'Page.javascriptDialogOpening', 'Page.frameNavigated'])
chrome.debugger.onEvent.addListener((source, method, params) => {
  if (!FORWARDED_EVENTS.has(method)) return
  void postJson('/event', { method, params, tabId: source.tabId, at: Date.now() })
})

async function ensureOffscreen() {
  try {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })
    if (contexts && contexts.length) return
  } catch {}
  try {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['BLOBS'],
      justification: '保持 DSH 桥接轮询存活，避免 service worker 休眠导致自动化不可用',
    })
  } catch {}
}

chrome.runtime.onMessage.addListener((message) => {
  if (message && message.type === 'dsh-tick') kick()
})

chrome.runtime.onInstalled.addListener(() => { kick(); ensureOffscreen() })
chrome.runtime.onStartup.addListener(() => { kick(); ensureOffscreen() })
chrome.tabs.onUpdated.addListener(() => kick())
chrome.tabs.onActivated.addListener(() => kick())
chrome.debugger.onDetach.addListener((source) => {
  // 用户开 DevTools、或其他调试器抢走附件时会触发：清掉本地状态，下次命令重新 attach
  if (source && source.tabId) attached.delete(source.tabId)
})
chrome.tabs.onRemoved.addListener((tabId) => { attached.delete(tabId); kick() })
chrome.alarms.create('dsh-bridge-heartbeat', { periodInMinutes: 1 })
chrome.alarms.onAlarm.addListener(() => kick())
kick()