// 冒烟测试：不启动浏览器、不联网，只校验"包形态 + 文档一致性 + 关键回归约束"。
// 运行：node --test test/
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(root, rel), 'utf8')
const exists = (rel) => existsSync(join(root, rel))
const pkg = JSON.parse(read('package.json'))
const extManifest = JSON.parse(read('edge-ext/manifest.json'))

test('package.json 具备上架必需字段', () => {
  assert.match(pkg.name, /^(@[\w.-]+\/)?[\w.-]+$/)
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
  assert.ok(pkg.description && pkg.description.length > 10, 'description 不应为空')
  assert.equal(pkg.license, 'MIT')
  assert.notEqual(pkg.private, true, 'private:true 会阻止发布')
  assert.ok(pkg.engines && pkg.engines.dsh, 'engines.dsh 必填')
  assert.ok(pkg.scripts && pkg.scripts.test, '应有 scripts.test')
})

test('exports 与 files 白名单指向真实存在的路径', () => {
  for (const target of Object.values(pkg.exports ?? {})) {
    if (target.includes('*')) continue
    assert.ok(exists(target), `exports 指向不存在的文件：${target}`)
  }
  assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0, 'files 白名单不能为空')
  for (const entry of pkg.files) {
    const rel = entry.replace(/\/+$/, '')
    if (rel.includes('*')) {
      const base = rel.split('*')[0].replace(/\/+$/, '')
      assert.ok(exists(base || '.'), `files 通配项的前缀不存在：${entry}`)
      continue
    }
    assert.ok(exists(rel), `files 列了不存在的路径：${entry}`)
  }
  for (const required of ['LICENSE', 'CHANGELOG.md', 'docs/DETAIL.md', 'docs/preview.svg', 'test/smoke.test.mjs']) {
    assert.ok(exists(required), `上架必需文件缺失：${required}`)
  }
})

test('许可证与变更记录', () => {
  const license = read('LICENSE')
  assert.match(license, /MIT License/)
  assert.match(license, /Permission is hereby granted/)
  const changelog = read('CHANGELOG.md')
  assert.ok(changelog.includes(pkg.version), 'CHANGELOG.md 应包含当前版本号')
  assert.ok(changelog.length > 500, 'CHANGELOG.md 内容过短')
})

test('扩展 manifest 与插件描述里的版本一致', () => {
  assert.equal(extManifest.manifest_version, 3)
  const allowed = new Set(['debugger', 'tabs', 'alarms', 'offscreen'])
  for (const permission of extManifest.permissions ?? []) {
    assert.ok(allowed.has(permission), `扩展权限超出预期：${permission}`)
  }
  const mentioned = pkg.description.match(/扩展\s*(\d+\.\d+\.\d+)/)
  if (mentioned) {
    assert.equal(mentioned[1], extManifest.version, 'description 里的扩展版本号已过期')
  }
  assert.ok(
    (extManifest.minimum_chrome_version ?? '0') >= '120' || Number(extManifest.minimum_chrome_version) >= 120,
    '扩展应要求 Edge/Chrome 120+'
  )
})

test('locale 的 meta.detail 指向 DETAIL 文档且文件存在', () => {
  for (const file of ['locale/zh.json', 'locale/en.json']) {
    const locale = JSON.parse(read(file))
    assert.ok(locale.meta && locale.meta.title && locale.meta.description, `${file} 缺少 meta 文案`)
    const detail = String(locale.meta.detail ?? '')
    assert.ok(detail && detail !== 'README.md', `${file} 的 meta.detail 不应指向 README`)
    assert.ok(exists(detail), `${file} 的 meta.detail 指向不存在的文件：${detail}`)
  }
})

test('模块导出契约', async () => {
  const domTools = await import('../dom-tools.js')
  assert.equal(typeof domTools.registerDomTools, 'function')
  const bridge = await import('../dom-bridge.js')
  for (const name of ['startDomBridge', 'stopDomBridge', 'callDom', 'waitDomEvent']) {
    assert.equal(typeof bridge[name], 'function', `dom-bridge 应导出 ${name}`)
  }
})

test('零焦点回归：只允许已标注的前台切换例外', () => {
  const source = read('dom-tools.js')
  const lines = source.split('\n').filter((line) => line.includes('Page.bringToFront'))
  assert.ok(lines.length <= 2, `Page.bringToFront 个数超出已知例外（${lines.length}）`)
  for (const line of lines) {
    assert.match(line, /ZERO-FOCUS-EXCEPTION/, '新增了未注明例外的 Page.bringToFront：' + line.trim())
  }
})

test('定位回归：#tab: 定位串必须在调用入口统一翻译', () => {
  const source = read('dom-tools.js')
  assert.ok(source.includes("startsWith('#tab:')"), '缺少 #tab: 定位翻译逻辑')
  assert.ok(/'#tab:'\s*\+/.test(source) || source.includes("'#tab:' + rawTab"), '缺少 tabId 到 #tab: 的构造')
})

test('导航校验仍存在（Page.navigate 三层校验）', () => {
  const source = read('dom-tools.js')
  assert.ok(source.includes('navigateChecked'), '缺少统一的导航校验函数')
  assert.ok(source.includes('errorText'), '缺少 Page.navigate 的 errorText 上抛')
})

test('详情文档与预览图符合市场要求', () => {
  const detail = read('docs/DETAIL.md')
  assert.ok(detail.length > 3000, 'docs/DETAIL.md 内容过短')
  assert.ok(detail.includes('edge_dom_batch'), '详情文档应覆盖核心工具')
  const svg = read('docs/preview.svg')
  assert.match(svg, /width="640"/)
  assert.match(svg, /height="300"/)
  assert.match(svg, /<svg[\s>]/)
  assert.ok(statSync(join(root, 'docs/preview.svg')).size > 1000, 'preview.svg 疑似占位')
})

test('技能文件存在且覆盖零焦点与重装提示', () => {
  const skill = read('skills/edge-browser-ops/SKILL.md')
  assert.ok(skill.length > 1000)
  assert.match(skill, /edge_dom_batch/)
})

test('桥接体积上限足以承载大结果与大附件', async () => {
  const bridge = await import('../dom-bridge.js')
  assert.ok(bridge.MAX_BODY_BYTES >= 32 * 1024 * 1024, 'MAX_BODY_BYTES 应至少 32MB')
  const ext = read('edge-ext/background.js')
  assert.ok(ext.includes('RESULT_TOO_LARGE'), '扩展回传失败时应给出 RESULT_TOO_LARGE')
})

test('eval_file 不再吞桥接错误，点击不再补第二次', () => {
  const tools = read('dom-tools.js')
  assert.ok(tools.includes('allowNull'), 'eval_file 应走允许 null 的 evaluate 通道')
  assert.ok(!tools.includes('重定位后重试成功'), 'trusted 点击不应再补点第二次')
  assert.ok(tools.includes('submitFallback'), '表单提交兜底应改为显式开关')
})

test('公共包不得出现内网业务词或已剥离的脚本', () => {
  const files = ['index.js', 'page-tools.js', 'dom-tools.js', 'dom-bridge.js', 'cordis.patch.yml',
    'README.md', 'INSTALL.md', 'docs/DETAIL.md', 'docs/PRD-focus.md',
    'skills/edge-browser-ops/SKILL.md', 'locale/zh.json', 'locale/en.json']
  const banned = /iot-search|iot-system|edge_search_iot_attribute|edge_read_iot_system_menu|yukework|iot-admin|明道云|@local\/|SKU号段|Pad型号/
  for (const file of files) {
    const hits = read(file).split('\n').map((line, i) => [i + 1, line]).filter(([, line]) => banned.test(line))
    assert.deepEqual(hits, [], `${file} 含内网残留：行 ${hits.map(([n]) => n).join(',')}`)
  }
  assert.ok(!read('page-tools.js').includes('IoT'), 'page-tools.js 的工具描述不应出现 "IoT"')
})

test('工具计数文案与注册数一致，且文档/预览图不残留旧计数', () => {
  assert.equal((read('page-tools.js').match(/register\('edge_/g) || []).length, 18)
  assert.equal((read('dom-tools.js').match(/reg\('edge_dom_/g) || []).length + 1, 19)
  const svg = read('docs/preview.svg')
  assert.ok(svg.includes('18 个 UIA 工具'), 'preview.svg 应写 18 个 UIA 工具')
  assert.ok(!svg.includes('20 个'), 'preview.svg 仍残留 20 个')
})

test('文档引用的脚本都真实存在，且体积口径与源码一致', () => {
  const detail = read('docs/DETAIL.md')
  const ps1 = [...detail.matchAll(/([A-Za-z0-9_-]+\.ps1)/g)].map((m) => m[1])
  assert.ok(ps1.length >= 5, 'DETAIL 应列出 UIA 依赖脚本')
  for (const name of ps1) assert.ok(exists(name), `DETAIL 引用了不存在的脚本：${name}`)
  assert.ok(detail.includes('32 MB'), 'DETAIL 应写桥接请求体上限 32 MB')
  assert.ok(!detail.includes('请求体上限 1 MB'), 'DETAIL 仍是旧的 1 MB 口径')
})

test('edge_dom_wake 的恢复路径依赖 execFile 导入', () => {
  const index = read('index.js')
  assert.match(index, /import\s*\{\s*execFile[^}]*\}\s*from\s*'node:child_process'/, 'index.js 缺少 execFile 导入')
})

test('多标签并发回归：宿主超时预算、扩展无批次屏障、后台标签自动解除节流', () => {
  const index = read('index.js')
  assert.match(index, /timeoutMs:\s*300000/, 'DOM 工具的宿主超时预算应为 300000ms')
  const tools = read('dom-tools.js')
  assert.ok(tools.includes('EVAL_FILE_MAX_TIMEOUT = 240000'), 'eval_file 应有 240000ms 上限常量')
  assert.ok(tools.includes('Emulation.setFocusEmulationEnabled'), '应通过焦点模拟解除后台标签定时器节流')
  assert.ok(tools.includes('Page.setWebLifecycleState'), '应保留后台冻结解冻')
  const bg = read('edge-ext/background.js')
  assert.ok(!/await Promise\.all\(workers\)/.test(bg), '扩展不应再有 /next 批次屏障（await Promise.all(workers)）')
  assert.ok(bg.includes('inFlight') && bg.includes('MAX_INFLIGHT'), '扩展应按在途计数独立执行命令')
  const ext = JSON.parse(read('edge-ext/manifest.json'))
  assert.equal(ext.version, '0.7.7')
})

test('入口文件注册两层工具并启动桥接', () => {
  const index = read('index.js')
  assert.match(index, /registerDomTools/)
  assert.match(index, /startDomBridge/)
  assert.match(index, /registerPageTools/)
})
