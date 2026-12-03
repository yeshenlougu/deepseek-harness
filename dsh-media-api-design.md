# DSH 生图、生视频接口与无限画布设计

中文评审稿。建议先用 BeeAPI 跑通文生图、单图编辑、文生视频和单图生视频，再按供应商协议扩展。BeeAPI 部分依据公开文档整理，目标账号的可用模型、参数组合、计费、幂等和取消行为待联调。

## 1. BeeAPI 接口文档

兼容接口使用 `Authorization: Bearer <KEY>`。DSH 的连接配置保存站点地址，由适配器拼接请求路径。采用 OpenAI SDK 时，SDK 的 Base URL 带 `/v1`。`beeapi.dev` 与 `beeapi.ai` 共用账号、余额与密钥。 [官方文档入口](https://beeapi.dev/docs/) · [API 总览](https://beeapi.ai/docs/03-api/overview) · [OpenAI 兼容接口](https://beeapi.ai/docs/03-api/openai)

| 方法与路径 | 请求与结果 | 接入安排 |
| --- | --- | --- |
| `GET /v1/models` | 列出该密钥可见的上游模型 ID | 连接检测与模型导入，操作能力单独验证 |
| `POST /v1/images/generations` | JSON，核心字段 `model`、`prompt`，同步返回 `data[]` | 首版文生图 |
| `POST /v1/images/edits` | multipart，传 `model`、`prompt` 及原图，返回 `data[]` | 首版单图编辑，文件字段、数量及遮罩按渠道核验 |
| `POST /v1/videos` | 传模型、提示词和该模式所需的素材，返回远端任务 ID | 首版文生视频和单图生视频 |
| `GET /v1/videos/{task_id}` | 查询状态，进度与错误字段按渠道读取 | 轮询与重启恢复 |
| `GET /v1/videos/{task_id}/content` | 获取已完成的视频，文档说明支持 Range | 下载成品并存入 DSH |
| `DELETE /v1/videos/{task_id}` | 删除或取消，语义依赖渠道和任务状态 | 按联调结果开放远端取消 |
| `POST /v1beta/models/{model}:generateContent` | Gemini 原生生图，可用 `generationConfig.imageConfig.imageSize` | 独立核验鉴权、输入和响应 |
| `POST /v1/responses` | Responses 的 `image_generation` 工具，受渠道工具策略约束 | 独立核验工具参数和图片结果 |

### 图片生成与编辑

常见参数有 `n`、`size`、`quality`、`output_format`、`background`，部分渠道用 `aspect_ratio` 和 `resolution`。文档所列 `n` 为 1 到 10，实际范围由渠道决定。GPT Image 2 请求省略 `response_format`，结果读取 `data[].b64_json`。支持 URL 输出的渠道读取 `data[].url`。透明背景需渠道支持，并组合 `background=transparent` 与 PNG 或 WebP。BeeAPI 文档中的 xAI 图片编辑最多支持三张参考图，遮罩、透明背景和 4K 超出其支持范围。 [图片接口](https://beeapi.ai/docs/03-api/images) · [Responses API](https://beeapi.ai/docs/03-api/responses)

```http
POST /v1/images/generations
Authorization: Bearer <KEY>
Content-Type: application/json

{"model":"gpt-image-2","prompt":"清晨自然光下的海边木屋","size":"1024x1024","n":1}
```

编辑适配器按已验证的 multipart 规则发送原图、模型和提示词。协议测试覆盖文件字段名、重复字段、接受的图片格式、大小限制及参数组合。

### 异步视频

创建后记录远端 ID，退避轮询至终态，成功后获取内容。创建响应中的 ID 字段、状态枚举、素材传输方式和产物地址的有效期由对应适配器处理。 [视频接口与请求示例](https://beeapi.ai/docs/03-api/videos)

| 模式 | 公开文档中的渠道差异 |
| --- | --- |
| 文生视频 | `seconds`、`ratio`、`resolution` 或 `size` 按模型和模式校验 |
| 单图生视频 | BeeAPI xAI 示例使用 `input_reference` |
| 多参考 | xAI 使用 `content` 与 `metadata.mode: "reference"`。Veo 3.1 有参考图模式，Seedance 有多模态参考模式 |
| 首尾帧 | Veo 3.1、Hailuo-02 有首尾帧能力，首帧和尾帧各占一个素材角色 |
| 音频 | Veo 3.1 有原生音频能力，生成音频开关与参考音频输入分别建模 |
| 视频编辑 | xAI 在 `content` 中传单个 `type: "video_url"` 项，设 `metadata.mode: "edit"`，省略 `seconds`、`ratio`、`resolution` |
| 视频延长 | 公开文档列有该模式，具体字段、限制和输出待目标渠道核验 |

直连适配器各自处理鉴权、任务 ID、状态和结果。xAI 原生使用 `/v1/videos/generations`，按 `request_id` 查询，成功后读取 `video.url`。MiniMax 原生使用 `/v1/video_generation` 和 `/v1/query/video_generation`，再用 `file_id` 查成品。Gemini 和 Vertex 的 Veo 各自处理其长时间运行操作。这些直连接口是后续候选。

## 2. DSH 媒体服务

共享 Cordis Host 服务管理配置解析、计费提交、任务和产物。供应商适配器负责创建、查询、取消及下载。聊天、画布和 Web 后端使用同一服务。浏览器通过 DSH 的授权接口读取状态和产物。模型配置、任务与产物使用各自的品牌 ID 类型。

| 拟议 Host 接口 | 入参与结果 |
| --- | --- |
| `listModels` | 按操作和权限返回配置 ID、能力及参数约束 |
| `resolve` | 接收操作、可选模型、提示词、素材和选项，返回已校验规格及配置版本 |
| `submit` | 接收已解析规格和操作 ID，返回持久 `taskId`。同一授权范围同键同参返回原任务，同键异参报冲突 |
| `getTask`、`listTasks` | 按任务 ID 或列表筛选与游标返回状态、进度、错误和产物引用 |
| `cancel` | 按任务 ID 停止等待或请求远端取消，返回可区分的结果 |
| `openAsset` | 按 `assetId` 鉴权并返回有界流。Web 端点支持 `HEAD`、单段 Range 的 `206` 和不可满足范围的 `416` |

下例是 `resolve` 的单图编辑请求。省略 `modelConfigId` 时选取该操作的默认值。`format` 由适配器映射到上游字段。

```json
{
  "operation": "image.edit",
  "modelConfigId": "image-main",
  "prompt": "将清晨改成蓝调时刻，保留木屋构图",
  "inputs": [{ "role": "source_image", "assetId": "asset_01" }],
  "options": { "format": "png" }
}
```

| 任务阶段 | 持久记录和恢复行为 |
| --- | --- |
| 排队、提交中 | 先持久化请求规格、连接版本、素材引用和提交意图。权限或配置变化后重新预检 |
| 远端运行 | 保存远端 ID，重启后继续退避查询 |
| 提交结果未知 | 提示可能已扣费。自动重发要求供应商明确保证同键同请求幂等，且仍在有效期内 |
| 下载中 | 下载失败时优先取回已有成品 |
| 成功 | 校验并保存产物后返回 `assetId` |
| 失败、过期 | 返回失败阶段及可执行的恢复动作 |
| 取消中、已取消 | 远端确认后显示已取消。取消与完成并发时核对远端终态 |

`JobId` 标识本地运行，媒体 `taskId` 在进程重启后保持稳定，并关联供应商任务 ID。同步生图也可能在上游接收请求、Host 未取得响应时进入提交结果未知状态。本地去重覆盖 DSH 任务，远端扣费仍取决于供应商幂等保证。 [后台任务运行时](docs/subsystems/jobs.zh.md)

Host 校验素材权限、角色、MIME、大小与数量，并限制上游下载目标、重定向和字节数。聊天工具结果与 Session 日志记录任务和产物引用及可重建交互所需的元数据。密钥由 Host 凭据服务持有，媒体字节由产物存储持有，上游临时地址仅供 Host 获取产物。当前 `/api/file` 整体读取且受图片大小限制，视频预览拟由独立的鉴权流式端点提供。预期错误采用 `HarnessError`，包含失败阶段和可执行的恢复动作。 [现有文件端点](packages/api/session-controller/src/media-references.ts#L26)

## 3. 模型设置与聊天

在「设置 → 模型」的 `settings.models.footer` 增加「媒体生成模型」。供应商连接保存协议、站点地址及凭据引用。图片和视频模型关联连接，保存上游 ID、操作能力及参数范围。用户可导入目录或手动录入模型 ID，分别为 `image.generate`、`image.edit`、`video.generate`、`video.from_image` 设置默认模型及参数。表单只显示当前操作支持的尺寸、格式、时长等选项。连接检测走目录等只读请求，凭据只回显配置状态。 [模型设置插槽](packages/client/ui-settings-models/src/client/ModelsSection.tsx#L722)

| 用户消息 | 聊天行为 |
| --- | --- |
| 「画一张海边木屋」 | 调用 `generate_image` 执行文生图 |
| 「把刚才那张图改成夜景」 | 使用 `generate_image` 的编辑模式，引用可唯一确定的产物。存在多图歧义时先澄清 |
| 「把这张图做成 5 秒视频」 | 调用 `generate_video`，核验素材、操作能力和时长 |
| 「有哪些生图 API」或引用一段生成指令 | 文字回复，生成提交数为零 |

通过 Cordis 注册 `generate_image`、`generate_video` 和 `get_media_task`。助手按创作意图决定工具调用，Host 校验模型、素材、参数、数量和并发。提交返回 `taskId`，聊天通过 `tool.call.toolview` 显示排队、进度、失败、预览、下载及支持的取消操作。刷新、重连和回放只读已有记录。产物可在后续消息中通过授权引用复用。 [工具注册与展示](docs/cookbook/adding-a-tool.md)

## 4. 实验性无限画布

启用独立实验插件后，在左侧「代码评审」下显示「无限画布」。代码评审通过 `sidebar.panellist` 以 `order: 20` 注册。画布拟采用 `21` 并注册独立 `main` 页面。验收时同时启用相关导航项，核对两项实际相邻。 [导航注册](packages/experimental/client-ui-forge/src/client/review-page/review-mount.ts#L221)

```text
DSH 导航      节点库      [画布名称] [运行选中] [运行全图] [停止]
  代码评审    提示词              可平移和缩放的画布              检查器
  无限画布    图片素材    文生图 → 单图编辑 → 图生视频 → 预览     运行记录
```

交互借鉴 Dify 的节点编排、LangGraph 的运行状态与恢复、ComfyUI 的类型端口和产物预览。首版提供拖拽、连线、框选、平移缩放、撤销重做和适配视口。窄屏时节点库和检查器可收起。运行状态同时用文字和图标呈现。

| 节点 | 类型端口 |
| --- | --- |
| 提示词 | 输出 `Text` |
| 图片素材 | 输出 `Image`，引用授权上传或生成产物 |
| 文生图 | `Text` → `Image` |
| 单图编辑 | `Text` + `Image` → `Image` |
| 文生视频 | `Text` → `Video` |
| 图生视频 | `Text` + `Image` → `Video` |
| 预览 | 接收一个 `Image` 或 `Video`，支持查看和下载 |

- 按工作区存储带修订号的有向无环图。运行快照固定图修订、模型、参数和已知输入。每个生成节点独立接收提示词。
- Host 校验环路、端口类型、必填输入和素材权限。运行选中节点时展示所需的上游与付费节点，并允许显式复用规格及输入一致的产物。某个节点失败时，独立支路可继续。
- 生成节点记录媒体任务 ID。恢复查询、重取成品和付费重跑提供各自的操作。聊天产物可加入画布，画布产物可作为授权附件用于聊天。
- 画布维护图与节点运行记录，调用共享媒体服务生成素材。现有 `workflow` 负责脚本化 subagent 编排。 [Workflow 文档](packages/workflow/workflow/README.md)

## 5. 实施顺序与验收

| 阶段 | 验收场景 |
| --- | --- |
| 媒体服务与设置 | 在真实 Loader 组合中用模拟供应商验证四项操作、默认配置和显式选型、权限检查、重启恢复、Range 和取消竞态 |
| 聊天 | 生图、编辑、图生视频、播放和下载。刷新与回放零新增提交，模拟未知提交并验证未获幂等保证时停止重发 |
| 实验画布 | 核对导航位置、独立启用、类型连线与环路检查、工作区隔离、支路故障恢复和产物互通 |
| 渠道扩展 | 用目标账号核验多参考、首尾帧、音频、视频编辑、延长、Gemini、Responses 和远端取消，逐项开放已验证能力 |

首个里程碑验收「设置中选择媒体模型 → 聊天生图 → 复用图片产物生视频 → 刷新后继续查看和下载」。实施时添加协议、生命周期和 Session 回放测试，运行 `build:artifacts` 和 `build:check`，并在现有 Web GUI 验证。
