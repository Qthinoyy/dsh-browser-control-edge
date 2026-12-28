
> **分发渠道**：可直接从 DSH 插件市场安装，也可用 `.tgz`（`plugin_manager` → `install_bundle`）/ 私有 registry / 内网分发。无论哪种渠道，**Edge 扩展都要按 [INSTALL.md](./INSTALL.md) 第二节手动加载一次**（浏览器扩展商店没有这个包）。许可：MIT。


> **不提供降级方案**：本插件的基线是「UIA 工具 + Edge 扩展（chrome.debugger）」整体交付。若终端策略禁止开发者模式扩展、禁止 `debugger` 权限或禁止访问 `127.0.0.1`，属于不支持的环境——不提供「只装插件不装扩展」「用真实鼠标换能力」等降级路径。详见 `INSTALL.md` 第五节。

# Edge 浏览器控制（日常 Edge，低焦点占用）

在**用户已登录的日常 Edge** 上操作真实网页的 DSH 插件。安装后提供 18 个 UIA `edge_*` 工具 + 19 个 DOM `edge_dom_*` 工具，并自带一个 `edge-browser-ops` 技能（说明用法与坑位）。

## 能力

| 工具 | 用途 |
|---|---|
| `edge_open_site` | 新开 Edge 窗口打开 HTTPS 地址（沿用已有登录态） |
| `edge_read_page` | 读可见文字、可点击控件、已填字段值 |
| `edge_click` / `edge_fill` | 按名称点击控件 / 按标签写**单行**文本并回读校验 |
| `edge_scroll` / `edge_window` | 滚动页面 / 最大化、还原、指定宽高（不激活窗口） |
| `edge_tabs` / `edge_select_tab` / `edge_back` / `edge_forward` | 标签页列举与切换、浏览器前进后退 |
| `edge_read_table` / `edge_find_table_row` | 按行读取当前页表格 / 当前页按文本找行 |
| `edge_find_row_across_pages` | 当前页没有就自动翻页继续找（整轮只激活一次） |
| `edge_click_row_button` | 按行内文本定位行，再点该行按钮（编辑/查看/删除…） |
| `edge_row_url` | 读表格第 N 行记录 ID 与 URL（含 `/row/<id>` 这类行详情深链） |
| `edge_select_option` | 原生 select / ARIA 列表框选择 |

![Edge 浏览器控制](assets/screenshot-1.png)

## 安装

三个渠道，任选其一：

| 渠道 | 做法 |
|---|---|
| DSH 插件市场 | 搜 `Edge 浏览器控制` / `dsh-browser-control-edge`，一键安装（走 npm） |
| npm | `plugin_manager` → `install_bundle`，`target` 填包名 `@ouyangqiusheng/dsh-browser-control-edge` |
| 本地 `.tgz` | `install_bundle`，`target` 指向 `.tgz` 绝对路径（也支持解压后的目录） |

- 安装后重启 DSH 或等 HMR；替换已安装的旧版本需要重启才能加载新的 JavaScript 模块代次。
- **无论哪个渠道，随包的 Edge 扩展都要手动加载一次**（见 `INSTALL.md` 第二节）；浏览器扩展商店没有这个包。

许可：MIT。变更记录见 `CHANGELOG.md`，设计与实现细节见 `docs/DETAIL.md`，发布流程见 `PUBLISH.md`。

## 先决条件

1. Windows 10/11 桌面，已安装 Microsoft Edge（`C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`）。
2. DSH 版本 `0.2.2-rc.5` – `0.4.x`（`engines.dsh: ">=0.2.2-rc.5 <5.0.0-0"`；3.7.6 已在 `0.4.0-rc.1` 实测加载与工具注册）。
3. 调用工具的会话必须处于 **完全权限（danger-full-access）**；插件会校验，否则直接报错。

## 兼容性（3.7.6）

- **版本区间连续**：`engines.dsh: ">=0.2.2-rc.5 <5.0.0-0"` 覆盖 0.2.2-rc.5、0.3.x 与 0.4.x（含 `0.4.0-rc.1` 等预发布版），拒绝 `5.0.0-0` 及以上；旧版本用户无需降级。
- **只依赖稳定宿主接口**：`ctx.tools.register`、`ctx.skills.register`、`sandboxPolicy.resolve`、`ctx.effect`、工具 `exec.agent?.session` / `exec.signal`；在 DSH 0.4.0-rc.1 中均保留，未使用 `agentLoop.create`、`tools.definitions`、`ctx.timer`、监听器布尔 `prepend` 等已变更接口。
- **执行主机路由**：18 个 UIA + 19 个 DOM 工具都声明 `host: "independent"`——Edge 固定在本机，DSH 0.4 起会话选中远端执行主机时仍调用本机 Edge，不会得到 `HOST_UNSUPPORTED`；0.3.x 已支持同一取值，0.2.2 宿主忽略该字段。

## 焦点策略

插件刻意把注意力放在"不打扰用户"上：

- **读取类操作零焦点占用**；
- 点击/填写/滚动/改窗口/切标签全部走 UI Automation 模式，不激活窗口、不移动鼠标；
- 只有控件没有可用 UIA 模式（例如 jQuery 按钮）时，才升级为**一次真实点击**：先激活窗口 → 点击 → 把前台还原给用户原来的窗口，并把指针放回原位；
- 翻页查找整轮只激活一次，不逐页闪前台；
- 不发键盘输入。需要真实键盘才生效的控件（自绘下拉）直接返回失败，交给人工；
- 详细分级、验收标准和回归清单见 `docs/PRD-focus.md`。

## 已知限制

- 只支持 HTTPS；URL 里禁止账号、令牌等凭据。
- 不回显密码框内容；`edge_fill` 拒绝含换行的多行文本（多行请用 UIA `ValuePattern` 脚本一次写入并逐项回读）。
- 自绘下拉（如 jQuery `multiple-select`）无法自动选中：选项没有选择语义、面板不暴露 `ScrollPattern`、内嵌搜索只认真实键盘。
- 页面内滚动容器没有 `ScrollPattern` 时，`edge_scroll` 返回 `SCROLL_UNSUPPORTED`，不做滚轮兜底。
- 不操作已打开的旧窗口；每次 `edge_open_site` 新建窗口并按会话绑定。

## 自带技能

`skills/edge-browser-ops/SKILL.md` 随包分发并在插件 `apply` 时通过 `ctx.skills.register` 注册为 **bundled** 源技能，因此安装后所有会话都能看到它，包含操作流程、行内按钮定位、弹层子文档读取、坑位与安全约束。

## DOM 接管工具（edge_dom_*）

除 UIA 系列外，插件还提供基于扩展 + `chrome.debugger` 的 DOM 工具（`edge_dom_ping/read/click/hover/fill/select/upload/wait/navigate/batch/requests/shot/replay/eval_file/fetch/…`，共 19 个，含 `edge_dom_wake`）。它们作用在**用户真实 Edge 的标签页**上：默认不激活窗口、不移动真实鼠标（自绘下拉展开与文件上传两处会短暂切前台标签，代码里标注为 `ZERO-FOCUS-EXCEPTION`），可操作自绘组件、可直接注入上传文件。

前置条件：在 Edge 中加载随包的 `edge-ext`（开发者模式 → 加载已解压的扩展程序）；插件内置本地桥接 `127.0.0.1:48231`，扩展会主动轮询。点击使用 CDP 受信任输入事件，因此不激活窗口、不移动真实鼠标。

### 版本要点（2.4.x）

- **2.4.6** 点击/悬停/上传的文本匹配只接受可操作元素（`a/button/[role=button]/[onclick]/[tabindex]/cursor:pointer`），不再退化为点击包裹文本的 `div`；命不中会报错并列出候选。
- **2.4.5** `edge_dom_upload` 内建兜底：拦截文件选择器失败时自动改为直接注入 + 补发 `input`/`change`，并回读 `files` 与图片元素数量作为证据。
- **2.4.4** 桥接缓存最近 10 秒 CDP 事件，修复 `Page.fileChooserOpened` 竞态导致的偶发 `EVENT_TIMEOUT`。
- **2.4.3** `edge_dom_select` 支持 `label`，且只在 `.base-form-drawer` 内查找，避免命中页面同名筛选项。

### 速度与用法（3.0.0）

- **推荐用法：`edge_dom_batch` 一次跑完整个流程**。实测 6 步 ≈ 0.5s、9 步（含上传）≈ 1s；单步稳态往返 5~7ms。
- 下拉/上传加 `fast: "true"` 跳过回读，可再省 0.2~1s。
- **`edge_dom_parallel` 为实验性，不用于生产**：并发 `chrome.debugger` + 重型 SPA 水合会互相拖慢，实测并发 2/5 均不稳定。

### 抓包（3.6.6）

- 页面内 fetch/XHR 的请求头、响应头、响应体都会被跟踪器记录（文本类 ≤6000 字符，超长时尾部带 `…[已截断]`；二进制/超 2MB 只留响应头）。
- 读：`edge_dom_requests`（列表，`detail:"true"` 带响应头/体）→ `edge_dom_request_detail`（单条完整细节，`saveTo` 存响应体）。
- 复现：`edge_dom_replay` 原样重发（复用 method/请求头/请求体，cookie 自动带）；非 GET/HEAD 必须 `allowWrite:"true"`。
- 旧页面里的 v1 跟踪器不能原地升级，刷新/重新导航一次即可；输出会提示。

### 截图（3.6.5）

- `edge_dom_shot` 用 CDP `Page.captureScreenshot` 截图，**零焦点**；四种范围：`selector`（单元素）→ `crop:"x,y,w,h"` → 可视区（默认）→ `fullPage:"true"`。
- 默认上限 `maxWidth=1400` / `maxHeight=2000`，超出等比缩小；返回的尺寸即文件实际像素，落盘路径可直接交给 `read_image` 看图。
- 不传 `path` 写到 `%TEMP%\dsh-shots\`；自定义 `path` 需在白名单目录内（或传 `allowOutsideRoots:"true"`）。编码后 >12MB 直接报错，请改用 `selector`/`crop`。

### 可靠性（3.1.x）

- 扩展 0.7.0 用 `chrome.offscreen` 常驻文档每 20 秒唤醒 service worker，解决长时间空闲后轮询冻结。
- 插件 3.1.0 起带看门狗：30 秒探活，连续 3 次失败且**无 Edge 进程**时才拉起一次 Edge（5 分钟冷却）。
- `edge_dom_ping` 超时 3 秒快速失败；新增 `edge_dom_wake` 用于诊断/唤醒。
