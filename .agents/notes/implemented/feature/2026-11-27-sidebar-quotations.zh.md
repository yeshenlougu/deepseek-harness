# Agent Note: 侧栏引用复用聊天选区管线

Status: implemented

[English](2026-11-27-sidebar-quotations.md) | 中文

## Problem

引用此前只存在于会话记录中。右侧栏的 Markdown、代码与纯文本预览没有选中操作，HTML 预览无法读取沙箱内的选区，Desktop 浏览器页面也无法引用某个区块。引用文本同时丢失来源，读者和模型都无法判断摘录来自哪里。

## Decision

`ui-primitives` 拥有与区域无关的选区机制：`useTextInteraction` 跟踪指针、键盘与上下文菜单选区，校验一个已定位根节点内带 `data-text-interaction-source` 的区域，关闭过期选区，并放置调用方的绝对定位浮层。它通过 `EXTERNAL_TEXT_SELECTION_EVENT` 暴露外部选区通道，使区域无法直接观察的文档也能以同一准入路径提供已组装的引用文本和一个视口矩形。`formatQuoteCitation` 拥有尾部的 `— \`location\`` 行。

会话交互注册表仍是唯一准入点。`ui-chat` 保留 `conversation.chat.text-interaction` 席位，`ui-sidebar-right` 新增 `sidebar.right.pane.text-interaction`（keyed、session）。每个侧栏 tab 正文包装层持有一个交互根与浮层，注入当前 Session 的 `uiConversation.interactions` 分发，并传入 `composeSidebarQuote`，让文件摘录获得路径；渲染器暴露行号时还会获得行范围。`message-quotes` 在两个席位注册同一 keyed 操作。

文档预览标记可引用区域及其来源：Markdown 使用 `textInteractionSource`，代码与纯文本标记正文，预览根节点携带 `data-quote-source`。交互式 HTML 预览在沙箱文档的生成 bootstrap 中运行选区中继，发送文本与矩形；`HtmlBody` 校验来源 `contentWindow`、映射锚点、追加文件引用，并派发共享外部选区事件。静态 HTML 预览不运行脚本，因此不提供引用。

Desktop 浏览器 tab 增加页面内区块选择器：沙箱 guest preload 描边悬停元素，用 `tag.class` 命名，点击时归一到最近的可见区块，在区块旁收集必填评论，并通过租约 IPC 上报。工具栏开关通过 `BrowserFrameState.pickerEnabled` 发布；客户端把区块文本、页面 URL、CSS 选择器、保留 class 的限长 HTML 源码，以及通过 `webContents.debugger` 与 `CSS.getMatchedStylesForNode` 捕获的匹配作者 CSS 规则组装成引用；调试器被占用时回退到 preload 的计算 CSS 内联快照。随后插入一条引用，其芯片显示区块摘录，评论作为文本插入；完整 HTML、CSS 与来源仍保留在引用节点中供模型读取。可选的截图勾选框会让主进程用 `capturePage` 截取区块可见区域；PNG 作为浏览器拥有的图片草稿附件加入同一输入框。选择模式保持开启以便继续标注，按 Escape 或整页导航时结束。Web 浏览器 tab 没有选择器，因为跨域 iframe 无法读取。

引用仍是普通 Markdown 文本。文件引用是摘录后空行分隔的 `— \`path:lines\``；网页引用追加 `— \`url\`` 与 `— \`selector\``。侧栏与浏览器引用传入 `QuoteSummary`，其 label 就是摘录，因此输入框芯片只显示可读文本，而引用节点保留完整来源、HTML 与 CSS。消息之外不存储任何东西，因此来源会进入日志并对模型可见，而无需新增会话事件或草稿字段。[富文本引用决策](2026-08-26-web-rich-text-quotes.zh.md) 仍拥有输入框原子性、草稿区间与持久化；本决策只扩大准入区域及其来源文本的组装方式。

## Alternatives considered

**在侧栏复制一份选区 hook。** 拒绝：DOM 命中、定位与关闭逻辑会有两份并逐渐漂移，重复检测也会报错。

**从 `ui-chat` 导入聊天实现。** 拒绝：客户端包规则禁止 feature 插件之间运行时导入；从 `ui-primitives` 静态导出保持单一所有者。

**通过 CDP 复用 Chrome DevTools 的元素选择器。** 拒绝：这会引入页面调试通道，与已打开的 DevTools target 冲突，并且需要为打包 guest 做协议验证。所需交互效果可用一个小的隔离 preload 达成，因此产品不依赖 DevTools 行为。

**把评论框放在应用内而不是页面内。** 拒绝：页面内卡片让评论贴着区块，而宿主从 webview 上方覆盖浮层在 Electron 合成下不可靠。

**把引用来源存为结构化会话元数据。** 拒绝：模型必须看到来源才能使用，而 Markdown 引用行已经同时到达用户消息与模型，不必改变会话格式或 SDK 投影。

## Consequences

- `ui-sidebar-right` 现在为 Session 交互注册表注入 `uiConversation`，`message-quotes` 保留对侧栏 Slot 声明的 type-only 依赖。
- 区域通过标记来源与引用属性完成准入；未标记的聊天与预览区域保持原行为。
- HTML 预览引用仅限交互模式与该预览自身文档；不会遍历子 frame 与 closed shadow root。
- Desktop 区块选择只覆盖 guest 的顶层文档，依赖沙箱 preload、租约 IPC、主进程 payload 校验，以及会话服务的浏览器拥有草稿附件。
- DOM 文本会把模型可见引用增加到最多 12000 字符，匹配 CSS 最多 8000 字符；截图默认关闭，上限 4 MB，且只截取区块可见区域。
- CDP 样式捕获是尽力而为：DevTools 已附着或命令失败时会回退到内联计算 CSS，并省略 user-agent 规则。
- 引用是纯文本：来源标注插入后不能独立修改或本地化，输入框展示的文本与模型收到的一致。
- 侧栏与浏览器引用芯片只显示摘录；完整 HTML 与 CSS 保留在引用节点中，只能通过删除整条引用来移除。
- 共享 hook 现在服务两个功能区域；其测试覆盖选区、上下文菜单、外部选区、定位与关闭。

## Testing

共享 hook 与引用格式在 `ui-primitives` 测试中以单文件 100% 覆盖率固定。`ui-sidebar-right` 挂载真实席位，选中带标记正文，并断言组装后的来源文本。`message-quotes` 覆盖两处 keyed 注册及其释放。Document Preview 覆盖预览标记，以及 HTML 中继的来源校验、矩形映射、空提供与畸形 payload。浏览器测试覆盖工具栏选择器开关、引用插入与评论、Electron 选择器状态与转发，以及 Desktop 主进程校验。仓库类型检查、`build:artifacts` 与 `test:gui` 覆盖组装路径。
