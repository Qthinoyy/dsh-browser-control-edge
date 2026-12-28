# 安装与分发说明

> **分发渠道**：DSH 插件市场安装，或 `.tgz` / 私有 registry / 内网分发任选；插件已按上架标准整理（MIT 许可、`docs/DETAIL.md`、`docs/preview.svg`、变更记录、冒烟测试）。**共同前置：按第二节手动加载随包 Edge 扩展一次。** 详见文末「六、分发渠道与上架状态」。

本包含两部分能力：

- **UIA 工具（18 个，`edge_*`）**：装完即可用，只依赖 Windows + Edge。
- **DOM 工具（19 个，`edge_dom_*`）**：必须额外加载随包的 Edge 扩展 `edge-ext`，可在用户真实 Edge 上低焦点操作自绘控件、上传文件、截图、抓包（默认不激活窗口；下拉展开与文件上传会短暂切前台标签）。

## 一、安装插件

在 DSH 中用 `plugin_manager`：

- `action: install_bundle`
- `target`: 本 `.tgz` 的绝对路径

要求：

| 条件 | 说明 |
|---|---|
| DSH `0.2.2-rc.5` – `0.4.x` | 包用 `engines.dsh: ">=0.2.2-rc.5 <5.0.0-0"` 限定；`0.4.0-rc.1` 已实测加载 |
| Windows 10/11 + Microsoft Edge | 路径为 `Program Files (x86)\Microsoft\Edge\Application\msedge.exe` |
| 会话「完全权限」 | 所有 `edge_*` 工具都会检查 |
| 端口 48231 空闲 | 插件内置桥接监听 `127.0.0.1:48231`，同机只能跑一个 DSH |

## 二、安装 Edge 扩展（一次性）

插件升级会覆盖 `node_modules`，所以**先把扩展复制到稳定路径**：

```powershell
$src = "$env:USERPROFILE\.dsh\profiles\<profile>\node_modules\@ouyangqiusheng\dsh-browser-control-edge\edge-ext"
$dst = "$env:LOCALAPPDATA\dsh-edge-ext"
New-Item -ItemType Directory -Force -Path $dst | Out-Null
Copy-Item "$src\*" $dst -Recurse -Force
```

然后在 Edge 中：

1. 地址栏打开 `edge://extensions`
2. 打开右上角「开发者模式」
3. 点「加载已解压的扩展程序」→ 选 `%LOCALAPPDATA%\dsh-edge-ext`
4. 确认列表中出现 **DSH Edge Bridge**（版本 **0.7.7**；从 0.7.4 升级需在此页点一次「重新加载」）
   - 点「重新加载」后版本仍是 0.7.4，说明 Edge 加载的是**另一个目录的旧副本**：在该扩展的「详情」里看路径，
     把 0.7.7 的 `edge-ext` 四个文件覆盖到那个目录，再点一次「重新加载」。
   - 不确定加载的是哪个目录时，用 `edge_dom_ping`：3.6.8 起结果末尾会打印「扩展版本：x.y.z」，
     没有这一行 = 仍在跑旧扩展（该字段自 **0.7.5** 起提供，更低版本不返回）。

之后扩展**随 Edge 启动自动加载**，无需再操作。注意：

- 扩展按文件夹加载，**该文件夹不能删除或移动**；
- 顶部会出现黄色提示「此浏览器正由自动化测试软件控制」，是 `chrome.debugger` 的正常标识，不抢焦点；
- 不要用注册表策略强制安装：非托管设备上 Edge 会把自定义更新源判为 `[BLOCKED]`，此路不通。

## 三、验证

1. `edge_dom_ping` → 应列出当前所有标签页（标题 + 地址），末尾还会打印「扩展版本：0.7.7」；
   版本号缺失或不是 0.7.7，就回到 `edge://extensions` 确认加载目录并重新加载。
2. `edge_dom_read`（`urlContains` 传任意标签页地址片段）→ 应返回页面文本。
3. 两者都通过即安装完成。

失败对照：

| 现象 | 原因 | 处理 |
|---|---|---|
| `BRIDGE_TIMEOUT` | 扩展未加载 / DSH 未运行 / 48231 被占用 | 检查扩展是否启用、重启 DSH、释放端口 |
| `EVENT_TIMEOUT Page.fileChooserOpened` | 扩展未加载/未重载，或扩展侧没有转发该事件（插件侧只认最近 10 秒事件） | 在 edge://extensions 重新加载扩展；仍失败则刷新该页再试 |
| 工具报 `cannot get required service "sandboxPolicy" in inactive context`，或 `edge_dom_batch` / `edge_dom_shot` 一直 `BRIDGE_TIMEOUT`（其它工具正常） | 该会话在创建时就绑定了当时的插件模块；重装/升级插件后旧会话仍可能持有旧模块 | **新开一个会话**（或重启 DSH）再调用；DSH 不会自动给旧会话换绑插件实现 |
| `NEEDS_REAL_CLICK` | `strict` 焦点模式拒绝了需要真实点击的步骤 | 临时切 `balanced` 或人工完成 |
| `没有找到可点击元素` | 文本命中的不是可操作元素 | 改用 `selector`，或点击真正按钮/链接 |
| 工具名不存在 | 插件未激活或会话未刷新 | 重启 DSH，新开会话 |

## 四、焦点说明

- 读取、UIA 点击/填写/滚动/改窗口/切标签：**零焦点占用**。
- `edge_dom_*`：走 CDP，不调用 `SetForegroundWindow`、不移动真实鼠标；读取/点击/填写/截图/抓包均**不激活窗口**。
  已知例外只有两处：自绘下拉展开（Element Plus 等）与原生文件选择器上传需短暂切前台标签，代码里标注为 `ZERO-FOCUS-EXCEPTION`。
- `edge_find_row_across_pages` / `edge_click_row_button` 在需要真实鼠标点击时，每次调用最多激活窗口 1 次并还原前台；`edge_set_focus_mode("strict")` 可完全禁止，此时这类步骤返回 `NEEDS_REAL_CLICK`。

## 五、不支持的环境（本插件不提供降级方案）

本插件的能力基线是「UIA 工具 + Edge 扩展（chrome.debugger）」，两者是**一个整体交付**，不接受拆分使用。

如果目标机器存在以下情况，即属于**不支持的环境**，本插件不予适配、也不提供任何降级路径：

- 终端管控/组策略**禁止开发者模式**，或禁止「加载已解压的扩展程序」；
- 禁止扩展申请 `debugger` 权限，或禁止扩展访问本机回环地址 `127.0.0.1`；
- 限制浏览器远程调试 / 附加调试器（`chrome.debugger`）；
- 无法运行 DSH 所需版本、或会话无法获得「完全权限」。

明确拒绝的降级做法：

| 降级请求 | 拒绝理由 |
|---|---|
| 只装插件、不装扩展，用 UIA 代替 DOM | 自绘控件（Element Plus 等）与文件上传在 UIA 下不可完成，且真实点击需要抢焦点，违背本插件的零焦点目标 |
| 用真实鼠标 + 前台激活换取能力 | 直接抢占用户焦点，属于本插件明确禁止的行为 |
| 复制 Cookie / 克隆 profile 复用登录 | Edge ABE（应用绑定加密）会拒绝，且不可分发 |
| 关闭扩展校验、改策略绕过管控 | 不支持以破坏终端安全策略的方式部署 |

出现上述情况时，正确做法是**不部署本插件**，或先由终端管理方放开扩展加载与 `debugger` 权限，再安装。

## 六、分发渠道与上架状态

插件本身已满足插件市场的上架要求（MIT 许可、`package.json` 的 `license`/`files`/`os`/`engines`、`CHANGELOG.md`、`docs/DETAIL.md`、
640×300 `docs/preview.svg`、`locale/zh.json` + `locale/en.json`（市场标题/描述/详情页指向）、`docs/PRD-focus.md`、`test/` 冒烟用例），可以直接上架；同时保留内网分发能力：

| 渠道 | 做法 | 适用 |
|---|---|---|
| DSH 插件市场 | 按市场流程发布本包 | 公开分发 |
| `.tgz` 直接安装 | `plugin_manager` → `install_bundle` | 单机、同事试用 |
| 私有 registry / 内网文件 | 推私有源或共享目录 | 团队内批量部署 |

**上架不等于零前置**：能力依赖本机 Edge 扩展，扩展只能手动加载（浏览器扩展商店无此包）：

1. 插件只需安装一次；扩展需在目标机器的 `edge://extensions` 打开开发者模式并加载随包 `edge-ext` 目录一次，
   加载后随 Edge 启动自动生效，用 `edge_dom_ping` 末尾的「扩展版本：0.7.7」可确认是否已生效。
2. 能力边界是“驱动用户已登录的浏览器”，并要求调用会话处于完全权限（UIA 路径会执行本机 PowerShell）——
   这两点在市场详情页与 `docs/DETAIL.md` 里都写明了，请在部署前评估终端策略是否允许开发者模式扩展与 `debugger` 权限。
3. 终端策略禁止上述能力时**不要部署**（见第五节：本插件不提供降级方案）。

## 七、速度建议

- 用 `edge_dom_batch` 把整个流程一次跑完（6 步 ≈0.5s，9 步含上传 ≈1s）；不要一步步调工具。
- `edge_dom_select` / `edge_dom_upload` 加 `fast` 可跳过回读，进一步提速。
- `edge_dom_parallel` 为**实验性**功能，并发不稳定，不建议用于生产；需要批量请用「批量串行」。

## 八、运维：扩展保活与看门狗

扩展的 service worker 会被 Edge 休眠，导致自动化"静默失效"。本包用三层机制兜底：

1. **扩展保活**：0.7.0 起用 `chrome.offscreen` 常驻文档每 20 秒唤醒 SW；只要 Edge 在运行，轮询就不会停。
2. **插件看门狗**：每 30 秒探活；连续 3 次失败**且**没有 Edge 进程时才拉起一次 Edge 窗口（5 分钟冷却）。
3. **快速失败**：`edge_dom_ping` 3 秒超时并给出原因与修复指引。

排障顺序：`edge_dom_ping` → `edge_dom_wake` → `edge://extensions` 重新加载扩展 → 再 ping。
注意：升级/回滚插件不需要重载扩展；**升级扩展必须重载**。
