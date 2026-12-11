/** Typed labels for media task cards. */
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'

/** Registered locale namespace. */
export const MEDIA_NS = 'media-generation'

const en = {
  'tool.generate_image': 'Generate image',
  'tool.generate_video': 'Generate video',
  'tool.get_media_task': 'Check media task',
  'task.working': 'Running tool',
  'task.queued': 'Queued',
  'task.submitting': 'Submitting',
  'task.submission_unknown': 'Submission not confirmed',
  'task.remote_running': 'Generating',
  'task.fetching': 'Downloading result',
  'task.succeeded': 'Ready',
  'task.failed': 'Failed',
  'task.cancelling': 'Cancellation pending',
  'task.cancelled': 'Cancelled',
  'task.toolFailed': 'Tool call failed',
  'task.saved': 'Last known status: {status}',
  'task.noReceipt': 'No media task was recorded for this call.',
  'task.noWorkspace': 'Live status requires access to this chat’s workspace.',
  'task.denied': 'This task is not available in this workspace.',
  'task.unavailable': 'Could not check the latest status.',
  'task.unknownBilling': 'The provider may have accepted and charged for this request. Check the provider before trying again.',
  'task.checkProvider': 'Check the provider for the outcome of this task.',
  'task.retryFetch': 'Retry download',
  'task.reviewConfig': 'Review the media generation configuration before making another request.',
  'task.failureStage': 'Failed at: {stage}',
  'task.cancel': 'Cancel queued task',
  'task.cannotCancel': 'The task could not be cancelled in its current state.',
  'task.actionUnknown': 'Could not confirm the action. Check the current status before trying again.',
  'task.refresh': 'Check status',
  'task.inspect': 'Inspect tool call',
  'task.asset': 'Generated output {number}',
  'task.download': 'Download',
  'task.downloadLabel': 'Download output {number}',
  'task.previewFailed': 'This preview could not be loaded.',
}

type MediaKey = keyof typeof en

const zh: Record<MediaKey, string> = {
  'tool.generate_image': '生成图片',
  'tool.generate_video': '生成视频',
  'tool.get_media_task': '查看媒体任务',
  'task.working': '工具执行中',
  'task.queued': '排队中',
  'task.submitting': '提交中',
  'task.submission_unknown': '未能确认提交',
  'task.remote_running': '生成中',
  'task.fetching': '正在下载结果',
  'task.succeeded': '已完成',
  'task.failed': '失败',
  'task.cancelling': '等待取消确认',
  'task.cancelled': '已取消',
  'task.toolFailed': '工具调用失败',
  'task.saved': '最后已知状态：{status}',
  'task.noReceipt': '此调用没有记录媒体任务',
  'task.noWorkspace': '需要访问此对话所属工作区才能查看最新状态',
  'task.denied': '无法在此工作区访问该任务',
  'task.unavailable': '未能查询最新状态',
  'task.unknownBilling': '供应商可能已接收请求并扣费。请先向供应商核对，再决定是否重试',
  'task.checkProvider': '请向供应商核对任务结果',
  'task.retryFetch': '重试下载',
  'task.reviewConfig': '请先检查媒体生成配置，再发起新请求',
  'task.failureStage': '失败阶段：{stage}',
  'task.cancel': '取消排队任务',
  'task.cannotCancel': '当前状态下无法取消此任务',
  'task.actionUnknown': '未能确认操作结果。请先查看最新状态，再决定是否重试',
  'task.refresh': '查询状态',
  'task.inspect': '检查工具调用',
  'task.asset': '生成结果 {number}',
  'task.download': '下载',
  'task.downloadLabel': '下载结果 {number}',
  'task.previewFailed': '无法加载此预览',
}

/** Translations with matching keys; other languages fall back to English. */
export const mediaDictionaries = { en, zh }

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Media task cards. */
    'media-generation': MediaKey
  }
}
