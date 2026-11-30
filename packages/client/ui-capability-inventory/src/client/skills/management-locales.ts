/** Copy for the owner-only skill editor. */

/** Simplified Chinese skill management copy. */
export const skillManagementZh = {
  skillCreate: '新建技能',
  skillEdit: '编辑技能',
  skillRemove: '移除技能',
  skillSave: '保存',
  skillSaving: '正在保存…',
  skillCancel: '取消',
  skillName: '技能名称',
  skillDescription: '技能描述',
  skillInstructions: '技能指令（Markdown）',
  skillRemovePrompt: '移除「{name}」的指令文件？其他资源文件将保留',
  skillInvalid: '请检查技能名称、描述和 YAML 前置元数据；文件不能超过 256 KiB',
  skillNotManaged: '只能管理 DSH 用户目录中的常规技能文件，不能管理链接',
  skillConflict: '技能已更改。关闭并刷新清单后重试',
  skillNameConflict: '该技能名称已被占用。请换一个名称',
  skillCreateLocation: '保存位置：DSH 个人技能目录',
  skillSaved: '技能已保存到 DSH 个人技能目录',
  skillRemoved: '技能指令文件已移除',
  skillOwnerOnly: '只有主机所有者可以管理技能',
  skillIoFailed: '无法访问技能文件。请刷新清单并确认文件状态后重试',
} as const

/** Locale keys consumed by the skill editor. */
export type SkillManagementLocaleKey = keyof typeof skillManagementZh

/** English skill management copy and fallback. */
export const skillManagementEn: Record<SkillManagementLocaleKey, string> = {
  skillCreate: 'New skill',
  skillEdit: 'Edit skill',
  skillRemove: 'Remove skill',
  skillSave: 'Save',
  skillSaving: 'Saving…',
  skillCancel: 'Cancel',
  skillName: 'Skill name',
  skillDescription: 'Skill description',
  skillInstructions: 'Skill instructions (Markdown)',
  skillRemovePrompt: 'Remove the instruction file for {name}? Other resource files will be kept.',
  skillInvalid: 'Check the skill name, description, and YAML frontmatter. The file must be 256 KiB or less.',
  skillNotManaged: 'Only regular files in the DSH user skill directory can be managed. Linked files are not supported.',
  skillConflict: 'The skill changed. Close the editor and refresh before trying again.',
  skillNameConflict: 'That skill name is already in use. Choose another name.',
  skillCreateLocation: 'Save to DSH personal skills',
  skillSaved: 'Skill saved to DSH personal skills.',
  skillRemoved: 'Skill instructions removed.',
  skillOwnerOnly: 'Only the Host owner can manage skills.',
  skillIoFailed: 'Could not access the skill file. Refresh the inventory and check the file before retrying.',
}
