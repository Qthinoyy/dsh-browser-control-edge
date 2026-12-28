# PRD：Edge 浏览器控制插件的焦点占用策略

版本：3.7.6（对应插件 3.7.6 / 扩展 0.7.7）
范围：`@ouyangqiusheng/dsh-browser-control-edge` 全部工具

## 1. 背景与目标

插件在用户**日常使用中的 Edge** 上操作网页。用户在这些操作进行时通常正在用别的程序（钉钉、微信、编辑器等），因此**抢占前台焦点会直接打断用户工作**。

目标：**在不牺牲可完成性的前提下，尽量不占用焦点；必须占用时，把占用限制到最小次数，并在操作结束时把前台还原给用户原来的窗口。**

## 2. 焦点占用分级

| 等级 | 含义 | 允许场景 |
|---|---|---|
| **L0 零占用** | 全程不调用 `SetForegroundWindow` / `AttachThreadInput` / 不移动鼠标、不发送键盘 | 所有读取类、所有能用 UIA 模式完成的点击/填写/滚动/改尺寸 |
| **L1 单次占用 + 还原** | 一次工具调用内最多激活窗口 1 次，退出前把前台还给进入时的窗口 | 页面只认真实鼠标点击的控件（jQuery/自绘按钮）；必须一次真实点击 |
| **L2 多次占用** | 一次调用内多次激活 | **禁止**。需要多次点击的场景必须合并为「激活一次 → 连续点击 → 还原一次」 |

**硬性要求**

1. 读取类操作（`edge_read_page` / `edge_read_table` / `edge_find_table_row` / `edge_find_row_across_pages` 的判定阶段 / `edge_row_url` / `edge_tabs`）必须 **L0**。
2. 任何工具**不得**留下「前台被改到 Edge」的终态；退出时必须恢复进入时的前台窗口。恢复失败要有重试，且失败不能导致误报成功。
3. 单次调用内激活次数 ≤ 1；跨页、跨行等循环必须复用这一次激活。
4. 不使用键盘输入（`SendInput` 键盘）除非用户明确同意；不使用坐标点击除非 UIA 模式失败且已进入 L1 回退。
5. 真实点击后必须把鼠标指针放回原位置，避免留下指针跳变。

## 3. 现有工具的分级

| 工具 | 等级 | 说明 |
|---|---|---|
| `edge_read_page` | L0 | UIA 读取，`EnableAccessibility` 仅做命中测试，不激活 |
| `edge_read_table` | L0 | 按单元格 Name + 行带聚合，纯读 |
| `edge_find_table_row` | L0 | 纯读 + 文本匹配 |
| `edge_find_row_across_pages` | L1 | 只在需要点「下一页」时激活一次，整轮复用，结束还原 |
| `edge_row_url` | L0 | 读行 ID 与地址 |
| `edge_click` / `edge_fill` / `edge_scroll` / `edge_window` / `edge_tabs` / `edge_select_tab` / `edge_back` / `edge_forward` | L0 | 全部走 UIA 模式；无模式时报错而不是坐标点击 |
| `edge_click_row_button` | L0 → L1 | 先 UIA `Invoke` 并**检测弹窗是否真的打开**；只有没打开才升级为 L1 真实点击 |
| `edge_click_row` | L1（命中即 L0） | 按行内文本/行号定位后 UIA 调用；不唯一或需真实鼠标时才激活一次 |
| `edge_set_focus_mode` | L0 | 只切换插件内的焦点策略，不触碰任何窗口 |
| `edge_select_option` | L0 → L1 | 原生 select/ARIA 走 `SelectionItem`/`Invoke`；自绘下拉最后回退 L1 |
| `edge_open_site` | L0 | `Start-Process --new-window`；Edge 自己决定是否前置，插件不调用激活 API |
| `edge_dom_*`（含 `edge_dom_shot`） | L0（两处例外为 L0+） | 全部走 CDP：受信任输入事件、`Page.captureScreenshot` 截图；冻结标签用 `Page.setWebLifecycleState('active')` 原地解冻；不调用激活 API、不移动真实鼠标、不发键盘 |

> **L0+**：只为让自绘下拉展开、原生文件选择器触发而短暂把目标标签切到前台，不激活窗口、不移动真实鼠标；共两处，
| 自绘下拉展开 / 原生文件选择器上传 | L0+ | 先 `Page.bringToFront` 把目标标签切前台再用 CDP 输入（不移动真实鼠标、不调用 `SetForegroundWindow`）；代码标注 `ZERO-FOCUS-EXCEPTION`，冒烟测试只允许这两处 |

## 4. 实现机制

1. **UIA 优先**：点击走 `InvokePattern`，选择走 `SelectionItemPattern`，输入走 `ValuePattern`（数值框回退 `RangeValuePattern`），滚动走 `ScrollPattern`，尺寸走 `SetWindowPos(..., SWP_NOACTIVATE|SWP_NOZORDER)`。
2. **真实点击仅作回退**：仅当「控件无可用模式」或「有模式但页面无反应（未出现预期弹窗/值未变化）」时才启用。
3. **激活收敛**：循环型操作（翻页、逐行）在循环外激活一次，循环内不再激活。
4. **还原保证**：所有退出路径（成功、未找到、异常）都执行 `RestoreForeground(进入时前台窗口)`，最多重试 3 次并校验。
5. **隐藏子进程**：Node 侧用 `windowsHide: true` + `CreateNoWindow`，避免弹出的 PowerShell 控制台抢焦点（实测：可见控制台会抢，隐藏后不会）。
6. **不触碰键盘**：需要真实输入的场景（如自绘下拉的搜索框）直接判定不可用并如实报错，而不是偷偷发键盘。

## 5. 本次改动

- `find-across-pages.ps1`：原来每翻一页激活一次（13 页 = 13 次闪前台），改为**整轮只激活一次**，成功 / 未找到 / 异常三条退出路径都还原前台。
- `row-action.ps1`：UIA 点击后检测弹窗；未打开才激活 + 真实点击，点击后还原并按需连点两次（第二次在已激活状态下，不新增激活次数）。
- `table-read.ps1`：行带改由每行宽容器矩形生成，**每页 10 行完整可读**（此前只识别 3 行，导致「翻了 13 页找不到」的误判），同时保持 L0。
- 只读测量复验：读取操作前后 `GetForegroundWindow` 一致（`unchanged=True`）。

## 6. 验收标准

1. **L0 工具**：连续 3 次采样，前台窗口句柄 0 次变化。
2. **L1 工具**：单次调用内 `SetForegroundWindow` 调用 ≤ 1；调用结束后前台句柄 = 调用前句柄；若还原失败，工具必须返回失败状态而不是成功。
3. **无残留**：工具结束后鼠标指针位置与调用前一致（L1 场景）。
4. **不得出现**：可见的控制台窗口、任务栏新窗口闪动（新窗口由 Edge 自己创建除外）。
5. 测量方法：脚本内 `GetForegroundWindow()` 前后对比；外部用「前台进程名变化」采样；L1 工具额外记录激活次数。

## 7. 已知不可消除的占用场景

| 场景 | 原因 | 处理 |
|---|---|---|
| 自绘下拉（jQuery multiple-select） | 选项无选择语义、面板无 `ScrollPattern`、内嵌搜索只认真实键盘 | 直接返回 `OPTION_NOT_CLICKABLE`，不做键盘/坐标硬闯；由人工选择 |
| 只认鼠标事件的按钮 | `<a href="javascript:void(0)">` + jQuery 事件，`Invoke` 无效 | L1：激活一次 + 真实点击 + 还原 |
| 页面内滚动容器无 `ScrollPattern` | Chromium 未暴露 | 返回 `SCROLL_UNSUPPORTED`，不用滚轮兜底（滚轮会移动指针且可能被 hover 逻辑干扰） |

## 8. 回归清单（每次发版执行）

1. `edge_read_page` / `edge_read_table`：前台不变。
2. `edge_click`（普通按钮）、`edge_fill`、`edge_window max`、`edge_tabs`：前台不变。
3. `edge_find_row_across_pages` 跨 ≥3 页：激活 1 次，结束前台还原。
4. `edge_click_row_button` 点「编辑」：弹窗打开，结束前台还原。
5. 任何工具失败路径：不得残留前台变化。
6. 检查无可见 PowerShell 控制台。

## 9. 待办

1. `edge_click_row_button` 增加「先探测 UIA 是否真的生效」的统一探针，减少不必要的 L1 升级。
2. 批量操作合并：同一页面多次点击（如连续勾选多行）合并为一次激活。
3. 把「激活次数 / 还原结果」写进工具返回里，便于事后审计。
