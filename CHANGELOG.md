# 变更记录

本文件是**上架用的简明版本记录**（面向插件市场/详情页）；3.6.x 的逐条技术细节、缺陷复现与实测数据见 [CHANGELOG-3.6.x.md](./CHANGELOG-3.6.x.md)，安全说明见该文件第 5 节。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循语义化版本。

## 3.7.6 — 2026-12-28

兼容 DSH 0.4.0-rc.1（并覆盖 0.4.x 后续版本），同时保留 0.2.2-rc.5 与 0.3.x。

### 兼容
- **`engines.dsh` 放宽为 `>=0.2.2-rc.5 <5.0.0-0`**：旧区间 `>=0.2.2-rc.5 <0.3.0-0 || >=0.3.0-0 <0.4.0-0` 会拒绝 0.4.0-rc.1 —— 真实 DSH 0.4.0-rc.1 执行 `dsh plugin add` 时报 `Plugin @ouyangqiusheng/dsh-browser-control-edge@3.7.5 is incompatible with dsh 0.4.0-rc.1`、`nothing was installed`。新区间连续覆盖 0.2.2-rc.5、0.3.x、0.4.x（含 `0.4.0-rc.1` 等预发布版），继续拒绝 `5.0.0-0` 及以上。
  - 用 profile 里的 `semver@7.8.6` 按 DSH 的 `{ includePrerelease: true }` 规则核对：`0.2.2-rc.5` / `0.2.2` / `0.3.0-rc.1` / `0.3.0` / `0.4.0-rc.1` / `0.4.0` / `4.99.99` 均接受，`0.2.2-rc.4` / `0.2.1` / `5.0.0-0` / `5.0.0` / `6.0.0` 均拒绝；旧区间对 `0.4.0-rc.1` 为 `false`。
- **工具声明 `host: "independent"`（DSH 0.4 执行主机路由）**：18 个 UIA 与 19 个 DOM 工具都操作本机 Edge，不应随会话的执行主机迁移。0.4 起 `ToolDefinition` 支持 `host`，缺省按「仅本机」处理——会话选中远端执行主机时调用会得到 `HOST_UNSUPPORTED`；声明 `independent` 后仍调用本机 Edge。`0.3.0-rc.1` 已原生支持该取值，`0.2.2-rc.5` 的 `ctx.tools.register` 不校验未知字段，旧宿主不受影响。
- **其余 DSH API 审计结论：无需改动**。对照 DSH 0.4.0-rc.1 源码与 upgrade guides：`ctx.tools.register`（`ToolDefinition` 的 `output { schema, render }` / `timeoutMs` 仍有效）、`ctx.skills.register`（`source: 'bundled'` + `invocation` + `resourceBase` 仍合法）、`sandboxPolicy.resolve({ session }).mode`、`ctx.effect(fn, label)`、工具 `exec.agent?.session` / `exec.signal` 均保留；未使用 `agentLoop.create`、`tools.definitions`、`ctx.timer`、`ctx.on(..., boolean)` 等已变更接口。
- **真实隔离宿主验证**：在独立 `DSH_HOME`（不触碰现有 profile）中 `dsh plugin add` 成功并自动启用 bundle；DSH 0.4.0-rc.1 启动后经探针确认注册了 18 个 `edge_*` + 19 个 `edge_dom_*`（合计 65 个工具）、`edge-browser-ops` 技能（bundled、directory 资源基），工具 `host` 为 `independent`、`timeoutMs` / `output.schema` 正常，stderr 为空。

### 文档与测试
- 新增 `test/host-compat.test.mjs`：`engines.dsh` 版本区间（含预发布语义）、入口 `inject`、UIA 工具注册的 `host` / 超时 / 输出 schema / 完全权限门禁、DOM 注册声明；移除 `host: "independent"` 或收窄区间会直接失败。
- README / INSTALL / `docs/DETAIL.md` / `docs/PRD-focus.md` / `docs/preview.svg` / PUBLISH 的 DSH 版本口径统一更新为 `0.2.2-rc.5` – `0.4.x`。
- 测试：`node --test` **33/33** 通过。

## 3.7.5 — 2026-12-21

多标签并发：修掉 3 个让「多对话 / 多标签同时调插件」失败的问题。

### 修复
- **扩展 0.7.7：去掉 `/next` 的"批次屏障"**。旧实现把每次 `/next` 取到的命令开 worker 并发跑完后 `await Promise.all` 才去取下一批 —— 一个长脚本（`edge_dom_eval_file` 可达 240s）会把之后到达的**其他标签**命令全部堵在队列里，多标签并行实际退化成串行（实测 4 个 1.5s 的并发调用被拆成 2 批、总耗时 3.2s）。现在每个命令独立执行，轮询不等命令完成（全局在途上限 24），新命令到达即下发。
- **宿主工具层超时 130000ms → 300000ms**：DOM 工具注册时写死 130s，而 `edge_dom_eval_file` 的 `timeoutMs` 允许到 240s。用户传 `timeoutMs=240000` 时在 130s 就被宿主截断，脚本可能已经跑了一半，调用方却拿不到 `okCount/errors/planIds` 任何返回值。现在宿主预算 300s > 内部最长 240s + 余量。
- **`edge_dom_eval_file` 的 `timeoutMs` 上限显式校验**：超过 240000 直接报错说明上限，不再"接受参数然后被宿主静默截断"。
- **自动解除后台标签的定时器节流（关键）**：插件在首次接触某标签时（`evaluate` / `awaitInPage` / `eval_file` 前）除了 `Page.setWebLifecycleState('active')`，再发 `Emulation.setFocusEmulationEnabled({enabled:true})` —— 页面内"模拟聚焦/可见"（DevTools 的 *Emulate a focused page*）：**不激活窗口、不切标签、不抢系统焦点**（实测前台窗口句柄前后一致），但隐藏标签里的 `setTimeout(100)` 从 ≈1000ms 恢复到 ≈105ms；跨页面导航仍有效。缓存 60s，超时重试时强制重发。
- **扩展 0.7.7**：调试会话失效（如 onDetach 后）时自动清状态、重新附着并重试一次。

### 实测数据（为什么之前必挂）
- Chrome 对**隐藏标签**的定时器节流：`setTimeout(100)` 实测 ≈ 1000ms（visible 标签 ≈ 107ms，**慢约 9 倍**），且同一窗口同一时刻只有一个标签是 visible。
- 4 个后台标签并行跑 UI 建包脚本：3 个被节流 → 单包 UI 建包从 4.3s 变成 ~25s+，25 个包必然超 130s/240s，于是全部被宿主超时截断、拿不到 `okCount/errors/planIds`。
- 启用焦点模拟后同样 4 个隐藏标签：`setTimeout(100)` 实测 104~114ms，`document.visibilityState=visible`、`hasFocus()=true`，UI 脚本恢复 ~4.5s/包。
- 纯接口脚本（页面内 `fetch`，不靠 `setTimeout` 轮询）本来就不受节流影响：同日 4 对话 200/200 创建成功。

### 文档
- `docs/DETAIL.md` 新增「多标签并发与后台标签节流」；`INSTALL.md` / `docs/DETAIL.md` 扩展版本 0.7.6 → 0.7.7；`skills/edge-browser-ops/SKILL.md` 补多标签并行指引。
- 测试：新增 `test/eval-file.test.mjs`（桩 CDP 校验 timeoutMs 上限、首次接触发解冻+焦点模拟两步命令），smoke 增加并发回归守卫。

## 3.7.4 — 2026-12-14

元数据修正：`author` 补上 GitHub 主页（原来只有名字），`maintainers` 同步。无代码改动。

## 3.7.3 — 2026-12-13

兼容 DSH 0.3.0。

- **`engines.dsh` 放宽到 `>=0.2.2-rc.5 <0.3.0-0 || >=0.3.0-0 <0.4.0-0`**：原来的 `>=0.2.2-rc.5 <0.3.0` 在 semver 预发布规则下**排除 0.3.0-rc.1**，DSH 升级到 0.3.0 后会拒绝安装/激活本插件。显式 `||` 分支让 0.2.2 与 0.3.x 都通过，同时仍挡住 0.4。
- 无代码改动；`node --test` 23/23、`plugin_audit` 36/36。

## [3.7.2] — 2026-12-12

### 变更（发布形态）
- **bundle patch 只保留本插件自身一行**：移除 `@deepseek-ai/dsh-browser-use` 与 `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp` 两条 insert。它们不是本插件的能力，却会让"未预装这两个官方包的机器"在安装时报 `2 entries did not activate`（本次迁移后实测）。
- **`package.json` 去掉这两条 `dependencies`**：包现在**零运行时依赖**，不会再给用户重复装一份 Playwright MCP。需要那套能力的用户，在插件市场单独安装官方包即可。

## [3.7.1] — 2026-12-11

### 修复
- **`execFile` 导入回归**：3.7.0 剥离内网工具时误删了 `execFile` 的 import，`edge_dom_wake` 的恢复路径（Edge 未运行时自动拉起）恒失败并回「恢复过程出错」。已恢复。
- **命名残留**：bundle patch 的 entry id 与 `ctx.effect` 标签 `edge-iot-system-menu` → `edge-browser-control-edge`（只影响配置键/日志，不影响工具）。
- **工具描述与参数示例去业务化**：`edge_select_option` 的「IoT 后台 / Pad型号」、`edge_click_row_button` 的「灰度」、`edge_find_*` 的「SKU号段」示例改为通用文案。
- **UIA 脚本去业务写死**：`dropdown.ps1` 不再用 `'SKU号段'` 文本特征判定下拉是否展开/找首个选项（改按控件类型判定，仍支持显式 marker）；`table-read.ps1` 去掉 iot 专用表头组过滤。
- 死代码清理：`index.js` 的 `busy`、`dom-tools.js` 的 4 个未用表达式常量、`dom-bridge.js` 的 `waiter` 对象。

### 文档
- DETAIL：删掉已剥离的 `iot-search.ps1` 引用；请求体上限 1 MB → **32 MB**；0.7.5/0.7.6 加固归属修正；补齐 18 个 UIA 工具全名与 `host_permissions` 说明；测试章节补 `shot-scope.test.mjs`。
- INSTALL：扩展版本字段门槛 `<0.7.6` → `<0.7.5`；`EVENT_TIMEOUT` 归因修正（插件侧 10 秒事件缓存）；上架材料清单补 locale 与 PRD。
- PRD：补 **L0+**（两处 `ZERO-FOCUS-EXCEPTION`）分级。
- SKILL：工具表补全（`edge_click_row`、DOM 19 个）；白名单统一为 7 个根。
- 冒烟测试新增「内网残留守卫 / 文档与工具计数自检 / `execFile` 导入守卫」。

## [3.7.0] — 2026-12-11

### 变更（工具面收缩，公开包不再含内网内容）
- **内网专用工具剥离**：`edge_search_iot_attribute`（IoT 后台「系统属性」搜索）与 `edge_read_iot_system_menu`（「系统」菜单探测）连同 `iot-search.ps1` / `iot-system.ps1` 移到独立内网补充包 `@local/dsh-edge-iot-tools`（私有、不随通用包分发）。通用包 UIA 工具 20 → **18 个**。
- **业务文案中性化**：健康检查按钮正则、`edge_dom_parallel` 说明、README/DETAIL/PRD/SKILL 中涉及具体业务系统（学习包、明道云、IoT 后台）的描述改为通用表述；`edge_row_url` 描述改为"行详情深链"。
- 通用包内不再出现任何内网域名或业务名词。

### 迁移
- 原先依赖那两个工具的技能/脚本：额外安装 `@local/dsh-edge-iot-tools`（`install_bundle` 传目录路径）即可，工具名与参数不变。

## [3.6.9] — 2026-12-11

### 修复
- **桥接请求体上限 1 MB → 32 MB**（`/result`、`/call`、`/event`）。此前超过 1 MB 的结果会被 413 静默丢弃，表现为 15~20 s 的假超时：大截图（PNG 约 >750 KB）、`edge_dom_eval_file`/eval 返回大值都会中招。
- **扩展 0.7.6**：结果回传失败（413/网络错误）时补发一条 `RESULT_TOO_LARGE` / `RESULT_POST_FAILED` 说明，宿主不再白等到超时；版本号可在 `edge_dom_ping` 末尾看到。
- **`edge_dom_eval_file` 不再吞掉桥接错误**：`tabId` 不存在等错误原先打印字面量 `null`，现在如实报"没有匹配的标签页 / 桥接调用失败"。
- **点击重复提交收紧**：`trusted:"true"` 的点击在 `waitFor` 没等到结果时**不再补点第二次**（原先会重新定位再点一次）；`waitUrlChange` 的表单提交兜底改为显式 `submitFallback:"true"` 才执行。

### 变更
- `edge_dom_batch` 的 `click` 步新增 `submitFallback` 参数（默认关闭）。
- 冒烟测试新增体积上限、扩展回传兜底、eval_file 错误通道、重复点击回归检查（现共 14 项）。
- **升级后请新开一个会话**：DSH 会话创建时绑定工具实现，重装插件后旧会话可能仍持有旧模块，表现为 `edge_dom_batch`/`edge_dom_shot` 报 `sandboxPolicy` inactive context 或 `BRIDGE_TIMEOUT`（其它工具正常），新会话立即恢复。

## [3.6.8] — 2026-12-11

首个按**上架标准**整理的版本。功能与 3.6.7 一致，补齐市场要求的合规与文档材料，并吸收一轮全量自查的修复。

### 新增（上架材料）
- `LICENSE`（MIT）与 `package.json` 的 `license` 字段。
- 本文件 `CHANGELOG.md`。
- `docs/DETAIL.md`：架构、零焦点设计、安全模型、工具清单、兼容性与验收基线。
- `docs/preview.svg`：640×300 市场详情图。
- `test/`：`node --test` 冒烟用例（包清单/许可/版本一致性/模块导出/文档存在性/零焦点回归）。

### 修复（3.6.8 自查，详见 CHANGELOG-3.6.x.md 第 0A 节）
- 写操作不再被自动重发；点击不再可能点两次；真实鼠标点击不再抢焦点（移除 `Page.bringToFront`）。
- 零焦点口径写准：自绘下拉展开与原生文件上传两处需要**短暂切前台标签**，已在代码标注 `ZERO-FOCUS-EXCEPTION`、在 `docs/DETAIL.md` 说明，并由冒烟测试锁定（新增 `Page.bringToFront` 会直接失败）。
- `test/` 覆盖零焦点、`#tab:` 定位翻译、导航三层校验、包清单/许可证/版本一致性等 12 项。
- `tabId` 全工具可用；`tabId` 与 `urlContains` 冲突、非数字 `tabId` 均明确报错。
- **导航不再空转**：`#tab:<id>` 定位串统一翻译，`Page.navigate` 增加三层校验（桥接错误、`errorText`、落点核对）。
- 页面异常 / `null` 不再伪装成成功；桥接业务错误原样上抛。
- `edge_dom_batch` 参数与语义修正（`healthCheck`/`appIdle`、必填校验、步骤超时停批、`autoRecover` 不重放已完成写步）。
- 抓包、截图、`edge_dom_eval_file`、桥接健壮性与扩展 0.7.5 的多处加固。

### 变更
- `edge_dom_ping` 结果末尾打印扩展版本（`扩展版本：0.7.5`），可直接判断扩展是否已重载。
- 分发定位由"仅内部分发"改为"可直接在市场安装，同时保留 tgz / 私有 registry 分发"。
- 包名由私有 scope 改为公开 scope：`@ouyangqiusheng/dsh-browser-control-edge`（`cordis.patch.yml`、技能文档、PRD 已同步）。
- 补公开发布元数据：`author` / `repository` / `homepage` / `keywords`（含 `dsh-plugin`、`deepseek-harness`）。
- `engines` 放宽：`dsh: ">=0.2.2-rc.5 <0.3.0"`、`node: ">=22"`。

## [3.6.7] — 2026-12-03
- 修 3.6.5 / 3.6.6 引入的两个真实缺陷：缩放截图后页面视口被压坏（现截完自动复原）；重放一条本来就失败的请求会输出假成功。
- 截图 `tabId` 报错文案、crop 越界、无记录文案、`url` 别名、`maxWidth/maxHeight` 下限等一批小问题。

## [3.6.6] — 2026-12-03
- 新增页面级抓包：`edge_dom_requests`（列表 + `detail`）、`edge_dom_request_detail`、`edge_dom_replay`；跟踪器 v2 记录请求头/响应头/响应体（文本类 ≤6000 字符，超长标记截断）。
- 非 GET/HEAD 重放必须 `allowWrite:"true"`。

## [3.6.5] — 2026-12-03
- 新增 `edge_dom_shot`：可视区 / 元素 / 区域 / 整页截图，走 `Page.captureScreenshot`，全程零焦点。

## [3.6.4] — 2026-12-02
- 打包与版本差异文档；`edge_dom_*` 工具补齐 `tabId` 定位、参数校验与错误文案。

## [3.6.0] — 2026-11-30
- DOM 工具族成型：点击 / 填写 / 下拉 / 上传 / 等待 / 批量 / 并行 / 开页 / 关页，全部通过 `chrome.debugger` 在后台标签执行，不激活窗口。

## [3.1.6] — 2026-11-25
- 基线版本：20 个 `edge_*` UIA 工具 + `edge-browser-ops` 技能。
