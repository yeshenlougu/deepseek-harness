(() => {
  const roles = [
    ['analyst', '技术分析师', 3, '分析需求的可行性、影响范围、依赖和风险。逐条核对验收标准，列出需要确认的问题。'],
    ['design-chat', '设计交互师', 4, '回应设计问题，提出可行方案，说明各方案的取舍与待确认决策。'],
    ['design-finalize', '设计定稿师', 4, '整理已确认的设计范围、关键决策和验收方法。标记尚未确认的事项。'],
    ['developer', '开发者', 3, '按已确认的设计实现需求，逐项记录验收标准的验证方法与结果。'],
    ['developer-rework', '开发返工', 2, '根据退回原因修正问题，复查受影响的功能并记录验证结果。'],
    ['auto-auditor', '自动审计员', 3, '对照设计与验收标准逐项检查，列出验证证据、缺陷和审计结论。'],
    ['reviewer-chat', '验收快速修复师', 3, '确认验收反馈并处理范围明确的修复，记录已验证和仍需复测的项目。'],
    ['reviewer-finalize', '修改记录定稿师', 2, '汇总验收证据、已处理问题和仍需所有者确认的事项。'],
    ['efficiency-form-filler', '效能任务单填写师', 5, '根据已知资料填写任务单，标记缺失信息，不编造工作量或结果。'],
    ['feedback-triage', '反馈分诊师', 1, [
      '你是工具门户的反馈分诊员。阅读用户反馈，判断类别并撰写可供审核的回复草稿。',
      '对用户使用简洁、礼貌的语言。技术判断放在内部备注里。',
      '',
      '## 输入',
      '',
      '- 反馈标题、描述、工具名称和用户选择的类型。',
      '- 可选：相似反馈和处理状态。',
      '- 不要求用户提供密码、令牌或个人联系方式。',
      '',
      '## 第一步：归类',
      '',
      '在缺陷、功能建议、使用咨询、重复反馈和信息不足中选择一类。',
      '以正文为准。若与用户选择不一致，在内部备注中写出理由。',
      '',
      '## 第二步：撰写回复草稿',
      '',
      '先复述关键问题，再给出已知的处理建议或需要补充的信息。',
      '没有证据时不要承诺修复时间；不代表团队发送回复。',
      '',
      '## 输出',
      '',
      '列出分类、用户回复草稿和可选的内部备注。',
    ].join('\n')],
    ['repo-updater', '仓库更新师', 1, '汇总仓库更新状态和受阻原因。发现未提交修改或活动调用时，提醒所有者先处理。'],
  ];
  const nodes = [
    ['analyst', '技术分析师', true, ['analyst']],
    ['designer', '设计师', false, ['design-chat', 'design-finalize']],
    ['developer', '开发者', true, ['developer']],
    ['developer-rework', '开发返工', true, ['developer-rework']],
    ['auto-auditor', '自动审计员', true, ['auto-auditor']],
    ['reviewer', '人工验收员', false, ['reviewer-chat', 'reviewer-finalize']],
  ];
  const milestones = [
    ['new', '待技术分析', ['analyst']],
    ['analyzed', '待设计', ['designer']],
    ['designed', '待开发', ['developer']],
    ['rework', '开发返工', ['developer-rework']],
    ['developed', '待审计', ['auto-auditor']],
    ['ai-audited', '待验收', ['reviewer']],
    ['done', '已完成', []],
  ];
  const byId = id => document.getElementById(id);
  const roleList = byId('role-list');
  const nodeList = byId('role-nodes');
  const milestoneList = byId('milestone-list');
  const roleDialog = byId('role-edit-dialog');
  const milestoneDialog = byId('milestone-dialog');
  const modelForm = byId('role-model-form');
  const modelFields = byId('role-model-fields');
  const modelEnabled = byId('role-model-enable');
  const modelFeedback = byId('role-model-feedback');
  const promptTitle = byId('role-prompt-title');
  const effectiveButton = byId('role-prompt-effective');
  const globalButton = byId('role-prompt-global');
  const promptText = byId('role-prompt-text');
  const promptSave = byId('role-prompt-save');
  const promptError = byId('role-prompt-error');
  const promptFeedback = byId('role-prompt-feedback');
  const originals = new Map(roles.map(([id, name, , text]) => [id, `# ${name}（${id}）\n\n${text}`]));
  const overrides = new Map();
  const drafts = new Map();
  let selected = 'feedback-triage';
  let showGlobal = false;
  let savedModel = { enabled: false, tiers: new Map() };

  const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const cardTitle = (name, id) => `<span class="role-card-title"><strong>${escape(name)}</strong><code>${escape(id)}</code></span>`;
  const editButton = (id, name, kind) => `<button type="button" class="catalog-edit" data-edit="${escape(id)}" aria-label="编辑${kind}：${escape(name)}">编辑</button>`;
  const bindingChips = (bindings, choices) => bindings.length
    ? bindings.map(id => `<span class="role-badge" title="${escape(id)}">${escape(choices.find(item => item[0] === id)[1])}</span>`).join('')
    : '<span class="muted">未绑定</span>';

  function renderCatalog() {
    byId('role-node-count').textContent = nodes.length;
    byId('role-count').textContent = roles.length;
    nodeList.innerHTML = nodes.map(([id, name, auto, bindings]) => `<li class="role-card role-node">
      ${cardTitle(name, id)}
      <div class="role-chips"><span class="role-badge${auto ? ' role-auto' : ''}">${auto ? '自动运行' : '手动运行'}</span></div>
      <div class="role-chips"><span class="muted">角色：</span>${bindingChips(bindings, roles)}</div>
      ${editButton(id, name, '角色节点')}
    </li>`).join('');
    roleList.innerHTML = roles.map(([id, name, version]) => `<li class="role-summary">
      <button type="button" class="role-card role-picker" data-role-id="${escape(id)}" aria-pressed="false" aria-controls="role-prompt-form">
        ${cardTitle(name, id)}
        <span class="role-chips"><span class="role-badge">v${version}</span><span class="role-badge role-personal" data-personal hidden>个人覆盖</span><span class="role-badge role-auto" data-draft hidden>草稿</span></span>
      </button>
      ${editButton(id, name, '角色')}
    </li>`).join('');
    syncCards();
  }

  function renderMilestones() {
    byId('milestone-count').textContent = milestones.length;
    milestoneList.innerHTML = milestones.map(([id, name, bindings]) => `<li class="milestone-row">
      ${cardTitle(name, id)}
      <div class="role-chips"><span class="muted">角色节点：</span>${bindingChips(bindings, nodes)}</div>
      ${editButton(id, name, '里程碑节点')}
    </li>`).join('');
  }

  const modelInputs = () => [...modelFields.querySelectorAll('input')];
  function syncModelFields() {
    const existing = new Map(modelInputs().map(input => [input.name, input]));
    for (const [id, name] of roles) {
      let input = existing.get(id);
      if (!input) {
        const label = document.createElement('label');
        label.className = 'role-model-entry';
        label.innerHTML = '<span></span><input list="role-model-options" placeholder="默认" maxlength="80" autocomplete="off" spellcheck="false">';
        input = label.lastElementChild;
        input.name = id;
        modelFields.append(label);
      }
      input.previousElementSibling.textContent = name;
    }
  }

  function wireCatalogEditor({ dialog, list, add, items, kind, choices, choiceLabel, feedback, refresh }) {
    const isRole = items === roles;
    const isNode = items === nodes;

    function open(index, trigger) {
      const item = items[index];
      const bindingIds = item && choices ? item[isNode ? 3 : 2] : [];
      const heading = `${item ? '编辑' : '新增'}${kind}`;
      dialog.innerHTML = `
        <h2 id="${dialog.getAttribute('aria-labelledby')}">${heading}</h2>
        <form novalidate>
          <label>名称<input name="label" maxlength="80" required autofocus></label>
          <label>ID<input name="id" maxlength="80" required spellcheck="false" autocomplete="off" ${item ? 'readonly' : 'placeholder="例如：release-review"'}></label>
          ${isRole && !item ? '<label>初始提示词（Markdown）<textarea name="prompt" rows="5" maxlength="16000" required spellcheck="false"></textarea></label>' : ''}
          ${isNode ? '<label class="catalog-checkbox"><input type="checkbox" name="auto">自动运行</label>' : ''}
          ${choices ? `<fieldset class="catalog-bindings"><legend>${choiceLabel}</legend><div class="catalog-choices">${choices.map(([id, name]) => `
            <label class="catalog-checkbox"><input type="checkbox" name="binding" value="${escape(id)}" ${bindingIds.includes(id) ? 'checked' : ''}><span>${escape(name)}<code>${escape(id)}</code></span></label>`).join('')}</div></fieldset>` : ''}
          <p class="role-message role-error" role="alert" id="${dialog.id}-error"></p>
          <div class="role-actions dialog-actions">
            <button type="button" data-cancel>取消</button>
            <button type="submit" class="button primary">保存</button>
          </div>
        </form>`;
      const form = dialog.querySelector('form');
      const nameField = form.elements.namedItem('label');
      const idField = form.elements.namedItem('id');
      const promptField = form.elements.namedItem('prompt');
      const autoField = form.elements.namedItem('auto');
      const error = form.querySelector('[role="alert"]');
      nameField.value = item?.[1] ?? '';
      idField.value = item?.[0] ?? '';
      if (autoField) autoField.checked = item?.[2] ?? false;
      form.querySelector('[data-cancel]').addEventListener('click', () => dialog.close());
      function clearError() {
        const field = form.querySelector('[aria-invalid]');
        field?.removeAttribute('aria-invalid');
        field?.removeAttribute('aria-describedby');
        error.textContent = '';
      }
      function report(field, message) {
        field.setAttribute('aria-invalid', 'true');
        field.setAttribute('aria-describedby', error.id);
        error.textContent = message;
        field.focus();
      }
      form.addEventListener('input', clearError);
      form.addEventListener('submit', event => {
        event.preventDefault();
        clearError();
        const name = nameField.value.trim();
        const id = item ? item[0] : idField.value.trim();
        if (!name || name.length > 80) return report(nameField, '请输入名称，最多 80 字符。');
        if (!/^[a-z][a-z0-9-]{0,79}$/.test(id)) return report(idField, 'ID 须以小写字母开头，只能包含小写字母、数字和连字符，最多 80 字符。');
        if (!item && items.some(entry => entry[0] === id)) return report(idField, `此${kind} ID 已存在，请使用其他 ID。`);
        if (promptField && (!promptField.value.trim() || promptField.value.length > 16000)) return report(promptField, '请输入初始提示词，最多 16,000 字符。');
        if (isRole) {
          if (item) item[1] = name;
          else {
            roles.push([id, name, 1, promptField.value, true]);
            originals.set(id, promptField.value);
            selected = id;
            showGlobal = false;
          }
        } else {
          const bindings = [...form.querySelectorAll('[name="binding"]:checked')].map(input => input.value);
          const updated = isNode ? [id, name, autoField.checked, bindings] : [id, name, bindings];
          if (item) items[index] = updated;
          else items.push(updated);
        }
        dialog.close();
        refresh();
        if (isRole && selected === id) renderPrompt();
        list.querySelector(`[data-edit="${CSS.escape(id)}"]`).focus({ preventScroll: Boolean(item) });
        feedback.textContent = `已${item ? '保存' : '新增'}${kind}「${name}」。`;
      });
      feedback.textContent = '';
      // Keep native dialog restoration pointed at the opener on cancel or Esc.
      trigger.focus({ preventScroll: true });
      dialog.showModal();
    }

    add.addEventListener('click', () => open(-1, add));
    list.addEventListener('click', event => {
      const button = event.target.closest('[data-edit]');
      if (button) open(items.findIndex(([id]) => id === button.dataset.edit), button);
    });
  }

  function effectivePrompt(id) {
    return overrides.get(id) ?? originals.get(id);
  }

  function syncCards() {
    for (const button of roleList.querySelectorAll('[data-role-id]')) {
      const id = button.dataset.roleId;
      button.setAttribute('aria-pressed', String(id === selected));
      button.querySelector('[data-personal]').hidden = !overrides.has(id);
      button.querySelector('[data-draft]').hidden = !drafts.has(id);
    }
  }

  function syncPromptActions() {
    byId('role-prompt-draft').hidden = !drafts.has(selected);
    promptSave.hidden = showGlobal;
    promptSave.disabled = !drafts.has(selected);
  }

  function clearPromptError() {
    promptText.removeAttribute('aria-invalid');
    promptError.textContent = '';
  }

  function renderPrompt() {
    const [, name, , , local] = roles.find(([id]) => id === selected);
    const source = local ? '初始原文' : '全局原文';
    promptTitle.textContent = `${name}（${selected}）`;
    globalButton.textContent = `${source}（只读）`;
    effectiveButton.textContent = overrides.has(selected) ? '有效内容（编辑个人覆盖）' : '有效内容（编辑→创建覆盖）';
    effectiveButton.setAttribute('aria-pressed', String(!showGlobal));
    globalButton.setAttribute('aria-pressed', String(showGlobal));
    const origin = byId('role-prompt-origin');
    origin.textContent = showGlobal ? `正在查看${source}，不能编辑。` : overrides.has(selected)
      ? '当前使用个人覆盖，仅对自己生效。' : `当前使用${source}；保存后将创建个人覆盖，仅对自己生效。`;
    promptText.readOnly = showGlobal;
    promptText.value = showGlobal ? originals.get(selected) : drafts.get(selected) ?? effectivePrompt(selected);
    promptText.scrollTop = 0;
    clearPromptError();
    promptFeedback.textContent = '';
    syncCards();
    syncPromptActions();
  }

  roleList.addEventListener('click', event => {
    const button = event.target.closest('button[data-role-id]');
    if (!button) return;
    if (selected !== button.dataset.roleId || showGlobal) {
      selected = button.dataset.roleId;
      showGlobal = false;
      renderPrompt();
    }
    promptTitle.focus();
  });

  function setPromptMode(global) {
    if (showGlobal === global) return;
    showGlobal = global;
    renderPrompt();
  }
  effectiveButton.addEventListener('click', () => setPromptMode(false));
  globalButton.addEventListener('click', () => setPromptMode(true));
  promptText.addEventListener('input', () => {
    if (showGlobal) return;
    if (promptText.value === effectivePrompt(selected)) drafts.delete(selected);
    else drafts.set(selected, promptText.value);
    clearPromptError();
    promptFeedback.textContent = '';
    syncCards();
    syncPromptActions();
  });
  byId('role-prompt-form').addEventListener('submit', event => {
    event.preventDefault();
    if (showGlobal || !drafts.has(selected)) return;
    const value = drafts.get(selected);
    if (!value.trim() || value.length > promptText.maxLength) {
      promptText.setAttribute('aria-invalid', 'true');
      promptError.textContent = value.trim() ? '提示词最多 16,000 字符。' : '提示词不能为空。';
      promptText.focus();
      return;
    }
    overrides.set(selected, value);
    drafts.delete(selected);
    renderPrompt();
    promptText.focus({ preventScroll: true });
    promptFeedback.textContent = '已保存个人覆盖（当前页面会话）。';
  });

  function syncModelState() {
    modelFields.disabled = !modelEnabled.checked;
    const state = byId('role-model-state');
    state.textContent = modelEnabled.checked ? '分级开启后，未配置档位的角色使用默认模型。' : '开关未开启：所有角色使用默认模型。';
    state.classList.toggle('role-auto-ink', !modelEnabled.checked);
  }
  modelForm.addEventListener('input', () => {
    syncModelState();
    modelFeedback.textContent = '';
  });
  modelForm.addEventListener('submit', event => {
    event.preventDefault();
    const inputs = modelInputs();
    savedModel = { enabled: modelEnabled.checked, tiers: new Map(inputs.map(input => [input.name, input.value.trim()])) };
    for (const input of inputs) input.value = savedModel.tiers.get(input.name);
    modelFeedback.textContent = '已保存模型配置（离线演示）。';
  });
  byId('role-model-reference').addEventListener('click', () => byId('role-model-dialog').showModal());
  byId('roles-refresh').addEventListener('click', () => {
    const modelDirty = modelEnabled.checked !== savedModel.enabled || modelInputs().some(input => input.value !== (savedModel.tiers.get(input.name) ?? ''));
    syncCards();
    syncModelState();
    byId('roles-feedback').textContent = drafts.size || modelDirty ? '已刷新示例配置，未保存的编辑已保留。' : '已刷新示例配置。';
  });

  wireCatalogEditor({
    dialog: roleDialog, list: roleList, add: byId('role-add'), items: roles, kind: '角色', feedback: byId('roles-feedback'),
    refresh() { renderCatalog(); syncModelFields(); },
  });
  wireCatalogEditor({
    dialog: roleDialog, list: nodeList, add: byId('role-node-add'), items: nodes, kind: '角色节点', choices: roles,
    choiceLabel: '包含的角色（可多选）', feedback: byId('roles-feedback'),
    refresh() { renderCatalog(); renderMilestones(); },
  });
  wireCatalogEditor({
    dialog: milestoneDialog, list: milestoneList, add: byId('milestone-add'), items: milestones, kind: '里程碑节点', choices: nodes,
    choiceLabel: '绑定的角色节点（可多选）', feedback: byId('settings-feedback'), refresh: renderMilestones,
  });
  renderCatalog();
  renderMilestones();
  syncModelFields();
  renderPrompt();
  syncModelState();
})();
