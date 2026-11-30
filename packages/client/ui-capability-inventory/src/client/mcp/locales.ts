/** Owner-only MCP editor copy, merged into the capability inventory dictionaries. */

const en = {
  mcpAdd: 'Add server', mcpEdit: 'Edit server', mcpRemove: 'Remove server', mcpEnable: 'Enable', mcpDisable: 'Disable',
  mcpReveal: 'Show connection settings', mcpSaved: 'MCP settings saved.',
  mcpProtectedField: 'This change affects a protected setting. Edit it in the profile configuration instead.',
  mcpCancel: 'Cancel', mcpSave: 'Save', mcpSaving: 'Saving…', mcpName: 'Server name', mcpUrl: 'Endpoint URL',
  mcpCommand: 'Command', mcpHttpTransport: 'Streamable HTTP', mcpStdioTransport: 'Standard input/output', mcpCwd: 'Working directory (optional)', mcpArgs: 'Arguments (JSON array)',
  mcpEnv: 'Environment variables (JSON object)', mcpHeaders: 'Request headers (JSON object)',
  mcpRemoveConfirm: 'Remove {name} from this profile’s settings?',
  mcpEnableConfirm: 'Enable {name}? This can start a local process or connect to a remote server.',
  mcpDisableConfirm: 'Disable {name}? Its tools will become unavailable.',
  mcpSettingsUnavailable: 'Could not open MCP settings. Close this dialog and try again.',
  mcpSettingsReadOnly: 'This profile’s settings are read-only.',
  mcpSettingsConflict: 'Settings changed while this dialog was open. Reopen it to review the latest settings.',
  mcpSettingsRejected: 'Settings rejected this change. Check the server configuration and try again.',
  mcpSettingsUnknown: 'Could not confirm the change. Close this dialog and refresh the list before trying again.',
  mcpMissingServer: 'This server is no longer in Settings. Close this dialog and refresh the list.',
  mcpInheritedServer: 'This server comes from the profile configuration. You can disable it here or remove it from the profile configuration.',
  mcpBadName: 'Use 1–32 letters (A–Z), digits, hyphens, or underscores for the server name.',
  mcpDuplicateName: 'A server with this name already exists. Choose another name.',
  mcpMissingEndpoint: 'Enter a command or endpoint URL for the selected transport.',
  mcpBadArgs: 'Enter arguments as a JSON array of strings.',
  mcpBadVariables: 'Enter variables or headers as a JSON object with string values.',
  mcpInheritedVariable: 'Inherited variables or headers can be edited here. To remove one, edit the profile configuration.',
}

/** Keys added to the inventory namespace by MCP management. */
export type McpManagementLocaleKey = keyof typeof en

type Dictionary = Record<McpManagementLocaleKey, string>

const zh: Dictionary = {
  mcpAdd: '添加服务器', mcpEdit: '编辑服务器', mcpRemove: '移除服务器', mcpEnable: '启用', mcpDisable: '禁用',
  mcpReveal: '显示连接设置', mcpSaved: 'MCP 设置已保存',
  mcpProtectedField: '此次更改涉及受保护的设置。请在 profile 配置中修改',
  mcpCancel: '取消', mcpSave: '保存', mcpSaving: '正在保存…', mcpName: '服务器名称', mcpUrl: '端点 URL',
  mcpCommand: '命令', mcpHttpTransport: '可流式传输的 HTTP', mcpStdioTransport: '标准输入输出', mcpCwd: '工作目录（可选）', mcpArgs: '参数（JSON 数组）',
  mcpEnv: '环境变量（JSON 对象）', mcpHeaders: '请求头（JSON 对象）',
  mcpRemoveConfirm: '从此 profile 的设置中移除 {name}？',
  mcpEnableConfirm: '启用 {name}？这可能会启动本地进程或连接远程服务器',
  mcpDisableConfirm: '禁用 {name}？它的工具将不可用',
  mcpSettingsUnavailable: '无法打开 MCP 设置。关闭此对话框后重试',
  mcpSettingsReadOnly: '此 profile 的设置为只读',
  mcpSettingsConflict: '打开对话框后，设置已更改。请重新打开以查看最新设置',
  mcpSettingsRejected: '设置拒绝了此次更改。请检查服务器配置后重试',
  mcpSettingsUnknown: '无法确认更改是否成功。请关闭此对话框并刷新列表，再尝试操作',
  mcpMissingServer: '此服务器已不在设置中。请关闭此对话框并刷新列表',
  mcpInheritedServer: '此服务器来自 profile 配置。可以在此禁用，或从 profile 配置中移除',
  mcpBadName: '服务器名称须为 1–32 个英文字母、数字、连字符或下划线',
  mcpDuplicateName: '已有同名服务器，请使用其他名称',
  mcpMissingEndpoint: '请为所选传输方式填写命令或端点 URL',
  mcpBadArgs: '请将参数填写为 JSON 字符串数组',
  mcpBadVariables: '请将环境变量或请求头填写为值为字符串的 JSON 对象',
  mcpInheritedVariable: '可在此修改继承的环境变量或请求头。如需移除，请编辑 profile 配置',
}

/** MCP management dictionaries with English as the fallback copy. */
export const mcpManagementLocales = { en, zh, ja: en, es: en, fr: en, de: en, ru: en, pt: en }
