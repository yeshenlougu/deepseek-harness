---
description: "在 Web 客户端查看 MCP 连接状态、管理 Settings 中的 MCP 服务器并编辑用户技能。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-capability-inventory

[English](README.md) | 中文

## 概述

Web 客户端用两个面板回答「这里到底挂载了什么」的问题。**MCP 服务器**列出本 profile 能看到的全部服务器——Settings 配置的条目、插件注册的条目，以及 profile patch 直接插入的行——并展示来源、传输方式、脱敏后的地址、实时连接状态、工具数和请求头名称。**技能**列出某个 preset 与工作区解析出的全部技能，按发现层分组并标注调用策略。两个面板默认位于侧栏「更多」，也可固定或从设置页打开。所有者可以管理 Settings 条目和用户技能文件。共享查看者可浏览隐藏本地路径的清单。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [开发备注](#dev-note)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

从侧栏「更多」、已固定的侧栏图标或设置页打开 **MCP 服务器**。每行显示服务器名、来源、传输方式、地址和状态。展开后可看到 Loader 条目 id、插件 Fiber 阶段、请求头名称，以及重启与测试连接动作。失败或已关闭的受管服务器可以重启；profile 直插行会说明需要在 profile 中修改。使用「添加服务器」进行配置。展开 Settings 条目可编辑或启用服务器。仅用户 Settings 定义的服务器可删除。连接状态在原行更新。

打开 **技能** 查看当前 preset 与工作区解析出的内容。作用域选择器可以切换 preset 和工作区目录，两个选择都在本浏览器中记住。分组按发现层排列（`project-dsh` 到 `bundled`，然后是运行时注册），空层隐藏；搜索框过滤名称、描述和使用时机。展开技能可看到提供方、使用说明和指令文件路径，并可复制路径。使用「创建技能」编写个人技能。展开 DSH 用户目录中的技能可编辑或移除指令。移除指令会保留技能的资源文件。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现内幕——点击展开</summary>

面板读取两个 Host Remote：`mcpManager/inventory`（及其 `watchInventory` 流）和 `skills/inventory`。共享查看者只能读取默认技能作用域，本地路径由 Host 隐藏。所有者写入时，MCP 配置检查 Settings 修订号，技能指令检查文件版本。

MCP store 在载入快照时按严重度、再按名称排一次序。流推送按服务器名合并：已知行保持位置，新行追加，消失的行移除。技能 store 按 Host 投影的层分组并保存搜索词，页面再通过共享文本搜索索引过滤分组。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [MCP 子系统](../../../docs/subsystems/mcp.zh.md)——manager 边界、profile 直插行与连接状态机。
- [技能子系统](../../../docs/subsystems/skills.zh.md)——发现层与优先级。
- [dsh-client-ui-ux](../../../.agents/skills/dsh-client-ui-ux/SKILL.md)——本包遵循的主题、布局与状态规范。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者工作说明——点击展开</summary>

侧栏的 slot 注册表没有注册元数据通道，因此「默认落在更多」的面板登记在 `ui-sidebar` 的 `DEFAULT_UNPINNED_PANEL_IDS` 中；新增此类面板需要在该表登记。MCP 清单对 profile 直插行的 `entry.options.config` 做白名单投影，永不转发请求头的值、环境变量值、参数内容、URL 凭据、查询串或片段。

</details>

-----

<a id="model-experience"></a>
## 模型体验

无，面板不直接发送模型输入。

#### KV Cache effect

保存的更改可能影响后续模型请求可用的工具和技能。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **被覆盖的技能不会列出**——Host 注册表只返回同名胜出的技能，被更高优先级覆盖的低层技能不会出现。
- **MCP 授权**由支持授权的连接器账户页处理。
- **其他来源**有各自的管理入口。插件服务器由对应插件管理，直插服务器由 profile patch 管理，项目与内置技能由各自的来源管理。
