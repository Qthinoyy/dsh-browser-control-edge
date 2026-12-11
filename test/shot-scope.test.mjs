// 截图范围回归：不连浏览器，用桩 call 直接调 edge_dom_shot 的注册处理函数，
// 断言 crop / fullPage / selector 三路都算出正确的 clip 与文案。
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerDomTools } from '../dom-tools.js'
import { rmSync } from 'node:fs'

const handlers = {}
const calls = []
const register = (name, _description, _parameters, handler) => { handlers[name] = handler; return () => {} }
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const fakeCall = async (method, params) => {
  calls.push({ method, params })
  if (method === 'Runtime.evaluate') return { result: { result: { type: 'object', value: { w: 1912, h: 900 } } } }
  if (method === 'Page.getLayoutMetrics') return { result: { cssContentSize: { width: 161, height: 3000 }, contentSize: { width: 161, height: 3000 } } }
  if (method === 'Page.captureScreenshot') return { result: { data: TINY_PNG } }
  return { result: {} }
}

registerDomTools(register, fakeCall, {})
const shot = handlers['edge_dom_shot']

const runShot = async (args) => {
  calls.length = 0
  const text = await shot(args)
  const capture = calls.find((c) => c.method === 'Page.captureScreenshot')
  return { text, clip: capture?.params?.clip }
}

test('crop 必须真的裁剪（不能被当成整页）', async () => {
  const out = await runShot({ tabId: '1', crop: '0,0,120,80', path: 'D:\\agentWork\\_t_crop.png' })
  assert.deepEqual(out.clip, { x: 0, y: 0, width: 120, height: 80, scale: 1 })
  assert.match(out.text, /范围：区域，尺寸 120x80/)
  rmSync('D:\\agentWork\\_t_crop.png', { force: true })
})

test('fullPage 用整页尺寸并按上限缩放', async () => {
  const out = await runShot({ tabId: '1', fullPage: 'true', path: 'D:\\agentWork\\_t_full.png' })
  assert.equal(out.clip.width, 161)
  assert.equal(out.clip.height, 3000)
  assert.ok(out.clip.scale < 1)
  assert.match(out.text, /范围：整页/)
  rmSync('D:\\agentWork\\_t_full.png', { force: true })
})

test('selector 未找到时如实报错（不静默降级）', async () => {
  await assert.rejects(() => shot({ tabId: '1', selector: 'h1', path: 'D:\\agentWork\\_t_sel.png' }), /截图元素未找到/)
})

test('selector / crop / fullPage 互斥', async () => {
  await assert.rejects(() => shot({ tabId: '1', selector: 'h1', crop: '0,0,10,10' }), /只能给一个/)
})

test('crop 越界必须报错而不是截整页', async () => {
  await assert.rejects(() => shot({ tabId: '1', crop: '0,0,400,400' }), /crop 超出页面范围/)
})