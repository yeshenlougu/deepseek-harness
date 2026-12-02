/** Namespace for requirements pipeline UI messages. */
export const NS = 'requirementsPipeline'
/** Simplified Chinese messages and canonical translation keys. */
export const zh = {
  board: '需求看板', roles: '角色与模板', repositories: '仓库管理', dashboard: '仪表盘', panel: '需求管道',
  analysis: '技术分析', design: '设计', development: '开发', audit: '审计', acceptance: '验收', done: '已完成', rework: '开发返工',
  title: '需求标题', description: '需求说明', repository: '主仓库', create: '新建需求', empty: '暂无需求',
  select: '请选择', loading: '正在读取需求管道…', failed: '操作失败，请检查当前状态后重试',
  subtask: '子任务', criterion: '验收标准', add: '添加子任务', block: '阻塞', unblock: '解除阻塞', reason: '原因', back: '退回返工', confirm: '确认并推进',
  chat: '讨论', finalize: '定稿', run: '执行', input: '本轮补充说明', retry: '重试', history: '调用记录',
  running: '执行中', success: '成功', blocked: '已阻塞', interrupted: '已中断',
  path: '宿主机目录绝对路径', scan: '扫描仓库', register: '注册', inspect: '查看状态', fetch: '获取远端更新', update: '快进更新', switch: '切换本地分支',
  noUpstream: '未配置上游', clean: '工作树干净', divergence: '领先 {ahead} / 落后 {behind}', noScan: '未发现可注册的仓库',
  template: '角色函数 ID', prompt: '提示词', saveVersion: '保存新版本', bind: '保存绑定', versions: '历史版本',
  noRuns: '暂无调用记录', noRepositories: '请先在仓库管理中注册仓库。',
  requirements: '需求列表', requirementCount: '{active} 条未完成 · {completed} 条已完成', emptyHint: '新建需求后，可在这里跟踪里程碑。',
  milestones: '里程碑', milestoneCount: '{completed} / {total} 已完成', completion: '完成',
  complete: '已完成', pending: '未开始', current: '当前阶段', optional: '按需触发', inProgress: '进行中',
  awaitingConfirmation: '待确认', runFailed: '执行失败', manualGate: '人工确认',
  automationFor: '{stage}自动执行并推进', autoOn: '自动执行并推进', autoOff: '手动执行',
  criteria: '子任务与验收标准', criteriaRequired: '添加子任务和验收标准后才能执行。', milestoneActions: '阻塞与返工',
} as const
/** Message keys shared by the supported locales. */
export type Key = keyof typeof zh
/** English messages for every requirements pipeline key. */
export const en: Record<Key, string> = {
  board: 'Requirements board', roles: 'Roles and templates', repositories: 'Repositories', dashboard: 'Dashboard', panel: 'Requirements pipeline',
  analysis: 'Technical analysis', design: 'Design', development: 'Development', audit: 'Audit', acceptance: 'Acceptance', done: 'Done', rework: 'Development rework',
  title: 'Requirement title', description: 'Description', repository: 'Primary repository', create: 'New requirement', empty: 'No requirements',
  select: 'Select an option', loading: 'Loading the requirements pipeline…', failed: 'The operation failed. Check the current state and try again.',
  subtask: 'Subtask', criterion: 'Acceptance criterion', add: 'Add subtask', block: 'Block', unblock: 'Unblock', reason: 'Reason', back: 'Return for rework', confirm: 'Confirm and advance',
  chat: 'Discuss', finalize: 'Finalize', run: 'Run', input: 'Additional instructions', retry: 'Retry', history: 'Invocation history',
  running: 'Running', success: 'Succeeded', blocked: 'Blocked', interrupted: 'Interrupted',
  path: 'Absolute path on the host', scan: 'Scan for repositories', register: 'Register', inspect: 'Check status', fetch: 'Fetch updates', update: 'Fast-forward', switch: 'Switch local branch',
  noUpstream: 'No upstream configured', clean: 'Clean working tree', divergence: '{ahead} ahead / {behind} behind', noScan: 'No unregistered repositories found',
  template: 'Role function ID', prompt: 'Prompt', saveVersion: 'Save new version', bind: 'Save binding', versions: 'Version history',
  noRuns: 'No invocations yet', noRepositories: 'Register a repository first.',
  requirements: 'Requirements', requirementCount: '{active} open · {completed} completed', emptyHint: 'Create a requirement to track its milestones here.',
  milestones: 'Milestones', milestoneCount: '{completed} of {total} complete', completion: 'Completion',
  complete: 'Completed', pending: 'Not started', current: 'Current milestone', optional: 'As needed', inProgress: 'In progress',
  awaitingConfirmation: 'Awaiting confirmation', runFailed: 'Run failed', manualGate: 'Manual confirmation',
  automationFor: 'Run and advance {stage} automatically', autoOn: 'Automatic run and advance', autoOff: 'Manual run',
  criteria: 'Subtasks and acceptance criteria', criteriaRequired: 'Add a subtask and acceptance criterion before running a role.', milestoneActions: 'Blocking and rework',
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { requirementsPipeline: Key }
}
