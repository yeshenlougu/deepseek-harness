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
    .map(([trigger, id]) => [stage + '/' + trigger, [{ id, version: 1 }]])));
  const key = binding => binding.id + '/' + binding.version;
  const label = binding => binding.id + ' · v' + binding.version;
  const current = binding => templates.get(binding.id)?.length === binding.version;
  const { milestoneRole, nodePrompt } = window.pipelinePreview;
  window.pipelinePreview.bindingFor = (stage, trigger) =>
    nodePrompt(stage, trigger) ?? bindings.get(milestoneRole(stage) + '/' + trigger)?.[0];
  window.pipelinePreview.promptFields = ({ id, data }) => {
    const stage = id === 'done' ? data.bindings[0] : id;
    const role = roleNodes.find(([name]) => name === stage);
    if (!role) return [];
    return Object.keys(role[2]).filter(trigger => id !== 'done' || trigger !== 'chat').map(trigger => {
      const all = bindings.get(stage + '/' + trigger);
      const items = [['', '跟随角色默认 · ' + all[0].id], ...all.filter(current).map(entry => [key(entry), label(entry)])];
      const pin = data.promptBindings?.[trigger];
      const value = pin ? key(pin) : '';
      return {
        trigger, items, value, label: triggerNames[trigger] + '提示词',
        stale: pin && !items.some(([id]) => id === value) ? label(pin) + ' · 已固定' : undefined,
        find: value => all.find(entry => key(entry) === value),
      };
    });
  };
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
    const group = form.querySelector('.role-bindings');
    const draft = Object.fromEntries(Object.keys(triggers).map(trigger => [trigger, [...bindings.get(stage + '/' + trigger)]]));
    const original = JSON.stringify(draft);
    const versions = [...templates].map(([id, texts]) => ({ id, version: texts.length }));
    const choice = (title, selected, options, change) => {
      const menu = document.createElement('preview-choice');
      menu.setAttribute('label', title);
      if (selected) menu.setAttribute('placeholder', selected.id + ' · 已固定旧版');
      menu.items = options.map(entry => [key(entry), label(entry)]);
      menu.value = selected ? key(selected) : '';
      menu.onchange = () => change(options.find(entry => key(entry) === menu.value));
      return menu;
    };
    const action = (text, description, click) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      button.setAttribute('aria-label', description);
      button.onclick = click;
      return button;
    };
    function renderGroup(trigger, entries) {
      const section = document.createElement('div');
      const title = triggerNames[trigger];
      const heading = document.createElement('span');
      heading.textContent = title + (entries.length > 1 ? ' · 默认' : '');
      section.append(heading);
      const used = new Set(entries.map(item => item.id));
      const available = versions.filter(item => !used.has(item.id));
      entries.forEach((entry, index) => {
        const row = document.createElement('div');
        row.className = 'role-binding-row';
        const caption = index ? title + '候选 ' + index : heading.textContent;
        const options = versions.filter(item => item.id === entry.id || !used.has(item.id));
        const select = choice(caption, entry, options, next => {
          entries[index] = next;
          render(trigger, index);
        });
        row.append(select);
        if (index === 0) {
          row.append(choice('添加' + title + '绑定', undefined, available, next => {
            entries.push(next);
            render(trigger, entries.length - 1);
          }));
        } else {
          const actions = document.createElement('div');
          actions.className = 'role-actions';
          const promote = action('设为默认', '将 ' + entry.id + ' 设为' + title + '默认', () => {
            [entries[0], entries[index]] = [entry, entries[0]];
            render(trigger, 0);
          });
          promote.disabled = !current(entry);
          actions.append(promote, action('移除', '移除' + title + '候选 ' + entry.id, () => {
            entries.splice(index, 1);
            render(trigger, Math.min(index, entries.length - 1));
          }));
          row.append(actions);
        }
        section.append(row);
      });
      return section;
    }
    function render(trigger, index) {
      group.replaceChildren(...Object.entries(draft).map(([id, entries]) => renderGroup(id, entries)));
      save.disabled = JSON.stringify(draft) === original;
      if (trigger) {
        const section = group.children[Object.keys(draft).indexOf(trigger)];
        section.querySelectorAll('.role-binding-row > preview-choice:first-child')[index].focus();
      }
    }
    render();
    byId('role-bind-cancel').onclick = () => edit.close();
    form.onsubmit = event => {
      event.preventDefault();
      if (save.disabled) return;
      for (const [trigger, entries] of Object.entries(draft)) bindings.set(stage + '/' + trigger, entries);
      refresh();
      edit.close();
      byId('roles-feedback').textContent = '已保存' + name + '的绑定';
    };
    edit.showModal();
    group.querySelector('preview-choice').focus();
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
        summary.replaceChildren(...Object.keys(triggers).flatMap(trigger => {
          const entries = bindings.get(stage + '/' + trigger);
          return entries.map((entry, index) => {
            const chip = document.createElement('span');
            chip.className = 'role-badge';
            const kind = entries.length === 1 ? '' : index ? '候选' : '默认';
            chip.textContent = triggerNames[trigger] + kind + ' · ' + label(entry);
            return chip;
          });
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
