(() => {
  const stageNames = {
    analysis: '待技术分析', design: '待设计', development: '待开发',
    rework: '开发返工', audit: '待审计', acceptance: '待验收', done: '已完成',
  };
  const roleNodes = [
    ['analysis', '技术分析师', { run: 'technical-analysis' }],
    ['design', '设计师', { chat: 'design-chat', finalize: 'design-finalize' }],
    ['development', '开发者', { run: 'development' }],
    ['rework', '开发返工', { run: 'rework' }],
    ['audit', '审计员', { run: 'audit' }],
    ['acceptance', '验收员', { chat: 'acceptance-chat', finalize: 'acceptance-finalize' }],
  ];
  const triggerNames = { run: '执行', chat: '讨论', finalize: '定稿' };
  const { starterRolePrompts } = window.pipelinePreview;
  const templates = new Map(starterRolePrompts.map(({ id, prompt }) => [id, [prompt]]));
  const bindings = new Map(roleNodes.flatMap(([stage, , triggers]) => Object.entries(triggers)
    .map(([trigger, id]) => [`${stage}/${trigger}`, { id, version: 1 }])));
  window.pipelinePreview.bindingFor = (stage, trigger) => bindings.get(`${stage}/${trigger}`);
  const byId = id => document.getElementById(id);
  const nodeList = byId('role-nodes');
  const roleList = byId('role-list');
  const version = byId('role-version');
  const prompt = byId('role-prompt-text');
  const feedback = byId('role-prompt-feedback');
  const create = byId('role-edit-dialog');
  let selected = starterRolePrompts[0].id;

  function renderCatalog() {
    byId('role-node-count').textContent = roleNodes.length;
    byId('role-count').textContent = templates.size;
    nodeList.replaceChildren(...roleNodes.map(([stage, name, triggers]) => {
      const node = document.createElement('li');
      node.className = 'role-card role-node';
      const heading = document.createElement('strong');
      heading.textContent = name;
      node.append(heading);
      for (const trigger of Object.keys(triggers)) {
        const key = `${stage}/${trigger}`;
        const label = document.createElement('label');
        label.textContent = triggerNames[trigger];
        const binding = bindings.get(key);
        const choices = document.createElement('select');
        choices.setAttribute('aria-label', `${name} · ${triggerNames[trigger]}`);
        for (const [id, versions] of templates) {
          choices.add(new Option(`${id} · v${versions.length}`, `${id}/${versions.length}`));
        }
        if (binding.version !== templates.get(binding.id).length) {
          const pinned = new Option(`${binding.id} · 已固定旧版`, '');
          pinned.hidden = pinned.disabled = true;
          choices.add(pinned);
          choices.value = '';
        } else choices.value = `${binding.id}/${binding.version}`;
        const save = document.createElement('button');
        save.type = 'button';
        save.textContent = '保存绑定';
        save.disabled = true;
        choices.onchange = () => { save.disabled = choices.value === `${binding.id}/${binding.version}`; };
        save.onclick = () => {
          const [id, selectedVersion] = choices.value.split('/');
          binding.id = id;
          binding.version = Number(selectedVersion);
          save.disabled = true;
          byId('roles-feedback').textContent = `已保存${name}的${triggerNames[trigger]}绑定`;
        };
        label.append(choices);
        const row = document.createElement('div');
        row.className = 'controls';
        row.append(label, save);
        node.append(row);
      }
      return node;
    }));
    roleList.replaceChildren(...[...templates].map(([id, versions]) => {
      const item = document.createElement('li');
      item.className = 'role-card role-summary';
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = `${id} · v${versions.length}`;
      button.setAttribute('aria-pressed', String(id === selected));
      button.onclick = () => {
        selected = id;
        renderCatalog();
        renderPrompt();
        byId('role-prompt-title').focus();
      };
      item.append(button);
      return item;
    }));
  }

  function renderPrompt() {
    const texts = templates.get(selected);
    byId('role-prompt-title').textContent = selected;
    version.replaceChildren(...texts.map((_, index) => new Option(`v${index + 1}`, String(index))));
    version.value = String(texts.length - 1);
    prompt.value = texts.at(-1);
    feedback.textContent = '';
  }

  version.onchange = () => { prompt.value = templates.get(selected)[Number(version.value)]; };
  byId('role-prompt-form').onsubmit = event => {
    event.preventDefault();
    const text = prompt.value.trim();
    if (!text) return;
    const versions = templates.get(selected);
    versions.push(text);
    renderCatalog();
    renderPrompt();
    feedback.textContent = `已保存 v${versions.length}，当前触发项保留所选版本`;
  };
  byId('role-add').onclick = () => {
    create.innerHTML = `<form><h2 id="role-edit-dialog-title">新增角色</h2>
      <label>角色 ID <input name="id" required pattern="[a-z][a-z0-9\\-]*" maxlength="80"></label>
      <label>提示词 <textarea name="prompt" required maxlength="16000" rows="7"></textarea></label>
      <p id="role-create-error" role="alert"></p>
      <div class="controls"><button type="button" id="role-create-close">取消</button><button type="submit">创建</button></div></form>`;
    byId('role-create-close').onclick = () => create.close();
    create.querySelector('form').onsubmit = event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      const id = values.get('id').trim();
      const text = values.get('prompt').trim();
      if (templates.has(id) || !text) {
        byId('role-create-error').textContent = templates.has(id) ? '此角色 ID 已存在' : '请输入提示词';
        return;
      }
      templates.set(id, [text]);
      selected = id;
      create.close();
      renderCatalog();
      renderPrompt();
    };
    create.showModal();
  };
  byId('roles-refresh').onclick = () => {
    renderCatalog();
    byId('roles-feedback').textContent = '已刷新示例配置';
  };
  window.mountPipelineWorkflow(stageNames, roleNodes);
  renderCatalog();
  renderPrompt();
})();
