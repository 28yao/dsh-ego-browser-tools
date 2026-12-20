# Ego 浏览器工具

把用户的 ego lite 浏览器变成 DSH 的原生工具：模型用工具调用操作页面，不再每一步写一段 Node 脚本、经过 PowerShell 写 `.mjs`、再回读整页快照。

## 提供的能力

- `browser_open`：在本次对话专属的 ego 标签页打开 URL，返回标题、URL、可交互元素及 `@ref` 引用。
- `browser_act`：一次调用执行多步动作（click、dblclick、hover、fill、press、select、goto、scroll、wait、eval、download、finish），步骤按顺序执行，失败会自动带上失败步骤和最新快照。支持用 `ref`、`target`（ego 定位串，如 `loc=role:button[name="保存"]`、`text=保存`）或 `selector` 定位元素；支持在步骤之间等待元素、文本、URL 或条件成立。`goto` 步骤可以直接打开页面，因此知道 URL 和步骤时可以一次调用完成打开与操作；`download` 步骤用 `saveAs` 指定保存路径，用 `selector` 指定下载链接（或 `url` 直接给地址），会在临时页中打开并捕获下载，适合知网「PDF下载」这类弹新标签页的链接；`force: true` 可用于元素被浮层遮挡的点击。最后一步放 `finish`（可带 `keep` 保留结果页）可在同一次调用里结束任务，不必再单独调用 `browser_finish`。
- `browser_read`：精简读取页面。`interactive` 只返回可交互元素与 `@ref`，`changed: true` 时只返回相对上次快照新增的元素；`text` 返回可见文本，可指定 `selector` 和 `maxChars`。
- `browser_screenshot`：把当前页面截成 PNG 并返回文件路径和大小；`fullPage: true` 截整页，`path` 可指定保存位置；之后可用 `read_image` 打开查看。
- `browser_finish`：结束本次对话的浏览器任务，默认关闭专属页面；用 `keep` 保留给用户查看的结果页。

## 为什么更快

- 每个 DSH 对话一个常驻 ego Node 会话（`ego-browser nodejs --session …`），页面句柄（TaskSpace、Page）在会话内复用，后续调用不用重新连接和重新找页面。
- 一步一个工具调用替代“生成脚本 + 写文件 + 执行 + 读回执”，且一次工具调用可以批量执行多步动作，回合数从 N 降到 1~2。
- 返回给模型的是过滤后的可交互元素列表和按需文本，不再默认回传整棵页面树。
- 运行插件需要的脚本只写在系统临时目录里并在调用后清理，不会占用模型上下文。

## 使用约定

插件自带工具指引，告诉模型：有这些工具时优先使用它们，不要加载 ego-browser 技能或运行 ego-browser CLI；连续动作放进一次 `browser_act`，知道 URL 和步骤时用 `goto` 直接打开；需要内容时再 `browser_read`；页面需要人工登录/验证码/二次验证时交给用户处理；任务完成后用 `finish` 步骤或 `browser_finish` 收尾。

## 要求与限制

- 需要本机已安装 ego lite（`ego-browser` 可用，或默认路径存在）；插件不修改 ego 安装目录，也不修改浏览器。
- 每次对话只操作自己创建的 TaskSpace，不会动用户自己打开的任务空间和标签页；如果用户在 ego 里接管了该空间，后续会按 ego 规则交还控制权。
- 需要人工处理的登录、验证码、2FA 由用户在 ego 窗口完成，模型不应猜测凭据。
- 覆盖可交互元素列表、页面文本读取和截图；实测简单 iframe 内的按钮会出现在快照中并可点击。复杂画布/地图等可交互元素可能无法从快照中体现，可改用截图查看。
- 截图无需保持 ego lite 窗口可见：在 ego 0.6.5.32（Windows）实测窗口最小化时也能正常截取页面内容；若某些版本失败，会自动改用 CDP 重试。
- 批量动作中途失败会停止并返回最新快照；单个 `browser_act` 最多 100 步，一次调用默认超时约 2 分钟。

## 配置（可选）

`cordis.patch.yml` 里本插件行的 `config` 支持：

- `command`：ego-browser 可执行文件路径；省略时使用默认路径或 PATH 中的 `ego-browser`。
- `spacePrefix`：ego TaskSpace 名称前缀，默认 `dsh-ego`。
