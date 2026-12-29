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
  const edit = byId('role-bind-dialog');
  let selected = starterRolePrompts[0].id;

  function editBindings(stage, name, triggers, refresh) {
    const form = edit.querySelector('form');
    const save = form.querySelector('button[type="submit"]');
    byId('role-bind-title').textContent = '编辑' + name + '的绑定';
    form.elements.role.value = stage;
    form.elements.stage.value = stageNames[stage];
    const fields = Object.keys(triggers).map(trigger => {
      const binding = bindings.get(stage + '/' + trigger);
      const field = document.createElement('div');
      field.textContent = triggerNames[trigger];
      const choices = document.createElement('preview-choice');
      choices.setAttribute('label', triggerNames[trigger]);
      choices.setAttribute('placeholder', binding.id + ' · 已固定旧版');
      choices.items = [...templates].map(([id, versions]) => [id + '/' + versions.length, id + ' · v' + versions.length]);
      choices.value = binding.id + '/' + binding.version;
      field.append(choices);
      return { binding, choices, field };
    });
    form.querySelector('.role-bindings').replaceChildren(...fields.map(({ field }) => field));
    save.disabled = true;
    form.onchange = () => {
      save.disabled = fields.every(({ binding, choices }) => choices.value === binding.id + '/' + binding.version);
    };
    byId('role-bind-cancel').onclick = () => edit.close();
    form.onsubmit = event => {
      event.preventDefault();
      if (save.disabled) return;
      for (const { binding, choices } of fields) {
        const [id, selectedVersion] = choices.value.split('/');
        binding.id = id;
        binding.version = Number(selectedVersion);
      }
      refresh();
      edit.close();
      byId('roles-feedback').textContent = '已保存' + name + '的绑定';
    };
    edit.showModal();
    fields[0].choices.focus();
  }

  function renderCatalog() {
    byId('role-node-count').textContent = roleNodes.length;
    byId('role-count').textContent = templates.size;
    nodeList.replaceChildren(...roleNodes.map(([stage, name, triggers]) => {
      const node = document.createElement('li');
      node.className = 'role-card role-node';
      const heading = document.createElement('strong');
      heading.textContent = name;
      const code = document.createElement('code');
      code.textContent = stage;
      const summary = document.createElement('div');
      summary.className = 'role-chips';
      const refresh = () => {
        summary.replaceChildren(...Object.keys(triggers).map(trigger => {
          const binding = bindings.get(stage + '/' + trigger);
          const chip = document.createElement('span');
          chip.className = 'role-badge';
          chip.textContent = triggerNames[trigger] + ' · ' + binding.id + ' · v' + binding.version;
          return chip;
        }));
      };
      refresh();
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'catalog-edit';
      button.textContent = '编辑绑定';
      button.setAttribute('aria-label', '编辑' + name + '的绑定');
      button.onclick = () => editBindings(stage, name, triggers, refresh);
      node.append(heading, code, summary, button);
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
    version.items = texts.map((_, index) => [String(index), 'v' + (index + 1)]).reverse();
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
    create.innerHTML = `<form><h2 id="role-edit-dialog-title">新增提示词</h2>
      <label>提示词 ID <input name="id" required pattern="[a-z][a-z0-9\\-]*" maxlength="80"></label>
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
        byId('role-create-error').textContent = templates.has(id) ? '此提示词 ID 已存在' : '请输入提示词';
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
