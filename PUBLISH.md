# 上架操作手册（dsh-browser-control-edge）

> 结论先行：**DSH 没有"提交给官方审核进内置商店"的通道**。真实可用的只有社区目录
> `awesome-dsh-plugin`（dshmarket 插件读取的 `plugins.json` 就来自它）。本文件把该做的事写死成步骤。

## 0. 当前状态（2026-12-21）

> 3.7.6 兼容修复已在工作区准备（**待发布**）：`engines.dsh` 放宽为 `>=0.2.2-rc.5 <5.0.0-0`，兼容 DSH `0.4.0-rc.1`，并给 18+19 个工具补 `host: "independent"`。下表的 npm latest / Release / tag 等仍是上一已发布版本 3.7.5；3.7.6 发布后再同步本表与第 8 节。

| 项 | 状态 |
|---|---|
| 插件版本 / 扩展版本 | **3.7.5** / **0.7.7**（已重载生效，`edge_dom_ping` 末尾显示 `扩展版本：0.7.7`；其他还没重载的机器要在 `edge://extensions` 点一次「重新加载」） |
| `plugin_audit` | **44/45（0 阻塞、0 建议）**；唯一加分项 i18n 未做（宿主文案暂只有中文） |
| `node --test` | **33/33** 通过（3.7.6 工作区；新增 `host-compat` 引擎区间 / 注册契约用例） |
| 本地 git 仓库 | ✅ `main` 干净，已 commit 3.7.5 并打 tag `v3.7.5` |
| GitHub 仓库 | ✅ <https://github.com/Qthinoyy/dsh-browser-control-edge>（topics：`dsh-plugin`、`browser`、`edge`、`cdp`、`automation`、`windows`） |
| GitHub Release | ✅ `v3.7.1` / `v3.7.2` / `v3.7.3` / **`v3.7.5`**（资产：版本化 tgz + `SHA256SUMS.txt`） |
| npm 包 | ✅ **已发布** `@ouyangqiusheng/dsh-browser-control-edge`，`latest` = **3.7.5**（零运行时依赖） |
| 市场位图资源 | `assets/icon-180.png`、`assets/screenshot-1.png`（见第 2 节） |
| 目录条目 | ✅ 已收录上游（PR #22678，2026-12-13 合并）；`tarball` 更新到 v3.7.5 的 PR **[#25220](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/25220)** 已提（2026-12-21，CI 排队中；npm `latest=3.7.5` 即时生效） |
| 市场一键安装 | 条目无 `install` 字段时市场回退到 npm 包名 → 本次 `latest=3.7.5` 发布后，市场按 3.7.5 安装 |


## 1. 为什么必须发 npm（或 GitHub Release tgz）

`dshmarket/lib/catalogs.js:595` 决定了市场"一键安装"的目标：

```js
install: typeof entry.install === 'string' && entry.install !== ''
  ? entry.install : npm ?? name
```

条目不写 `install` 时，市场用**包名**当安装目标 → 只有 npm 上真有这个包才能装。
所以三个选择：

1. **npm 公开发布（推荐）**：市场一键装、有版本号与下载量、`repository` 自动关联回仓库。
2. GitHub Release 放 `.tgz`，条目里写 `tarball:`（市场装这个 tgz）。不发 npm 也能装，但没有版本/下载量展示。
3. 两者都不做：条目能收录，但用户点安装会失败。**不要这样。**

## 2. 素材（仓库内，必须以 GitHub raw 提供）

| 文件 | 用途 | 要求 |
|---|---|---|
| `assets/icon-180.png` | 条目 `icon`、市场卡片 | **位图**（SVG 不收），约 180×180 |
| `assets/screenshot-1.png` | 详情页截图 | 位图，建议 640×300 或 1280×600 |
| `screenshots.json` | 声明截图 | `["assets/screenshot-1.png"]`，1–8 张，相对路径、不以 `/` 开头、不含 `..` |

条目里的 icon 必须是 raw 链接：
`https://raw.githubusercontent.com/Qthinoyy/dsh-browser-control-edge/main/assets/icon-180.png`

## 3. 硬门槛（不满足会被 CI 打回）

| 门槛 | 我们的情况 |
|---|---|
| `package.json` 声明 `dsh.bundle.patch` | ✅ `"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }` |
| 仓库根有 `cordis.patch.yml`，形如 `- insert: [{id, name}]` | ✅ |
| **仓库创建满 1 天** | ✅ 已满足（PR #22678 已于 2026-12-13 合并） |
| 仓库加 topic `dsh-plugin` | ✅ 已设置（另有 browser / edge / cdp / automation / windows） |
| 描述只写功能、无营销词、与代码逐条核对 | ✅ 见第 5 节文案 |
| 非纯聚合包、依赖指向上游 | ✅ 3.7.2 起零运行时依赖 |
| 一个 PR ≤ 3 条 | 我们只 1 条 |
| 不改 README、不加注释、不写 `npm:` 字段 | 条目按模板只写 url/name/category/description/icon |
| 描述含 `": "` 必须加引号 | 已避免冒号 |

## 4. 执行步骤

### 4.1 建仓并推送（需要你的 GitHub 凭据）

```bash
cd /d/agentWork/dsh-browser-control-edge
# 仓库已在本地初始化并提交；下面只加远端
git remote add origin https://github.com/Qthinoyy/dsh-browser-control-edge.git
git push -u origin main
```

建仓后要在 GitHub 网页上（或 API）设置：

- **Description**：`Drive your everyday signed-in Edge from DSH: read, click, fill, upload, screenshot, capture network — background tabs first.`
- **Topics**：`dsh-plugin`（必须）、`browser`、`edge`、`cdp`、`automation`、`windows`
- 关掉 Issues/Wiki（可选）

### 4.2 npm 发布（需要你的 npm token，`~/.npmrc` 已有）

```bash
cd /d/agentWork/dsh-browser-control-edge
NODE=C:/Users/qthin/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node.exe
PNPM=C:/Users/qthin/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/pnpm/bin/pnpm.mjs
# 先干跑，确认内容与 tag
"$NODE" "$PNPM" publish --access public --tag latest --dry-run
# 确认无误再真发
"$NODE" "$PNPM" publish --access public --tag latest
```

发布后核对：`https://registry.npmjs.org/@ouyangqiusheng%2Fdsh-browser-control-edge`
（`repository` 必须指回第 4.1 的仓库，市场才会把 npm 包与条目关联。）

> 若选择"不发 npm"路线：在 GitHub 打 tag `v3.7.1` 并上传 `ouyangqiusheng-dsh-browser-control-edge-3.7.1.tgz`
> 为 Release 资产，然后在条目里加 `tarball: https://github.com/Qthinoyy/dsh-browser-control-edge/releases/download/v3.7.1/ouyangqiusheng-dsh-browser-control-edge-3.7.1.tgz`。

### 4.3 提 PR 到社区目录（建仓满 1 天后）

```bash
# fork 后：
git clone https://github.com/<your>/awesome-dsh-plugin.git
cd awesome-dsh-plugin
cp /d/agentWork/_listing/awesome-dsh-plugin-entry.yml data/plugins/Qthinoyy__dsh-browser-control-edge.yml
git checkout -b add-dsh-browser-control-edge
git add data/plugins/Qthinoyy__dsh-browser-control-edge.yml
git commit -m "Add dsh-browser-control-edge"
git push origin add-dsh-browser-control-edge
```

然后在 GitHub 上开 PR。CI 会依次检查：条目数 ≤3 → 读 `package.json` 的 `dsh.bundle` → 仓库年龄 ≥1 天 →
awesome-lint 与站点构建（双语一致性、日期、截图）。绿了之后人工 review：代码与描述是否一致、
是否真实可跑、有无混淆/凭据外传/异常安装期行为、是否与已有条目重复。

合并后站点与 dshmarket 次日自动收录（`plugins.json` 由 `data/plugins/*.yml` 生成，**不要手改 README**）。

### 4.4 建议：npm 与目录同时上线

条目合并需要 1 天 + review；npm 发布是即时的。先发 npm，条目合并后用户点安装即可用。

## 5. 条目文案（与代码逐条核对过）

- 能力：读取/点击/填写/上传/截图/抓包 —— 对应 `edge_*` 18 个 + `edge_dom_*` 19 个工具。
- "background tabs": DOM 工具默认不激活窗口；**自绘下拉展开与原生文件上传两处会短暂切前台标签**（代码标注 `ZERO-FOCUS-EXCEPTION`）。英文用 `running in background tabs` 不含"从不抢焦点"的绝对承诺。
- "requiring full permissions": 所有工具都校验会话为 `danger-full-access`。
- "bundled MV3 extension": 扩展随包分发、需在 `edge://extensions` 手动加载一次（浏览器扩展商店没有这个包）——这一点在 `docs/DETAIL.md` 与 INSTALL 里都写明，条目描述不夸大。

## 6. 需要你决定的三件事（3.7.1 首版时记录，已于 2026-12-12 答复并执行）

1. **GitHub 仓库名/归属**：默认 `Qthinoyy/dsh-browser-control-edge`（与 `package.json` 的 `repository` 一致）。若想换 owner 或名字，我改 `package.json` + 条目 + 文档后再发。
2. **npm 是否发布**：发布即公开可下载（72 小时内可 unpublish）。不发的走 GitHub Release tgz 路线。
3. **是否现在就要我执行**：建仓推送 / npm publish 是不可逆的公开动作，我不会擅自执行；PR 又受"仓库满 1 天"限制，最快明天。

## 7. 上架后仍存在的前置（不是缺陷，要写进详情页）

- 需 Windows + Edge 120+ + DSH 0.2.2-rc.5 – 0.4.x（`engines.dsh: ">=0.2.2-rc.5 <5.0.0-0"`，`0.4.0-rc.1` 已实测），调用会话须完全权限。
- **需手动加载随包 Edge 扩展一次**（无浏览器商店渠道）；`edge_dom_ping` 末尾打印的 `扩展版本：0.7.7` 可确认是否生效。
- `127.0.0.1:48231` 端口需可监听；同一台机器只允许一个 DSH 实例占用。

## 8. 本次发布记录（3.7.5，2026-12-21）

- npm：`pnpm publish --access public --tag latest` → `latest=3.7.5`（`registry.npmjs.org/@ouyangqiusheng%2Fdsh-browser-control-edge`）。
- GitHub：`git push origin main` + `git push origin v3.7.5`；Release `v3.7.5` 上传 `ouyangqiusheng-dsh-browser-control-edge-3.7.5.tgz` + `SHA256SUMS.txt`。
- 市场条目：PR **#25220**（fork 分支 `Qthinoyy:update-dsh-browser-control-edge-375`）把上游 `data/plugins/Qthinoyy__dsh-browser-control-edge.yml` 的 `tarball` 从 v3.7.3 更新为 **v3.7.5**（仅改这一行；文案/分类/icon 未动）。
- 核对：`npm latest=3.7.5`；Release `v3.7.5` 资产下载 sha256 与本地 tgz 一致（`401190c38f2e0a20…`）；`plugin_audit` 44/45、0 阻塞 0 建议。
- 扩展：`edge-ext/` 升到 **0.7.7**；已在 `edge://extensions` 重新加载并实测生效 —— 4 路并发各 1.5 s 的 CDP 调用总墙钟 1523 ms（旧 0.7.6 批次屏障下为 3250 ms 两批串行）。
- 离线包：`dsh-edge-browser-offline-3.7.5.zip`；差异说明：`DSH-Edge-Browser-版本功能差异说明-3.1.1到3.7.5.md/.docx`。
