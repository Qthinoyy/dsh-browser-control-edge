import { execFile, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerPageTools } from './page-tools.js'
import { callDom, startDomBridge, stopDomBridge } from './dom-bridge.js'
import { registerDomTools } from './dom-tools.js'

export const inject = ['tools', 'sandboxPolicy', 'skills']
const skillFile = fileURLToPath(new URL('./skills/edge-browser-ops/SKILL.md', import.meta.url))
const skillDir = fileURLToPath(new URL('./skills/edge-browser-ops', import.meta.url))

function readSkill() {
  const text = readFileSync(skillFile, 'utf8')
  const meta = {}
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (front) {
    for (const line of front[1].split(/\r?\n/)) {
      const colon = line.indexOf(':')
      if (colon > 0) meta[line.slice(0, colon).trim()] = line.slice(colon + 1).trim()
    }
  }
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
  return {
    name: meta.name || 'edge-browser-ops',
    description: meta.description || '在日常 Edge 上用 edge_* 工具操作网页。',
    content: body,
  }
}

export function apply(ctx) {
  if (process.platform !== 'win32') return
  // 在插件上下文仍 active 时把 sandboxPolicy 服务引用捕获下来：热重载/重装后个别工具闭包可能仍
  // 持有已失活的 ctx，每次调用再去 ctx.sandboxPolicy 会抛 "cannot get required service ... in inactive context"
  // （batch / shot 实测踩到）。捕获服务引用 + 明确报错可以避免这种"工具突然全废"的假象。
  const sandboxPolicy = ctx.sandboxPolicy
  const policyMode = (session) => {
    try { return sandboxPolicy.resolve({ session }).mode }
    catch (error) { throw new Error('无法读取当前会话的权限模式（插件上下文可能已失效，请用 plugin_manager 重新安装本插件后再试）：' + String(error?.message ?? error)) }
  }
  const lifetime = new AbortController()
  ctx.effect(function* () {
    yield () => lifetime.abort()
    for (const dispose of registerPageTools(ctx, lifetime)) yield dispose
    const skills = ctx.skills
    if (skills) {
      // 技能文件读失败不能连带 DOM 工具注册不上：单独兜住
      let definition = null
      try {
        definition = readSkill()
      } catch (error) {
        try { ctx.logger?.warn?.('[edge-browser-ops] 技能读取失败，已跳过技能注册：' + String(error?.message ?? error)) } catch {}
      }
      if (definition) {
        yield skills.register({
          name: definition.name,
          description: definition.description,
          content: definition.content,
          source: 'bundled',
          resourceBase: { kind: 'directory', path: skillDir },
          invocation: { modelInvocable: true, userInvocable: true },
        })
      }
    }

    const bridge = startDomBridge().catch((error) => { try { ctx.logger?.warn?.('[edge-browser-ops] 桥接启动失败：' + String(error?.message ?? error)) } catch {} return null })
    yield () => { stopDomBridge(); void bridge }

    // —— 扩展保活看门狗：SW 休眠后 ping 会超时；无 Edge 进程时拉起一次 ——
    const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    let idleFailures = 0
    let lastRecoveryAt = 0
    const probe = async () => {
      try {
        const value = await callDom('dsh.ping', {}, '', 2500)
        if (value && value.ok === true) { idleFailures = 0; return true }
      } catch {}
      idleFailures++
      return false
    }
    const recover = async () => {
      if (Date.now() - lastRecoveryAt < 300000) return 'cooldown'
      lastRecoveryAt = Date.now()
      try {
        const processes = await new Promise((resolve) => {
          const ps = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
          execFile(ps, ['-NoProfile', '-Command', '(Get-Process msedge -ErrorAction SilentlyContinue | Measure-Object).Count'], { windowsHide: true, timeout: 8000 }, (error, stdout) => resolve(error ? -1 : Number(String(stdout).trim())))
        })
        if (processes === 0) {
          const child = spawn(edgePath, ['--new-window', 'about:blank'], { detached: true, stdio: 'ignore', windowsHide: false })
          child.unref()
          return 'launched-edge'
        }
        return processes > 0 ? 'edge-running-extension-asleep' : 'probe-failed'
      } catch { return 'recover-error' }
    }
    const watchdog = setInterval(async () => {
      const alive = await probe()
      if (!alive && idleFailures >= 3) {
        const outcome = await recover()
        if (outcome === 'launched-edge') idleFailures = 0
      }
    }, 30000)
    yield () => clearInterval(watchdog)

    const register = (name, description, parameters, handler) => ctx.tools.register({
      name,
      description,
      parameters,
      // 宿主工具层预算。必须大于最长的内部等待：eval_file 的 timeoutMs 上限 240000（扩展侧）
      // + 附件读取/桥接往返余量；旧值 130000 会把 eval_file(timeoutMs=240000) 在 130s 处拦腰截断，
      // 脚本可能已经在页面里跑了一半，调用方却拿不到任何返回值。
      timeoutMs: 300000,
      // 本地 Windows Edge 工具不随会话的执行主机迁移。DSH 0.4+ 的 ToolDefinition.host 缺省按
      // “仅本机”处理，切到远端执行主机的会话会得到 HOST_UNSUPPORTED；independent 让它们照常运行。
      // 0.3.x 已支持同一取值；0.2.2-rc.5 注册时不校验未知字段，低版本不受影响。
      host: 'independent',
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const session = exec.agent?.session
        if (!session || policyMode(session) !== 'danger-full-access') {
          throw new Error('DOM 接管会操作你真实的 Edge 标签页，仅在当前会话使用「完全权限」时运行。')
        }
        return await handler(args, exec)
      },
    })
    for (const dispose of registerDomTools(register, callDom)) yield dispose
    yield register('edge_dom_wake', '检查扩展是否还活着；若 service worker 休眠则尝试恢复（无 Edge 进程时拉起一次 Edge 窗口）。返回诊断结论。', {
      type: 'object', properties: {}, additionalProperties: false,
    }, async () => {
      const alive = await probe()
      if (alive) return '扩展正常（dsh.ping 成功）。'
      const outcome = await recover()
      const after = await probe()
      const messages = {
        'launched-edge': '扩展无响应且没有 Edge 进程，已拉起一个 Edge 窗口，请等 5~10 秒后再试。',
        'edge-running-extension-asleep': 'Edge 在运行但扩展未响应：请在 edge://extensions 重新加载 DSH Edge Bridge。',
        cooldown: '刚做过一次恢复尝试（5 分钟冷却），请稍后再试。',
        'probe-failed': '无法判断 Edge 进程状态，请手动检查。',
        'recover-error': '恢复过程出错，请手动检查 Edge 与扩展。',
      }
      return (messages[outcome] ?? outcome) + (after ? '（随后 ping 已恢复）' : '')
    })
  }, 'edge-browser-control-edge')
}