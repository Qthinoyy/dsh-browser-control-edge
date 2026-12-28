# 设计与实现细节（DETAIL）

面向插件市场详情页与需要审计实现的读者。安装步骤见 [../INSTALL.md](../INSTALL.md)，用法与坑位见 [../skills/edge-browser-ops/SKILL.md](../skills/edge-browser-ops/SKILL.md)，版本记录见 [../CHANGELOG.md](../CHANGELOG.md)。

---

## 1. 这个插件解决什么问题

DSH 自带两套浏览器能力：Playwright MCP（受控浏览器）与 UIA 页面工具（真窗口）。前者不带用户已登录的站点，后者只能操作"暴露到辅助功能树"的原生控件，遇到 Vue/React 自绘组件（虚拟下拉、自绘复选框、遮罩层按钮）就点不动，也不能上传文件。

本插件补的是第三块：**在用户日常已登录的 Edge 上，用 CDP 操作真实页面**，且不激活窗口、不移动真实鼠标。代价是需要一个随包分发的 Edge 扩展（MV3，`chrome.debugger` 权限）。

## 2. 三层架构

```
DSH 工具层（宿主进程内）
├─ page-tools.js   18 个 edge_*      → 本机 PowerShell 脚本（UIA / 辅助功能树）
└─ dom-tools.js    19 个 edge_dom_*  → 桥接 HTTP → Edge 扩展 → CDP
        │
        ▼
dom-bridge.js   127.0.0.1:48231（宿主进程内 HTTP 服务）
        │  命令下发（扩展长轮询 /next）· 结果回传（POST /result）· 事件转发（/event）
        ▼
Edge 扩展 DSH Edge Bridge（MV3，0.7.7，随包分发）
        │  chrome.debugger 附着目标标签，逐条 sendCommand
        ▼
用户日常 Edge（沿用已有登录态与 Cookie）
```

### 2.1 工具层

- `page-tools.js`：只依赖 Windows + Edge，通过 `edge-page.ps1`、`dropdown.ps1`、`table-read.ps1`、`row-action.ps1`、`find-across-pages.ps1` 走 UIA/辅助功能树。装完即可用，不需要扩展。
- `dom-tools.js`：全部走 CDP。负责参数校验、定位（`urlContains` / `tabId`）、结果解包、重试语义、抓包与截图的落盘。

### 2.2 桥接（`dom-bridge.js`）

- 仅监听 `127.0.0.1:48231`，校验请求 `Origin`；请求体上限 32 MB（超限返回 413，错误码 `BODY_TOO_LARGE`）。
- 命令走内存队列：扩展用长轮询 `/next` 拉取（最长约 9 秒），执行后 `POST /result`。响应端断开时命令回队，不静默丢失；端口被占用时明确报错而不是"假复用"。
- 事件转发：`Page.fileChooserOpened`、`Page.javascriptDialogOpening`、`Page.frameNavigated` 带 `tabId` 与时间戳入队，工具侧按 `tabId` + `since` 过滤，避免拿到其它标签或上一轮的旧事件。

### 2.3 扩展（`edge-ext`）

- MV3 Service Worker 长轮询桥接；`chrome.debugger` 附着后逐条发送 CDP 命令。
- 0.7.5 → 0.7.6 加固：0.7.5 用 `chrome.debugger.getTargets()` 核对真实附着状态、监听 `onDetach`/标签关闭清状态（用户打开 DevTools 后能自动恢复）、把扩展侧超时预算改为**早于宿主超时先失败**（避免宿主放弃后命令仍在页面执行）；0.7.6 补结果回传失败的 `RESULT_TOO_LARGE` / `RESULT_POST_FAILED` 说明，避免大结果被静默丢弃；0.7.7 去掉 `/next` 的批次屏障（每个命令独立执行、轮询不等命令完成，全局在途上限 24）；调试会话失效（如 `onDetach` 后）自动清状态、重新附着、重试一次。
- 权限只有四项：`debugger`、`tabs`、`alarms`、`offscreen`（`offscreen` 用于让 SW 常驻轮询，避免休眠导致自动化静默失效）。
- `host_permissions` 两段：`http://127.0.0.1/*`（轮询本机桥接）与 `<all_urls>`（供 `chrome.debugger` 附着任意目标页时的目标声明；不含 content script 注入）。

## 3. 零焦点与低焦点边界

| 级别 | 行为 | 适用 |
|---|---|---|
| L0 | 不激活窗口、不切前台标签、不移动系统鼠标：后台开标签、CDP 键盘/鼠标事件、`Runtime.evaluate`、截图、抓包 | 绝大多数 `edge_dom_*` 与 UIA 读操作 |
| L0+（已知例外，有且仅有两处） | 先 `Page.bringToFront` 把目标标签切到前台，再用 CDP 输入；不移动真实鼠标、不调用 `SetForegroundWindow` | 自绘下拉展开（`actSelect`）、原生文件选择器上传（`actUpload` 路径 1） |
| L1 | 短促激活窗口再还原前台（会有一次可见的窗口切换） | `edge_open_site`、需要真实前台焦点的 UIA 兜底路径 |

为什么下拉和上传需要 L0+：Element Plus 的下拉在 `mousedown` 时展开，后台标签的输入事件会被浏览器节流；
原生文件选择器只在标签处于前台时触发 `Page.fileChooserOpened`。两处在代码里都标注为
`ZERO-FOCUS-EXCEPTION`，`test/smoke.test.mjs` 会拦截任何新增的 `Page.bringToFront`。

其余约束：DOM 工具不调用 `SetForegroundWindow`，不移动真实鼠标；真实鼠标坐标点击仅在 `edge_*` UIA 路径中作为兜底。

## 4. 关键机制

### 4.1 定位与错误语义

- `urlContains`（URL 片段匹配）与 `tabId`（精确 id）二选一；同时给两个、或 `tabId` 非纯数字，直接报错，不做"静默清洗"。
- 内部统一用 `#tab:<id>` 表示 tabId 定位，并在工具注册入口集中翻译成 `tabId` —— 历史缺陷是某些命令（`Page.navigate`、悬停的鼠标事件）把该串当 `urlContains` 交给扩展，扩展匹配不到标签、指令被静默丢弃却回报成功。现在任何调用点都不会漏。
- 结果信封：页面脚本异常、返回 `null`、桥接业务错误（`NO_TAB_FOR`、`PORT_IN_USE` 等）都上抛为工具错误，不再包装成"成功 + undefined"。

### 4.2 重试语义（避免重复提交）

- 只有**只读探测**（读文本、量尺寸、等条件）允许在 `BRIDGE_TIMEOUT` / 执行上下文丢失时解冻重试。
- **写操作**（点击、填写、上传、接口写、请求重放）传 `retry:false`：超时后如实报错，不重发。
- 扩展侧预算 `max(1500, min(调用方超时 - 1000, 上限))`，保证扩展先于宿主失败，宿主不会在命令仍执行时重试。

### 4.3 导航校验

`Page.navigate` 之后做三层校验：桥接层 `ok:false` 上抛 → `Page.navigate` 的 `errorText`（如 `net::ERR_NAME_NOT_RESOLVED`）上抛 → 等待就绪后核对落点（跨域视为失败；同路径但页面完全没变化也视为失败）。只改 hash 的同文档跳转不误报。

### 4.4 抓包（页面级）

- 页面内注入跟踪器 v2：包装 `window.fetch` 与 `XMLHttpRequest`，幂等（`v>=2` 不重复注入）。
- 环形 120 条；文本类响应最多留 6000 字符，超长附 `…[已截断]`；二进制或超 2 MB 只留响应头；请求/响应头各 ≤40 项、单值 ≤300 字符。
- 非文本 body（`FormData` / `Blob`）标记为不可重放，`edge_dom_replay` 直接拒绝而不是拼成 `[object FormData]` 发出去；重放加 `cache:"no-store"` 并丢弃条件请求头。

### 4.5 截图

`Page.captureScreenshot` + `Emulation.setDeviceMetricsOverride`。只要 capture 可能改过视口（整页 / 区域超出视口 / 有缩放），结束后都复原；截前按像素上限 40 MP 预估拦截；`format` 只接受 png/jpeg，`selector`/`crop`/`fullPage` 互斥。

### 4.6 上传

优先 `Page.setInterceptFileChooserDialog` → 点击触发 → `DOM.setFileInputFiles`；拿不到事件时兜底注入 `input[type=file]` 并派发 `change`。事件按 `tabId` + 触发时间过滤，避免跨标签拿错 `backendNodeId`。

## 5. 安全模型

- **权限**：插件工具要求会话处于完全权限（DSH 侧），因为 UIA 路径会执行本机 PowerShell。工具不会自行提权。
- **网络面**：桥接只监听回环地址，校验 `Origin`；不监听局域网、不做端口转发。
- **路径面**：`edge_dom_eval_file` 的脚本与附件有白名单（工作目录、`D:\agentWork`、`D:\code`、`D:\repo`、`~/.dsh`、`~/Documents`、`%TEMP%`），越界需显式 `allowOutsideRoots:"true"`；脚本 ≤2 MB、附件 ≤12 MB。
- **写保护**：`edge_dom_fetch` 的 POST/PUT/DELETE 与 `edge_dom_replay` 的写方法必须显式 `allowWrite:"true"`，否则返回 `WRITE_BLOCKED`。
- **凭据**：插件不托管任何账号密码，全部复用用户 Edge 里已有的登录态。

## 6. 工具清单

### 6.1 UIA 工具（18 个，`page-tools.js`）

`edge_open_site`、`edge_read_page`、`edge_click`、`edge_fill`、`edge_select_option`、`edge_scroll`、`edge_window`、`edge_tabs`、`edge_select_tab`、`edge_back`、`edge_forward`、`edge_read_table`、`edge_find_table_row`、`edge_find_row_across_pages`、`edge_click_row_button`、`edge_row_url`、`edge_click_row`（按行号/行内文本定位后点击）、`edge_set_focus_mode`（切换焦点策略）。

### 6.2 DOM 工具（19 个，`dom-tools.js`）

`edge_dom_ping`、`edge_dom_open`、`edge_dom_read`、`edge_dom_click`、`edge_dom_fill`、`edge_dom_select`、`edge_dom_hover`、`edge_dom_upload`、`edge_dom_wait`、`edge_dom_navigate`、`edge_dom_batch`、`edge_dom_parallel`（实验性）、`edge_dom_eval_file`、`edge_dom_fetch`、`edge_dom_requests`、`edge_dom_request_detail`、`edge_dom_replay`、`edge_dom_shot`、`edge_dom_wake`。

## 7. 兼容性与环境要求

| 项 | 要求 |
|---|---|
| 操作系统 | Windows（UIA 路径依赖 Windows 辅助功能树；DOM 路径同样按 Windows 验收） |
| 浏览器 | Microsoft Edge 120+（扩展 `minimum_chrome_version: 120`） |
| DSH | 0.2.2-rc.5 – 0.4.x（`engines.dsh: ">=0.2.2-rc.5 <5.0.0-0"`；`0.4.0-rc.1` 已实测） |
| 端口 | `127.0.0.1:48231` 可监听（同一台机器只允许一个 DSH 实例占用） |
| 权限 | 调用会话完全权限 |
| 扩展 | 需在 `edge://extensions` 打开开发者模式，加载随包 `edge-ext` 目录 |

**扩展必须手动加载一次**（浏览器扩展商店目前没有这个包），这是本插件上架后仍存在的前置步骤。加载后扩展随 Edge 启动自动生效；用 `edge_dom_ping` 结尾打印的 `扩展版本：0.7.7` 可判断是否已重载到最新。

DSH 0.4 起工具按执行主机路由：插件只操作**本机** Edge，因此 18 个 UIA 工具与 19 个 DOM 工具都声明 `host: "independent"`，会话切到远端执行主机时仍能调用本机 Edge，而不是报 `HOST_UNSUPPORTED`；0.3.x 已支持同一取值，0.2.2 宿主注册时忽略该字段。

## 8. 性能基线（2026-12 实测，可作为验收标准）

| 场景 | 耗时 |
|---|---|
| 单步 DOM 操作（读/点击/填写） | 3 – 7 ms |
| `edge_dom_batch` 3 – 5 步 | 11 – 30 ms |
| 后台 `edge_dom_open` 开页 | 约 0.1 s |
| 桥接命令往返 | 3 – 6 ms |
| 真实业务脚本（约 60 步 CDP 命令的完整流程） | 13 – 15 s |

## 9. 测试与验收

- `test/`（`node --test`，自动发现）：`smoke.test.mjs` 校验包清单与 `files` 白名单、许可证、版本一致性（插件版本 / 扩展 manifest / description 文案）、模块导出、文档与预览图存在性、零焦点回归（只允许已标注 `ZERO-FOCUS-EXCEPTION` 的两处前台切换）、`#tab:` 定位翻译回归、内网残留守卫与工具计数自检；
  `host-compat.test.mjs` 校验 `engines.dsh` 覆盖 `0.4.0-rc.1` 且保留 `0.2.2-rc.5`/0.3.x、拒绝 `5.0.0`，入口 `inject` 契约，UIA 工具的 `host: "independent"` / 超时 / 输出 schema / 完全权限门禁，以及 DOM 注册处的 `host` 声明；
  `shot-scope.test.mjs` 在桩 CDP 下校验 crop / fullPage / selector 三路的 clip 与缩放，并校验参数互斥与越界报错；
  `eval-file.test.mjs` 校验 `timeoutMs` 上限（>240000 报错）、首次接触标签下发解冻 + 焦点模拟两步命令（60s 缓存）、写操作超时不自动重发。
- 手工验收：`edge_dom_ping` 必须列出全部标签页且末尾打印扩展版本；`edge_dom_read` 能读任意页面正文；`edge_dom_batch` 跑一遍点击 + 填写 + 等待；截图落到 `%TEMP%\dsh-shots\` 后用 `read_image` 打开。
- 失败排查顺序：`edge_dom_ping` → `edge_dom_wake` → `edge://extensions` 重新加载扩展 → 再 ping。

## 10. 多标签并发与后台标签节流

- **并发是支持的**：桥接把不同标签的命令同时派给扩展，扩展为每条命令起独立任务（全局在途上限 24，桥接 `concurrency` 8 只作参考）；早期"一批跑完才取下一批"的批次屏障已在扩展 0.7.7 去掉。多个会话 / 多个标签同时调 `edge_dom_*` 互不阻塞。
- **每个工具调用在宿主侧最多 300000ms**（`index.js` 注册的 `timeoutMs`）；`edge_dom_eval_file` 的 `timeoutMs` 参数上限 **240000**（扩展侧 `withTimeout` cap），默认 20000。传超过 240000 会直接报错，不会再被静默截断。
- **隐藏标签会被 Chrome 节流，插件自动解除**：`document.visibilityState === 'hidden'` 的标签里浏览器把定时器压到 ≥1s（实测 `setTimeout(100)` ≈ 1000ms；visible 标签 ≈ 107ms，慢约 9 倍），且同一窗口同一时刻只有一个标签是 visible。3.7.5 起，插件在**首次接触某标签**时（`evaluate` / `awaitInPage` / `eval_file` 之前）发两步：
  1. `Page.setWebLifecycleState('active')` —— 取消后台冻结；
  2. `Emulation.setFocusEmulationEnabled({enabled:true})` —— 页面内模拟"聚焦/可见"（即 DevTools 的 *Emulate a focused page*）：**不激活窗口、不切换标签、不改窗口可见性、不抢系统焦点**（实测调用前后系统前台窗口句柄一致），但 `document.visibilityState` 变为 `visible`、`hasFocus()` 为 true，定时器恢复全速（实测 104~114ms）。跨页面导航仍有效；缓存 60s，超时重试会强制重发。
  - 因此后台隐藏标签里的 UI 脚本（如 25 个 UI 建包）现在也能按 visible 速度跑（~4.5s/包）；3.7.4 及更早没有这一步，隐藏标签慢约 9 倍（~25s/包）→ 多标签并行必超时。
  - 纯接口脚本（页面内 `fetch`）不受节流影响，本来就能同窗口多标签并行。
- **同一条会话里连续发多个工具调用**由 DSH 逐个执行；要并行请用多个会话/多标签各发一条（或页面内脚本自己并发）。

## 11. 已知限制

- 抓包是"页面级 fetch/XHR 账本"，不是网卡抓包：拿不到页面没有发出的请求，也拿不到 WebSocket 帧。
- 跨域 iframe 内元素支持有限（CDP 需要按 frame 定位，当前只覆盖主框架）。
- `edge_dom_parallel` 为实验性：并发多标签稳定性不足，生产建议用批量串行。
- 扩展被终端策略禁止开发者模式时，只剩 18 个 UIA 工具可用；本插件**不提供降级方案**（见 INSTALL 第五节）。
- 无远程/多机能力：桥接只在本机回环，不能跨机器驱动。
