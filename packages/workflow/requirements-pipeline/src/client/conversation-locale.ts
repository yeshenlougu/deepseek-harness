/** Copy for the DSH Session controls and archive panel. */
export const conversationZh = {
  pipelineAdopt: '沿用上一场讨论的草稿', pipelineDraftSource: '查看上一场讨论的草稿',
  pipelineChanged: '分支或提交已变更。恢复原检出状态，或结束讨论并重新打开。', pipelineInterrupted: '上一轮讨论被中断，请重新提交。',
  pipelineBind: '保存仓库后将结束当前无仓库的讨论。新讨论中可以选择沿用草稿。', pipelineAttest: '确认已复核以下标准及定档内容。',
  pipelineProgress: '需求进度', pipelineSessionStage: '会话节点：{stage}', pipelineClosed: '会话已结束 · 只读',
  pipelineAutoInput: 'AI 执行会话 · 只读', pipelinePreviewDesign: '预览设计', pipelinePreviewAcceptance: '预览验收',
  pipelinePreviewArchive: '预览定档', pipelineDraft: '草稿', pipelineArchived: '已定档', pipelineNoDraft: '此节点尚无草稿',
  pipelineMakeDraft: '生成草稿', pipelineSaveDraft: '保存草稿', pipelineEnd: '结束讨论', pipelineEndTitle: '结束这次讨论？',
  pipelineEndDescription: '会话将变为只读，需求留在当前节点。可以从需求卡片发起新会话。',
  pipelineReviewFinalize: '定稿', pipelineFinalize: '确认定稿', pipelineFinalizeTitle: '确认定稿并推进？',
  pipelineFinalizeDescription: '将当前草稿保存为正式定档，关闭会话，并流转到「{stage}」。',
  pipelineFinalizeNext: '定稿后进入「{stage}」', pipelineFinalizeIncomplete: '每份节点文件都需要保存草稿',
  pipelineFinalizeReturn: '定档并退回返工', pipelineReturnReason: '返工原因', pipelineShowCard: '返回需求看板',
  pipelineHistory: '当前节点历史对话', pipelineHistoryEarlier: '同节点早期轮次', pipelineHistoryExecution: 'AI 执行',
  pipelineHistoryDiscussion: '人工讨论', pipelineHistoryOpen: '查看会话', pipelineHistoryLabel: '{kind} · {status} · {date}',
  pipelineNewAcceptance: '新建验收会话', pipelineOpenAcceptance: '打开验收会话',
} as const

/** English localization for the same controls. */
export const conversationEn: Record<keyof typeof conversationZh, string> = {
  pipelineAdopt: 'Use previous drafts', pipelineDraftSource: 'Preview previous drafts',
  pipelineChanged: 'The branch or commit changed. Restore the checkout or end this discussion and open a new one.',
  pipelineInterrupted: 'The last turn was interrupted. Submit it again.',
  pipelineBind: 'Saving ends this repository-free discussion. You can reuse its drafts in the new discussion.',
  pipelineAttest: 'Confirm that you reviewed the following criteria and archived content.',
  pipelineProgress: 'Requirement progress', pipelineSessionStage: 'Session stage: {stage}', pipelineClosed: 'Session ended · Read only',
  pipelineAutoInput: 'AI execution session · Read only', pipelinePreviewDesign: 'Preview design', pipelinePreviewAcceptance: 'Preview acceptance',
  pipelinePreviewArchive: 'Preview archive', pipelineDraft: 'Draft', pipelineArchived: 'Archived', pipelineNoDraft: 'No draft for this node yet',
  pipelineMakeDraft: 'Generate draft', pipelineSaveDraft: 'Save draft', pipelineEnd: 'End discussion', pipelineEndTitle: 'End this discussion?',
  pipelineEndDescription: 'The session becomes read only. The requirement stays at this stage. Start another session from the requirement card.',
  pipelineReviewFinalize: 'Finalize', pipelineFinalize: 'Confirm archive', pipelineFinalizeTitle: 'Archive and advance?',
  pipelineFinalizeDescription: 'Save the drafts as the official archive, close the session, and move the requirement to {stage}.',
  pipelineFinalizeNext: 'After archiving: {stage}', pipelineFinalizeIncomplete: 'Save a draft for each document first.',
  pipelineFinalizeReturn: 'Archive and return for rework', pipelineReturnReason: 'Reason for rework', pipelineShowCard: 'Return to requirements board',
  pipelineHistory: 'Current node conversations', pipelineHistoryEarlier: 'Earlier visits to this node', pipelineHistoryExecution: 'AI execution',
  pipelineHistoryDiscussion: 'Discussion', pipelineHistoryOpen: 'View session', pipelineHistoryLabel: '{kind} · {status} · {date}',
  pipelineNewAcceptance: 'Create acceptance session', pipelineOpenAcceptance: 'Open acceptance session',
}
