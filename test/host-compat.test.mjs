// 宿主兼容回归：engines.dsh 版本区间、入口服务契约、工具注册字段（DSH 0.4 的 host 执行主机路由）。
// 不启动浏览器、不联网、不监听端口；只用桩 ctx 验证注册契约。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerPageTools } from '../page-tools.js'
import * as entry from '../index.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(root, rel), 'utf8')
const pkg = JSON.parse(read('package.json'))

// 足够评估本包 engines.dsh 的迷你 semver：完整三段的比较 + 预发布段比较。
// DSH 用 { includePrerelease: true } 评估（见 dsh-app-boot plugin-compatibility.ts），
// 这里与之对齐：预发布版本也参与比较，不额外排除。
function parseVersion(text) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(text)
  if (!m) throw new Error('无法解析的版本：' + text)
  return {
    core: [Number(m[1]), Number(m[2]), Number(m[3])],
    pre: m[4] === undefined ? [] : m[4].split('.').map((id) => (/^\d+$/.test(id) ? Number(id) : id)),
  }
}

function compareVersions(a, b) {
  const x = parseVersion(a)
  const y = parseVersion(b)
  for (let i = 0; i < 3; i += 1) if (x.core[i] !== y.core[i]) return x.core[i] < y.core[i] ? -1 : 1
  if (x.pre.length === 0 && y.pre.length === 0) return 0
  if (x.pre.length === 0) return 1
  if (y.pre.length === 0) return -1
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i += 1) {
    if (i >= x.pre.length) return -1
    if (i >= y.pre.length) return 1
    const xi = x.pre[i]
    const yi = y.pre[i]
    if (xi === yi) continue
    const xn = typeof xi === 'number'
    const yn = typeof yi === 'number'
    if (xn && yn) return xi < yi ? -1 : 1
    if (xn) return -1
    if (yn) return 1
    return xi < yi ? -1 : 1
  }
  return 0
}

function satisfies(version, range) {
  return range.split('||').map((part) => part.trim()).filter(Boolean).some((set) => set.split(/\s+/).every((token) => {
    const m = /^(>=|<=|>|<|=)(.+)$/.exec(token)
    if (!m) throw new Error('engines.dsh 出现测试不支持的比较符：' + token)
    const cmp = compareVersions(version, m[2])
    if (m[1] === '>=') return cmp >= 0
    if (m[1] === '<') return cmp < 0
    if (m[1] === '>') return cmp > 0
    if (m[1] === '<=') return cmp <= 0
    return cmp === 0
  }))
}

test('engines.dsh 连续覆盖 0.2.2-rc.5 到 0.4.x，拒绝 5.0.0', () => {
  const range = pkg.engines && pkg.engines.dsh
  assert.equal(typeof range, 'string')
  for (const version of [
    '0.2.2-rc.5', '0.2.2', '0.2.9',
    '0.3.0-rc.1', '0.3.0-rc.4', '0.3.0', '0.3.9',
    '0.4.0-rc.1', '0.4.0', '0.4.1', '4.99.99',
  ]) {
    assert.equal(satisfies(version, range), true, `${version} 应被 engines.dsh 接受：${range}`)
  }
  for (const version of ['0.2.2-rc.4', '0.2.2-alpha.1', '0.2.1', '0.1.9', '5.0.0-0', '5.0.0-rc.1', '5.0.0', '6.0.0']) {
    assert.equal(satisfies(version, range), false, `${version} 应被 engines.dsh 拒绝：${range}`)
  }
})

test('入口服务声明仍是当前 DSH 提供的 tools / sandboxPolicy / skills', () => {
  assert.deepEqual(entry.inject, ['tools', 'sandboxPolicy', 'skills'])
  assert.equal(typeof entry.apply, 'function')
})

test('UIA 工具注册契约：host=independent、字符串输出、完全权限门禁', async () => {
  const registered = new Map()
  let resolvedRequest = null
  let mode = 'danger-full-access'
  const disposers = registerPageTools({
    sandboxPolicy: {
      resolve(request) {
        resolvedRequest = request
        return { mode }
      },
    },
    tools: {
      register(tool) {
        registered.set(tool.name, tool)
        return () => registered.delete(tool.name)
      },
    },
  }, new AbortController())

  assert.equal(registered.size, 18, 'UIA 工具数量应为 18')
  for (const tool of registered.values()) {
    assert.equal(tool.host, 'independent', `${tool.name} 应声明 host: independent（DSH 0.4 执行主机路由）`)
    assert.equal(tool.timeoutMs, tool.name === 'edge_find_row_across_pages' ? 300000 : 40000, `${tool.name} 的宿主超时预算`)
    assert.deepEqual(tool.output.schema, { type: 'string' })
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.output.render, 'function')
  }

  const focus = registered.get('edge_set_focus_mode')
  const session = { id: 'probe-session' }
  assert.match(await focus.execute({ mode: 'strict' }, { agent: { session } }), /已切换为 strict/)
  assert.deepEqual(resolvedRequest, { session }, '权限模式必须按 exec.agent.session 解析')

  mode = 'read-only'
  await assert.rejects(() => focus.execute({ mode: 'strict' }, { agent: { session } }), /完全权限/)
  await assert.rejects(() => focus.execute({ mode: 'strict' }, {}), /Windows 桌面和当前会话/)
  await assert.rejects(() => focus.execute({ mode: 'strict' }, { agent: {} }), /Windows 桌面和当前会话/)

  for (const dispose of disposers) dispose()
  assert.equal(registered.size, 0, '注册 disposer 应能反注册全部工具')
})

test('DOM 工具与 UIA 工具都在注册处声明 host: independent', () => {
  const entrySource = read('index.js')
  const pageSource = read('page-tools.js')
  const domBlock = entrySource.slice(entrySource.indexOf('const register = (name'), entrySource.indexOf('for (const dispose of registerDomTools'))
  assert.match(domBlock, /host:\s*'independent'/, 'DOM 工具注册（index.js）缺少 host: independent')
  assert.match(pageSource, /host:\s*'independent'/, 'UIA 工具注册（page-tools.js）缺少 host: independent')
})
