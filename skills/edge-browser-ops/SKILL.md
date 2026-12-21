---
name: edge-browser-ops
description: 用 @ouyangqiusheng/dsh-browser-control-edge 的 edge_* / edge_dom_* 工具在日常 Edge 上操作任意网页：打开、读取、点击、填写、滚动、改窗口、切标签、表格定位、DOM 级操作与文件上传；含焦点策略与通用坑位。
---

# Edge 浏览器操作（通用，零/低焦点占用）

用于「在用户已登录的日常 Edge 上操作真实网页」的通用任务。工具由插件 `@ouyangqiusheng/dsh-browser-control-edge` 提供（profile 级安装）。

> 具体业务系统的选择器与流程属于个人知识，不在本文件内；请见对应的个人/内部技能。

## 先决条件

1. 会话权限必须是 `danger-full-access`（工具内部校验）。
2. Windows 桌面 + 已安装 Edge。
3. `edge_dom_*` 需要 Edge 里已加载 `edge-ext` 扩展（一次性），且 DSH 在运行、`127.0.0.1:48231` 空闲。

## 两套引擎

| 引擎 | 工具 | 特点 |
|---|---|---|
| UIA | `edge_open_site/read_page/click/fill/scroll/window/tabs/select_tab/back/forward/read_table/find_table_row/find_row_across_pages/click_row_button/click_row/row_url/select_option/set_focus_mode` | 不需要扩展；`strict` 模式完全零抢占；自绘控件与文件上传受限 |
| DOM | `edge_dom_ping/read/click/hover/fill/select/upload/wait/navigate/batch/open/shot/requests/replay/eval_file/fetch/wake/parallel`（共 19 个） | 需要扩展；CDP 受信任输入；可操作自绘组件、可注入上传文件；默认零焦点 |

## 焦点策略（硬约束）

- 读取类一律零占用；UIA 写类每次调用最多激活窗口 1 次并还原；`edge_set_focus_mode("strict")` 可完全禁止（需真实点击的步骤返回 `NEEDS_REAL_CLICK`）。
- `edge_dom_*` 不调用 `SetForegroundWindow`、不移动真实鼠标。
- 不发键盘输入；需要真实键盘才生效的控件直接报错，不硬闯。

## 通用流程

1. **定位**：`edge_dom_ping` 列标签页 → 用 `urlContains`（地址片段）选定目标；UIA 侧用 `edge_open_site` 新开窗口。
2. **读取**：`edge_dom_read`（DOM 文本）或 `edge_read_page`（UIA 可点击控件 + 字段值）。
3. **操作**：先用 `edge_dom_click/fill/select`（能力更强、零焦点）；失败再退回 UIA 工具。
4. **表格**：`edge_read_table` 读当前页 → `edge_find_table_row` 当前页找行 → `edge_find_row_across_pages` 跨页找 → `edge_click_row` 按行号/行内文本打开该行 → `edge_click_row_button` 点该行按钮。

## DOM 工具要点

- **合成事件不可信**：`dispatchEvent(new MouseEvent(...))` 会被 Element Plus 等组件忽略，必须用工具内部的 `Input.dispatchMouseEvent`（受信任）。
- **可点击约束**：`edge_dom_click` 的文本匹配只接受 `a/button/input/label/li/[role=button]/[onclick]/[tabindex]/cursor:pointer`；命不中会报错并列出候选，不会点包裹文本的 `div`；必要时传 `selector`。
- **下拉**：`edge_dom_select(label=字段名, option=选项文本)`；查找限定在抽屉/表单容器内，避免命中页面同名筛选项；多选弹层点一项即加入。
- **上传**：`edge_dom_upload(triggerText=按钮文本, path=本地文件)`；主路径拦截文件选择器，失败自动注入 + 补发 `input/change`，并回读 `files`/图片数量作为证据；不弹 Windows 文件框。
- **事件**：桥接缓存最近 10 秒 CDP 事件，`EVENT_TIMEOUT` 通常是扩展未加载/未重载，而非事件没发。

## 通用坑位

1. 同名控件（每行都有的「编辑/删除」）必然不唯一：UIA 报 `CONTROL_NOT_UNIQUE`，DOM 侧取文本最短的可点击元素或改用 `selector`。
2. 无名称控件以 `未命名按钮 #N` / `未命名复选框 #N` 出现，可直接当名称用。
3. 弹层内容读不到 ≠ 没打开：先确认弹层是否存在、字段在哪个文档/iframe。
4. 收集/收起弹窗用「关闭/×」，不要点「取消/确定」，避免把"未修改"变成"放弃修改"。
5. 插件升级/重装会失效窗口绑定：报「请先使用 edge_open_site」时重新打开即可。
6. 操作结束如实交接：停在哪一页、筛选条件、弹窗是否还开着、有没有改过值。

## 不提供降级

若终端策略禁止开发者模式扩展、禁止 `debugger` 权限或禁止访问 `127.0.0.1`，属于不支持环境：不做「只装插件不装扩展」「用真实鼠标换能力」等降级。详见 `INSTALL.md` 第五节。

## 安全

- 只点用户明确要求的控件；保存/确定/提交/删除类按钮未经确认不得点击。
- URL 不放账号/令牌；不回显密码框内容。

## 速度实践（重要）

**优先用批量，不要一步步调工具。** 每次单独工具调用都包含一个模型回合，是最主要的延迟来源。

- 单标签多步：用 `edge_dom_batch`（click/fill/select/upload/waitFor/navigate/eval 一次跑完）。
  实测 6 步 ≈ 0.5s，9 步（含上传）≈ 1s。
- 等待类步骤用 `waitForSelector/waitForText` 内联进 `click`，或用 `waitFor` 步，不要自己循环调工具。
- 下拉用 `edge_dom_select(label=..., option=..., fast="true")`：`fast` 跳过回读，单次约 90~180ms。
- 上传用 `edge_dom_upload(triggerText=..., path=..., fast="true")`，不弹 Windows 文件框。
- 细粒度单步工具仅供排障；稳态单步往返约 5~7ms，剩下时间都由页面自身渲染决定。

**`edge_dom_parallel` 目前是实验性功能，不要用于生产**：并发的 `chrome.debugger` 附加与重型 SPA 水合会互相拖住，实测并发 5 与并发 2 都会出现超时/上下文销毁。批量串行（`edge_dom_batch`）稳定可用。

### 多标签并行（3.7.5+）

- 不同标签的命令会**并发执行**（扩展 0.7.7 起每条命令独立跑，长脚本不会堵住别的标签）。
- **后台隐藏标签会被 Chrome 节流**（`setTimeout(100)`≈1s，visible≈107ms）。3.7.5 起插件在首次接触标签时自动发 `Emulation.setFocusEmulationEnabled`（页面内模拟聚焦/可见，**不抢焦点、不切标签**），隐藏标签里的 UI 脚本也按全速跑 —— 不需要手动切前台。3.7.4 及更早在后台标签跑 UI 脚本会慢约 9 倍，多标签并行必超时。
- `edge_dom_eval_file` 的 `timeoutMs` 最大 **240000**（扩展侧上限；宿主工具层预算 300000ms）。超过会被拒；更长的任务请拆多次，或改成不依赖 UI 的接口脚本（页面内 `fetch`）。
- 同一条会话里一次发多个工具调用是**逐个**执行的；要并行请用多个会话/多个标签各发一条。

## 可靠性：扩展保活与看门狗（3.1.0+）

**症状**：`edge_dom_ping` 报 `BRIDGE_TIMEOUT`，桥接 `/stats` 里 `polls` 长时间不增长——Edge 扩展的 service worker 被休眠了（MV3 默认 30 秒空闲即挂起，`chrome.alarms` 的 1 分钟心跳在休眠后并不可靠）。

**现在的三层机制**

1. **扩展侧保活（0.7.0+）**：`chrome.offscreen` 常驻文档每 20 秒发 `dsh-tick` 消息唤醒 SW 的轮询循环；offscreen 文档不受 SW 休眠限制，因此只要 Edge 在运行，轮询就持续。
2. **插件侧看门狗（3.1.0+）**：每 30 秒 `dsh.ping`（2.5 秒超时）探活；**连续 3 次失败**才动作，且**仅在没有 msedge 进程时**拉起一次 Edge 窗口，5 分钟冷却，不反复开窗。
3. **快速失败**：`edge_dom_ping` 超时 3 秒，失败信息直接给出原因与修复指引，不会让调用方白等 15 秒。

**排障顺序（照这个做，别猜）**

1. `edge_dom_ping` —— 秒级，失败即说明扩展不可用
2. `edge_dom_wake` —— 返回诊断结论；若无 Edge 进程会自动拉起
3. 仍失败 → `edge://extensions` 对 **DSH Edge Bridge** 点「重新加载」（确认版本号）
4. 再 `edge_dom_ping` 确认恢复；`/stats` 看 `polls` 是否恢复增长

**注意**：回滚/升级**插件**不影响已加载的**扩展**；扩展升级（如 0.7.0）必须手动重载一次才生效。

## batch / 上传的已知行为（3.5.8+）
- `edge_dom_batch` 的 `steps` 既可以是 JSON 字符串，也可以直接是数组；单步默认超时：click/fill/eval 15s，
  upload/select/navigate 45s；可用 `stepTimeoutMs` 覆盖。
- 自绘下拉用 `select` 步时按 `label`（字段名）定位，不要用索引；选项是异步加载的（依赖上游字段），
  脚本会等 ≤3s。选完会点 body 关闭 popper，避免残留浮层。
- 文件上传优先走 `upload` 步：原生选择框拦截 → DataTransfer → 直接注入兜底；组件只认自己的
  `change` 处理时，DataTransfer 注入也能触发它自己的上传链路。

## 抓包：看接口、存响应、重放（3.6.6+）
- 页面里自己的 fetch/XHR 会被跟踪器记录下来（`batch` / `navigate` 自动注入）。三步走：
  1. `edge_dom_requests` —— 列列表，默认一行一条（method 状态 url BODY）。
  2. `edge_dom_requests(detail:"true", bodyMax:600)` —— 带 `REQ_H`（请求头）、`RES_H`（响应头）、`RES`（响应体）。
  3. `edge_dom_request_detail(url:"/api/xxx", index:1, saveTo:"D:\\agentWork\\resp.json")` —— 单条完整细节；`index=1` 是最新一条，响应体可直接存文件。
- 想验证接口、改参数重试：`edge_dom_replay(url:"/api/xxx", index:1, body:"{\\"page\\":2}", allowWrite:"true")`
  —— 复用原请求的 method / 请求头 / 请求体，cookie 由页面自动带。**非 GET/HEAD 不传 `allowWrite:"true"` 会被拒绝**。
- **抓包不包含**：其它标签页的请求、`<img>`/脚本等资源加载（只包 fetch/XHR）、浏览器缓存的原始字节。
- 响应体只抓文本类且最多 6000 字符（超出会在尾部加 `…[已截断]`，实际 6006）；二进制/超 2MB 只留响应头并标注未捕获。SSE/长轮询读满上限即 cancel，不会挂住页面。
- 旧页面（升级前注入过 v1 跟踪器）响应头/响应体会缺；输出里会提示「本页跟踪器为旧版」，**刷新或重新导航一次**即可。
- 抓到的包里有 token / 个人信息时，不要贴进回答、不要存到共享目录。

## 截图（3.6.5+ `edge_dom_shot`）
- 需要「看一眼页面到底长什么样」时用 `edge_dom_shot`：走 CDP `Page.captureScreenshot`，**零焦点**（不激活窗口、不移动鼠标、不抢前台）。
- **省 token 的优先顺序**：`selector`（只截一个元素）→ `crop:"x,y,w,h"` → 可视区（默认）→ `fullPage:"true"`（尽量少用）。
- 默认上限 `maxWidth=1400` / `maxHeight=2000`，超出自动等比缩小；返回的「尺寸 WxH」是**文件实际像素**，可直接核对。
- 返回本地文件路径，用 `read_image` 打开即可看图（当前模型需支持图片输入）。
- 不传 `path` 时写到 `%TEMP%\dsh-shots\`；自定义 `path` 必须在白名单目录内（cwd、`D:\agentWork`、`D:\code`、`D:\repo`、`~/.dsh`、`~/Documents`、TEMP），
  确需写到别处才传 `allowOutsideRoots:"true"`。
- 编码后超过 12MB 会直接报错（避免巨大 base64 塞进上下文），改用 `selector` / `crop` 缩小范围。
- 3.6.7 起：缩小截图（超过 maxWidth/maxHeight）后插件会主动清掉 Chrome 留下的缩放模拟视口，页面不会被压坏；
  若结果里出现「该页视口未复原（A → B）」，**先刷新该页**再做点击/读数，否则坐标会错。
- `tabId` / `urlContains` 指错时直接报「找不到标签页或页面无法测量」；crop 超出页面范围会报页面尺寸，不再返回全白图。
- 元素截图会先 `scrollIntoView` 再按**页面坐标**裁剪，滚动位置会变；`fullPage` 取 `cssContentSize`，
  若页面是内部滚动容器（`scrollHeight == clientHeight`）则「整页」等于可视区，属正常现象。
- 截图里可能有敏感信息（密码、token、个人信息），不要写到共享目录、不要贴进回答。

## 3.6.0 行为变更（重要）
- `edge_dom_batch` 的 **健康检查与自动恢复改成 opt-in**：`healthCheck`、`autoRecover` 默认关闭。
  需要时显式传 `"healthCheck":"true"` / `"autoRecover":"true"`（3.6.8 起两者都已声明在参数表里，可直接传）。
  `appIdle` 默认开启（约 20 秒内等页面空闲），页面上有长轮询时传 `"appIdle":"false"` 跳过。
  开启 `autoRecover` 后 3.6.8 只重跑失败步及后续，不再整批重放已成功的写操作。原因：原默认会对 JSON/详情页误判不健康并 reload（丢表单），
  且失败后从头重放所有步骤（写操作可能重复提交）。
- `edge_dom_requests` 未注入跟踪器时**自动注入**；`edge_dom_navigate` 跳转后也会注入。
- `edge_dom_fetch` 新增 `timeoutMs`（默认 20s，可到 240s）。
- `batch` 的 `eval` 步表达式超过 4000 字符现在**报错**并提示改用 `edge_dom_eval_file`（原为静默截断）。
- 扩展 0.7.4：命令超时改为**尊重调用方 timeoutMs**（上限 evaluate 240s / 其它 120s），修掉 8s 硬超时误杀
  `Page.navigate`、`DOM.getDocument`、`Input.*` 的问题；删除未生效的 CDP Network 事件转发分支。

## 3.6.3 安全加固（部署前须知）
- **桥接 127.0.0.1:48231 现在校验 Host 与 Origin**：只接受 `Host: 127.0.0.1:48231`，且 `Origin` 为空、`chrome-extension://`、
  或 `http://127.0.0.1/localhost`。**任何网页（含恶意页面）发起的 POST 一律 403**，堵住"网页 CSRF 驱动浏览器"；本机脚本（无 Origin）不受影响。
- **`edge_dom_eval_file` 的 `path`/`attachPath` 走白名单**：cwd、`D:\agentWork`、`D:\code`、`D:\repo`、`~/.dsh`、`~/Documents`、TEMP 之内可直接读；
  其它位置会报错，确需读取请显式传 `allowOutsideRoots:"true"`。脚本上限 2MB，附件上限 12MB。
- **`edge_dom_fetch` 默认只允许 GET/HEAD**：POST/PUT/DELETE 必须显式传 `allowWrite:"true"`（防被页面内容诱导改后端数据）。
- 页面内自己 `fetch`（eval_file 脚本里）不受此限制——批量建包等既有流程无需改动。
