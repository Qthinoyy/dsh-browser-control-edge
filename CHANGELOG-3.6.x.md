# DSH Edge Browser 3.6.x 变更说明（相对 3.1.6）

> **3.7.0 起的工具面变化见 [CHANGELOG.md](./CHANGELOG.md)**：两个内网专用工具已剥离到独立包，UIA 工具 20 → 18。
>
> 给内部同事：升级到 **3.6.9 + 扩展 0.7.6** 后，行为上有几处**默认值变了**，请先看第 2 节。
> 3.6.5 / 3.6.6 / 3.6.7 的问题已在 3.6.8 修掉，见第 0 节；扩展从 0.7.4 升到 0.7.6，需在 edge://extensions 重新加载一次。

## 0B. 3.6.9 修了什么（1 MB 体积上限的连带问题）

1. **桥接体积上限 1 MB → 32 MB**（`/result` / `/call` / `/event`）：1 MB 太小会把"大结果"直接 413 丢掉，宿主只看到 15~20s 假超时。实测：eval 返回 1.5MB、PNG 截图 >约 750KB 都会中招；12MB 附件转 base64 后 16MB 也需要这个上限。
2. **扩展 0.7.6**：结果回传失败时补发 `RESULT_TOO_LARGE` / `RESULT_POST_FAILED`，不再静默丢弃；`edge_dom_ping` 末尾可看到 0.7.6。
3. **`edge_dom_eval_file` 不再吞桥接错误**：错误 `tabId` 原先打印 `null`，现在如实报错。
4. **重复提交收紧**：`trusted:true` 点击 + `waitFor` 失败不再补点第二次；`waitUrlChange` 的表单兜底改为显式 `submitFallback:"true"`。
5. **升级后必须新开会话**：DSH 会话创建时绑定工具实现；重装插件后旧会话可能仍持有旧模块，表现为 `edge_dom_batch`/`edge_dom_shot` 报 `cannot get required service "sandboxPolicy" in inactive context` 或 `BRIDGE_TIMEOUT`（`edge_dom_read`/`ping` 却正常）。新开会话即恢复；已写进 INSTALL 排障表。

## 0A. 3.6.8 全量自查修了什么（5 个智能体并行审计 + 实机对抗）

> 3.6.8 是对整个插件做的一轮完整自查，共修 20+ 处；下面只列会影响使用的。

1. **写操作不再被自动重发（重要）**：`Runtime.evaluate` 超时后原本会"解冻 + 原样重发"，点击/填写/上传/接口/重放都可能在后台已经执行过一次的情况下再执行一次。3.6.8 起写类表达式禁止自动重试，只有只读探测才重试。
2. **点击不再可能点两次**：JS 点击已成功但 `waitFor` 没等到结果时，原先会补一次真实鼠标点击（"保存/提交"会被点两次）；现在如实报告"未观察到变化，已停止（未重复点击）"。
3. **零焦点承诺修正**：真实鼠标点击路径原先会 `Page.bringToFront` 并等页面获得焦点；已删除，后台标签同样能收 CDP 鼠标事件。
   仅剩两处必要例外（自绘下拉展开、原生文件选择器上传）需要短暂切前台标签，代码里标注 `ZERO-FOCUS-EXCEPTION`，`test/smoke.test.mjs` 会拦截任何未标注的新增。
4. **`tabId` 全工具可用 + 冲突报错**：`edge_dom_read/click/fill/select/hover/upload/wait/navigate/batch` 原先只认 `urlContains`；现在二者任选其一，同时给两个直接报错，`tabId` 非纯数字也报错（不再静默清洗）。
5. **错误不再伪装成功**：页面异常/返回 `null` 时不再整包回退（原先 `edge_dom_read` 用错 urlContains 会输出"标题：undefined"）；桥接的业务错误（如 `NO_TAB_FOR`）原样上抛。
6. **`edge_dom_batch`**：`healthCheck` / `appIdle` 补进参数表（之前文档说能传、实际传不进去）；click 步缺 text/selector、fill 步缺 selector 直接报错（原先会点中页面最后一个元素）；步骤超时后强制停批（避免失败步骤仍在写、下一步并发）；`autoRecover` 只重跑失败步及后续。
7. **抓包**：XHR 分支补 2MB / 非文本保护与 `…[已截断]` 标记（原先只有 fetch 流式分支有）；FormData/Blob 等不可重放 body 标记出来，`replay` 直接拒绝而不是拼成 `[object FormData]` 发出去；重放加 `cache:"no-store"` 并丢弃 `if-none-match`/`if-modified-since`/`range`；`WRITE_BLOCKED`、`BODY_NOT_REPLAYABLE` 错误码写进返回文案。
8. **截图**：`format` 严格校验（`gif` 不再静默存 PNG，`jpg` 等同 jpeg）；`selector`/`crop`/`fullPage` 互斥报错；`crop` 起点为负、终点越界都报错；`maxWidth/maxHeight` 加上界（4000/8000）并在截前预估像素数；只要 capture 可能改过视口（fullPage / 区域大于视口 / 有缩放）都会复原视口。
9. **`edge_dom_eval_file`**：先 `stat` 再读，1.5GB 附件不会再被读进内存才报"过大"；脚本上限按字节判定。
10. **桥接**：请求体上限 1MB；`/next` 响应端断开时命令放回队列（不再静默丢）；`EADDRINUSE` 明确报错（原先"假复用"后所有命令必然超时）；`fileChooserOpened` 事件按 `tabId` 过滤并只接受本次触发之后的事件（修掉跨标签拿错 backendNodeId）。
11. **`edge_dom_ping`** 超时改 3 秒（与文档一致）；技能文件读取失败不再连带 DOM 工具全部注册失败。
12. **扩展 0.7.5**：attach 先查 `chrome.debugger.getTargets()` 真实状态；`onDetach`/标签关闭清状态（用户开 DevTools 后能自动恢复）；扩展侧超时预算改为早于宿主超时先失败；移除未使用的 `scripting`/`storage` 权限。
13. **导航真的会跳了（复测发现的回归）**：`tabId` 定位内部用 `#tab:<id>` 串，但 `Page.navigate` / 悬停的鼠标事件直接把该串当 `urlContains` 交给扩展，扩展按 URL 片段匹配不到标签 → 指令被静默丢弃，工具却回"已跳转/已悬停"（实测标签页地址纹丝不动）。现在定位串在调用入口统一翻译成 `tabId`，并且导航加三层校验：桥接 `ok:false` 上抛、`Page.navigate.errorText`（如 `net::ERR_NAME_NOT_RESOLVED`）上抛、跳转后校验落点（跨域视为失败；同路径但页面没变化也视为失败，真跳转才报成功）。只改 hash 的同文档跳转不受影响。
14. **`edge_dom_open` 的 `token` 不再叠成 `?dsh=a&dsh=b`**：URL 里已有 `dsh=` 时先删旧值再拼，hash 保持在末尾。
15. **`edge_dom_ping` 直接报扩展版本**：结果末尾多一行「扩展版本：0.7.5（DSH Edge Bridge）」，不用再去 `edge://extensions` 看卡片——重载没生效会立刻暴露（旧扩展不返回该字段，仍能正常列出标签页）。

## 0. 3.6.7 修了什么（3.6.5 / 3.6.6 的缺陷）

1. **缩放截图会压坏页面（重要，已修）**：`edge_dom_shot` 需要缩小时（图片超过 maxWidth / maxHeight，默认 1400x2000）走 CDP `clip.scale`，Chrome 会把该标签页留在「缩放模拟视口」状态——页面被压成小尺寸、排版错乱，后续点击 / 读数全部错位，只有刷新才能恢复。3.6.7 在每次缩放截图后主动清掉该模拟设置；万一没复原，结果里会明确写出「该页视口未复原（A → B），刷新一次即可恢复」。
2. **重放失败不再输出假成功（已修）**：重放一条当初就失败的请求（网关拦截 / 地址不可达）时，`edge_dom_replay` 以前会打印 `undefined → undefined（undefinedms，undefined 字符）`；现在报 `重放 GET <url> 失败：Failed to fetch（…）` 并给出建议。
3. **截图报错更准确（已修）**：`tabId` 写错、`urlContains` 匹配不到标签页时，以前报「无法确定截图范围」，现在报「找不到标签页或页面无法测量」。
4. **crop 越界给出明确报错（已修）**：crop 起点超出页面范围时，以前静默返回一张全白图，现在直接报出页面尺寸。
5. `edge_dom_requests` 新增 `url` 参数别名（与 `edge_dom_request_detail` / `edge_dom_replay` 的 `url` 一致；原来只有 `filter`）。
6. 白名单报错文案改为「确需访问白名单外位置…」（原文案说「读取」，对写入类工具不准确）。
7. 文档措辞更正：抓包响应体上限 6000 字符，实际落库的是 6000 字符 + 尾部 `…[已截断]` 标记（共 6006）。

## 1. 新增能力（3.1.6 没有的）

| 工具 | 用途 |
|---|---|
| `edge_dom_eval_file` | 跑本地 JS 脚本文件（可传参、可带附件），长脚本首选，避免超长表达式 |
| `edge_dom_fetch` | 同源带 cookie 直接调接口（默认只允许 GET/HEAD） |
| `edge_dom_open` | 后台开标签页（零焦点，约 0.1s），返回 tabId |
| `edge_dom_requests` | 读页面已发出的 fetch/XHR（自动注入跟踪器；3.6.6 起 `detail:"true"` 可看请求头/响应头/响应体） |
| `edge_dom_shot`（3.6.5） | 页面截图：可视区 / 元素 / 区域 / 整页，走 CDP、零焦点，落盘后用 `read_image` 查看 |
| `edge_dom_request_detail`（3.6.6） | 取单条请求的完整细节（请求头、请求体、响应头、响应体、耗时、响应类型），响应体可存成文件 |
| `edge_dom_replay`（3.6.6） | 把已记录请求原样重发（复用 method / 请求头 / 请求体，cookie 由页面自动带），非 GET/HEAD 需 `allowWrite:"true"` |

原有 32 个工具全部保留，**没有任何工具被删除**（截至 3.6.9；3.7.0 起另见 `CHANGELOG.md`，两个内网专用工具已拆到独立内网包）。

## 2. 行为变更（升级后要注意）

1. **`edge_dom_batch` 的 `healthCheck` / `autoRecover` 默认关闭**（3.6.0 起）。
   - 以前默认"页面不健康就 reload"+"失败后换新页从头重跑"，对写操作有重复提交风险。
   - 需要旧行为请显式传 `"healthCheck":"true"` / `"autoRecover":"true"`。
2. **`edge_dom_fetch` 默认只允许 GET/HEAD**（3.6.3 起），POST/PUT/DELETE 必须显式传 `allowWrite:"true"`。
3. **`edge_dom_eval_file` 的脚本/附件路径有白名单**（3.6.3 起）：cwd、`D:\agentWork`、`D:\code`、`D:\repo`、`~/.dsh`、`~/Documents`、TEMP；
   其它位置会报错，确需读取传 `allowOutsideRoots:"true"`。脚本上限 2MB，附件上限 12MB。
4. **桥接 127.0.0.1:48231 校验 Host / Origin**（3.6.3 起）：网页发起的请求一律 403，本机脚本与扩展不受影响。
5. **`batch` 的 `eval` 步超过 4000 字符会报错**（以前静默截断，导致难查的语法错误），请改用 `edge_dom_eval_file`。

## 3. 稳定性修复（重点）

- **后台标签冻结导致的"假超时"**：Chrome 会冻结长时间隐藏的标签，此时任何 `await setTimeout/fetch` 都不会返回，
  表现为 `BRIDGE_TIMEOUT` / `CDP_TIMEOUT`。3.6.2 起在 evaluate 超时后自动 `Page.setWebLifecycleState('active')` 解冻重试，
  `eval_file` / `batch` 进入前也会先解冻（60 秒内幂等，不激活窗口）。
- **命令超时改由调用方决定**：扩展 0.7.4 起 `budget = min(调用方 timeoutMs + 2s, evaluate 240s / 其它 120s)`，
  修掉 0.7.3 对非 evaluate 命令一律 8 秒硬超时（`Page.navigate`、`DOM.getDocument`、`Input.*` 会被误杀）。
- 桥接：并发 poll 不再覆盖长轮询、`/call` 支持 `tabId`、结果集不再常驻内存、关闭时清理挂起请求。
- `edge_dom_navigate` 跳转后自动注入请求跟踪器；`edge_dom_requests` 未注入时会自动补注入。
- 删除未生效的 CDP Network 事件转发死代码（`edge_dom_requests` 用的是页面内 tracker，不依赖它）。

## 4. 性能基线（2026-12 实测）

| 场景 | 耗时 |
|---|---|
| 单步 DOM 操作（点击/填值） | 3~7 ms |
| `edge_dom_batch` 3~5 步 | 11~30 ms |
| 单个后台列表页批量查询（一次 batch，含翻页查找） | ~1.0~1.6 s |
| 页面内 fetch 调业务接口建单 | ~240 ms/次 |
| UI 兜底路径完整建单（单条） | 稳态 ~4.7 s（连续 10 条 114.6 s） |

## 5. 安全说明（部署前须知）

- 插件会执行 PowerShell、并需要会话处于"完全权限"，这是设计如此，无降级方案。
- 桥接只监听 `127.0.0.1`，且现在校验 Host/Origin；本机任意进程仍可驱动浏览器（本地可信环境假设）。
- `edge_dom_eval_file` 读文件、`edge_dom_fetch` 写请求都有显式开关，避免被页面内容诱导。

## 6. 抓包（3.6.6）

跟踪器升级到 v2（`window.__dshTracker.v === 2`），页面里的 fetch 与 XHR 现在同时记录：

- **请求侧**：method、url、请求体、请求头（fetch 的 `init.headers` / XHR 的 `setRequestHeader`）；
- **响应侧**：status、耗时、`resUrl`（重定向后最终地址）、响应类型、响应头、响应体文本。

读取与复现三条路：

1. `edge_dom_requests`（看列表；`detail:"true"` 带响应头/响应体，`bodyMax` 控制长度）
2. `edge_dom_request_detail`（看单条完整细节；`index` 倒数第几条，1 = 最新；`saveTo` 把响应体写文件）
3. `edge_dom_replay`（原样重发；`body` 可覆盖请求体、`headers` 可加请求头，非 GET/HEAD 必须 `allowWrite:"true"`）

边界与保护：

- 响应体只抓**文本类**（json/text/xml/js/form），最多 6000 字符；二进制（图片、proto）只留响应头并标注「未捕获」；
  超过 2MB 的响应直接跳过。这样 120 条记录的常驻内存上限约 700KB。
- 流式响应（SSE / 长轮询）用「读满上限就 cancel」的方式截断，**不会挂住页面**，也不会无限涨内存。
- 旧页面里已注入的 v1 跟踪器无法原地升级（fetch 已被包一层，重包会双计数）；**刷新或重新导航一次**即变 v2，
  工具输出里会明确提示「本页跟踪器为旧版」。
- 抓包只发生在这个页面自己的请求上，不抓其它标签页、不读浏览器缓存、不接管 Network 域。
- `edge_dom_replay` 默认拒绝写方法，防止被页面内容诱导改后端数据；和 `edge_dom_fetch` 是同一套开关。