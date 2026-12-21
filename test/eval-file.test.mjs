// eval_file 的宿主超时口径 + 首次接触标签时的解冻/焦点模拟：不连浏览器，用桩 call 直接调注册处理函数。
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerDomTools } from '../dom-tools.js'
import { writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const handlers = {}
const calls = []
const register = (name, _description, _parameters, handler) => { handlers[name] = handler; return () => {} }

let evalMode = 'ok'
const fakeCall = async (method, params, urlContains, timeoutMs, tabId) => {
  calls.push({ method, params, urlContains, timeoutMs, tabId })
  if (method === 'Runtime.evaluate') {
    if (evalMode === 'timeout') throw new Error('CDP_TIMEOUT Runtime.evaluate')
    return { result: { result: { type: 'string', value: 'script-ok' } } }
  }
  return { result: {} }
}

registerDomTools(register, fakeCall, {})
const evalFile = handlers['edge_dom_eval_file']

const scriptPath = join(tmpdir(), 'dsh-eval-file-test-script.js')
writeFileSync(scriptPath, 'return "ok"', 'utf8')

test('eval_file 默认 timeout 20000；传 240000 原样下传', async () => {
  calls.length = 0
  evalMode = 'ok'
  const out = await evalFile({ tabId: '1001', path: scriptPath })
  assert.equal(out, 'script-ok')
  const evalCall = calls.find((c) => c.method === 'Runtime.evaluate')
  assert.equal(evalCall.timeoutMs, 20000)
  assert.equal(evalCall.tabId, 1001)
  assert.equal(evalCall.urlContains, '')

  calls.length = 0
  await evalFile({ tabId: '1001', path: scriptPath, timeoutMs: '240000' })
  const evalCall2 = calls.find((c) => c.method === 'Runtime.evaluate')
  assert.equal(evalCall2.timeoutMs, 240000)
})

test('eval_file 的 timeoutMs 超过 240000 必须直接报错（不再被宿主静默截断）', async () => {
  await assert.rejects(
    () => evalFile({ tabId: '1001', path: scriptPath, timeoutMs: '240001' }),
    /timeoutMs 最大 240000/
  )
  await assert.rejects(
    () => evalFile({ tabId: '1001', path: scriptPath, timeoutMs: '999999' }),
    /timeoutMs 最大 240000/
  )
})

test('首次接触某标签：先取消冻结 + 开启焦点模拟，再执行脚本', async () => {
  calls.length = 0
  evalMode = 'ok'
  await evalFile({ tabId: '2002', path: scriptPath })
  const methods = calls.map((c) => c.method)
  const iLife = methods.indexOf('Page.setWebLifecycleState')
  const iFocus = methods.indexOf('Emulation.setFocusEmulationEnabled')
  const iEval = methods.indexOf('Runtime.evaluate')
  assert.ok(iLife >= 0, '应发送 Page.setWebLifecycleState')
  assert.ok(iFocus >= 0, '应发送 Emulation.setFocusEmulationEnabled')
  assert.ok(iLife < iEval && iFocus < iEval, '两步都应在脚本执行之前')
  assert.equal(calls[iFocus].params.enabled, true)
  assert.equal(calls[iFocus].tabId, 2002)
  assert.equal(calls[iFocus].urlContains, '')
})

test('同一标签 60s 内复用缓存；换标签会重新下发', async () => {
  calls.length = 0
  evalMode = 'ok'
  await evalFile({ tabId: '2002', path: scriptPath })
  assert.ok(!calls.some((c) => c.method === 'Emulation.setFocusEmulationEnabled'), '同标签 60s 内不应重复下发')
  calls.length = 0
  await evalFile({ tabId: '3003', path: scriptPath })
  assert.ok(calls.some((c) => c.method === 'Emulation.setFocusEmulationEnabled' && c.tabId === 3003), '新标签应下发焦点模拟')
})

test('eval_file 是写类操作：超时直接失败、不自动重发（脚本可能已在页面内执行）', async () => {
  calls.length = 0
  evalMode = 'timeout'
  await assert.rejects(() => evalFile({ tabId: '4004', path: scriptPath, timeoutMs: '20000' }), /CDP_TIMEOUT/)
  const methods = calls.map((c) => c.method)
  assert.equal(methods.filter((m) => m === 'Runtime.evaluate').length, 1, '失败后不应自动重发脚本')
  assert.equal(methods.filter((m) => m === 'Emulation.setFocusEmulationEnabled').length, 1, '失败后不应重发焦点模拟')
})

test.after(() => { try { rmSync(scriptPath, { force: true }) } catch {} })