# 通用浏览器测试记录（2026-12-20）

环境：ego lite 0.6.5.32 / DSH 0.3.0-rc.2 / Windows。

测试方式：通过插件的 `browser_open`、`browser_act`、`browser_read`、`browser_screenshot`、`browser_finish` 实际操作本地测试页和真实网站。

## 本地测试页

测试服务：`node server.mjs`（127.0.0.1:18765），页面包含表单、下拉、复选框、单选框、动态内容、canvas、iframe、下载链接、锚点与长页面。

| 场景 | 结果 | 说明 |
|---|---|---|
| `browser_open` 打开本地页 | 通过 | 返回 14 个可交互元素，包含 iframe 行与 iframe 内按钮 |
| 文本输入 / 文本域 / 下拉 / 复选框 / 单选框 | 通过 | 一次 `browser_act` 批量完成 |
| 输入框内按 Enter 提交 | 通过 | 测试页用 `submit` 的 `preventDefault()` 避免原生跳转后通过 |
| `wait`（文本、选择器、URL、URL 包含、JS 条件） | 通过 | 多个场景分别验证 |
| `eval` 返回字符串和对象 | 通过 | 返回 JSON 结果 |
| 延迟动态内容 + `changed: true` | 通过 | 只返回新出现的 `@43 button "动态内容已出现"` |
| iframe 内按钮点击 | 通过 | 点击后 iframe 内容变化出现在快照中 |
| `browser_screenshot` | 通过 | 2370×1196 PNG，canvas 和 iframe 内容可见 |
| 链接跳转到 b.html | 通过 | 标题和 URL 正确 |
| `target="_blank"` 弹窗页 | 通过 | 自动切到新页并读到标题「弹窗页面 C」 |
| 锚点跳转 `#bottom` | 通过 | `location.hash` 和 `scrollY` 正确 |
| `scroll` 向上 / 向下 | 通过 | 滚动位置正确 |
| `browser_read` 指定 selector 读文本 | 通过 | 读到页脚文本 |
| `download` 下载链接 + `saveAs` | 通过 | 文件保存成功，内容核对一致 |

## 真实网站

| 场景 | 结果 | 说明 |
|---|---|---|
| `https://example.com` | 通过 | HTTPS 导航、标题和页面文本读取正常；该站当前页面已改为多语言说明页，没有 `h1`（与插件无关） |
| `https://github.com/cyrus-xc/better-ego-browser` | 通过 | 复杂页面加载、标题、h1 和可交互元素列表正常（本次返回 99 个元素） |

## 已知限制

- 复杂画布/地图等即使有 DOM 也可能不暴露可交互子元素，建议用截图查看。
- 测试为手工端到端验证，CI 中只保留 `test/integration.test.mjs` 的自动集成测试。
- 对依赖真实登录态的站点，需要用户先在 ego lite 中登录；本测试未覆盖登录/CAPTCHA/2FA 流程。
