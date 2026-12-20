# Changelog

## 1.1.0 — 2026-12-20

- 兼容更多 DSH 版本：`engines.dsh` 扩展到 `0.2.2-rc.1` 起、`0.2.3-alpha.4` 起、`0.3.0-rc.1` 起（含各预发布线）。
- 工具使用指引改由 `ctx.systemPrompt.section` 注册，不再依赖 0.3 才有的工具级 `guidance` 字段；0.2.2.x 也能显示指引。
- 工具注册统一通过 `ctx.effect` 清理，并兼容没有 `ctx.effect` 的极简宿主。
- 新增兼容性测试 `test/compat.test.mjs`。

## 1.0.3 — 2026-12-20

- 插件页简介改为中文（`package.json` description 与 `locale/zh.json`、`locale/en.json` 同步更新）。

## 1.0.2 — 2026-12-20

- 公开发布准备：包名改为 `dsh-ego-browser-tools`，移除 `private`。
- 新增 `README.md`、`LICENSE`（MIT）、`.gitignore`，补充 `repository` / `homepage` / `bugs` / `keywords` 与 `engines.dsh`（`^0.3.0-rc.2`）。
- 功能无变化，与 1.0.1 相同。

## 1.0.1 — 2026-12-20

- 截图兜底：`page.screenshot()` 失败时自动改用 CDP `Page.captureScreenshot` 重试；实测 ego 0.6.5.32 在窗口最小化时 `page.screenshot()` 本身已可正常工作，该兜底用于其他版本/系统的兼容。
- 新增 `browser_screenshot` 的窗口最小化实测说明。

## 1.0.0 — 2026-12-20

- 新增 `browser_screenshot` 工具：支持视口/整页截图、指定保存路径，返回文件路径与大小。
- `browser_read` 的 `interactive` 模式新增 `changed: true`：只返回相对上一次快照新增的可交互元素。
- 下载修复：`download` 步骤支持用 `selector` 解析下载链接并在临时页中捕获下载；`click` 也支持 `saveAs` 捕获直接触发的下载。
- 点击类动作新增 `force: true`，可绕过浮层遮挡。
- 改进错误提示：ego-browser CLI 无法启动时给出安装/配置提示。
- 增加集成测试（`npm test`）。
- 版本号从 0.1.0 升至 1.0.0。

## 0.1.0 — 2026-12-19

- 初始版本：`browser_open`、`browser_act`、`browser_read`、`browser_finish`，常驻 ego 会话、批量动作、精简快照。
