# dsh-ego-browser-tools

DeepSeek Harness（DSH）插件：把本机已安装、已登录的官方 **ego lite** 浏览器变成 5 个原生工具。AI 只发送工具参数，插件在宿主侧调用官方 `ego-browser` CLI 完成页面操作，再把精简结果返回给模型。

不再需要每一步写一段 Node 脚本、经过 PowerShell 执行、再回读整页快照；也不修改 ego lite 安装目录或浏览器内核，延续你现有的 profile、登录态和校内 IP 授权。

## 特性

- **常驻会话**：每个对话一个 ego Node 会话（`ego-browser nodejs --session`），复用 TaskSpace 和页面句柄。
- **批量动作**：`browser_act` 一次调用最多执行 100 步，支持失败即停并返回最新快照。
- **精简快照**：只返回可交互元素和 `@ref`；文本按需读取；支持 `changed: true` 增量读取。
- **截图**：`browser_screenshot` 截取当前标签页并保存为 PNG。
- **下载**：`download` 步骤解析下载链接、在临时页中捕获下载并按 `saveAs` 保存。
- **不依赖额外权限**：工具调用由插件宿主执行，不需要 Agent 自己运行 shell 命令。

## 环境要求

- Windows（当前仅在 Windows 上验证）
- 已安装并至少启动过一次 **ego lite**，`ego-browser` CLI 可用
- DSH：`>=0.2.2-rc.1 <0.2.3-0 || >=0.2.3-alpha.4 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0`（运行时实测 0.3.0-rc.2；工具 API 对照检查 0.2.2-rc.1、0.2.2-rc.5、0.2.3-alpha.4、0.3.0-rc.4）

## 安装

在 DSH 的 **Plugins / 插件管理** 中添加：

```text
github:28yao/dsh-ego-browser-tools
```

或使用命令行（把 `desktop` 替换为你的 profile 名）：

```bash
dsh plugin --profile desktop add github:28yao/dsh-ego-browser-tools
```

安装后开启一个新会话即可使用。插件会注册工具，并自带一份工具使用指引；本机已有 ego lite 的登录态会被直接复用。

> 如果同时启用了 `better-ego-browser` 等会注册 `ego-browser` 技能的插件，建议只保留一个，避免工具指引冲突。

## 提供的工具

| 工具 | 作用 |
| --- | --- |
| `browser_open` | 打开 URL（或域名），返回标题、URL 和可交互元素 `@ref` |
| `browser_act` | 批量执行动作：`click`、`dblclick`、`hover`、`fill`、`press`、`select`、`goto`、`scroll`、`wait`、`eval`、`download`、`finish` |
| `browser_read` | 读取页面：`interactive` 元素列表、`changed: true` 增量元素、`text` 可见文本（可指定 `selector` 与 `maxChars`） |
| `browser_screenshot` | 截取当前页面为 PNG，返回保存路径和大小；可用 `read_image` 查看 |
| `browser_finish` | 结束本对话的浏览器任务，默认关闭专属页面；`keep` 可保留结果页 |

### `browser_act` 步骤常用字段

- 元素定位：`ref`（如 `@6`）、`target`（ego 定位串，如 `loc=role:button[name="保存"]`、`text=保存`）或 `selector`
- `fill` / `select`：配合 `value`
- `press`：配合 `key`，可选元素目标
- `wait`：`waitFor`（CSS 选择器）、`text`、`urlContains` 或 `js`
- `eval`：页面内 JS，返回结果会显示在工具结果中
- `download`：`saveAs`（绝对路径）+ `selector`（下载链接）或 `url`
- 点击类支持 `force: true` 绕过浮层遮挡；`saveAs` 可捕获点击直接触发的下载
- 最后一步可放 `finish`（可带 `keep`），一次调用完成收尾

示例：

```json
{
  "steps": [
    { "op": "goto", "url": "https://example.com" },
    { "op": "wait", "waitFor": "h1", "timeoutMs": 5000 },
    { "op": "click", "selector": "a" },
    { "op": "wait", "urlContains": "iana.org", "timeoutMs": 5000 },
    { "op": "finish" }
  ]
}
```

## 配置

在插件行（`cordis.patch.yml`）的 `config` 中可设置：

- `command`：`ego-browser` 可执行文件路径；省略时自动查找默认安装路径或 PATH 中的 `ego-browser`
- `spacePrefix`：ego TaskSpace 名称前缀，默认 `dsh-ego`

## 版本兼容

- 只依赖各版本都有的接口：`ctx.tools.register`、工具定义的 `output { schema, render }` 与 `execute`、`ctx.systemPrompt.section`、`ctx.effect`。
- 工具使用指引通过 `systemPrompt.section` 注册，不依赖较新 DSH 才有的工具级 `guidance` 字段，因此 0.2.2.x 也能看到指引。
- 旧版本没有 `host` 字段时会自动忽略，不影响注册与执行。
- 兼容声明来自对 `@deepseek-ai/dsh-tools` 0.2.2-rc.1、0.2.2-rc.5、0.2.3-alpha.4、0.3.0-rc.4 的 API 对照；完整浏览器运行测试在 0.3.0-rc.2 上完成。旧版本如遇问题请提 issue。

## 使用建议

- 直接说明目标即可，模型会自动使用这些工具；连续动作放进一次 `browser_act`。
- 已知 URL 时可直接用 `goto` 步骤打开页面；只有需要先观察页面时再用 `browser_open`。
- 需要读取文字内容时用 `browser_read`；画布、地图、图表等用 `browser_screenshot` 再看图。
- 登录、验证码、二次验证需要用户在 ego lite 窗口人工完成；模型不应猜测凭据。
- 任务完成后用 `finish` 步骤或 `browser_finish` 收尾，结果页需要保留时用 `keep`。

## 边界与限制

- 每个对话只操作自己创建的 TaskSpace，不会操作用户自己打开的任务空间；用户接管时按 ego 规则交还。
- 只在 Windows 验证，macOS 未验证。
- 复杂画布/地图等可能没有可交互 DOM，建议截图；简单 iframe 内元素可出现在快照中并可点击（已实测）。
- 浏览器需要管理员权限的站点、站点反自动化策略等仍由 ego lite 和站点决定，插件不绕过。
- 这是工具层提速：多步任务约 10 倍，单步受模型生成和网络限制约 2~3 倍。

## 开发与测试

```bash
cd dsh-ego-browser-tools
node --test test/integration.test.mjs
```

集成测试需要本机已安装 ego lite。手工通用测试记录见 [`test/manual-general-test.md`](test/manual-general-test.md)。

项目结构：

- `index.js`：DSH Host 插件，注册工具并管理每对话的 ego Node 会话
- `ego-side.js`：在 ego Node 会话内执行的浏览器操作逻辑
- `docs/DETAIL.md`：插件详情页文档
- `CHANGELOG.md`：版本记录

## License

MIT
