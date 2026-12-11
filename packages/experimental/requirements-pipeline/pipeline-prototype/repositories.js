const repositoryRegistry = (() => {
  const page = document.getElementById('view-repositories');
  const rows = document.getElementById('repo-rows');
  const count = document.getElementById('repo-count');
  const selectAll = document.getElementById('repo-select-all');
  const batch = document.getElementById('repo-batch');
  const feedback = document.getElementById('repo-feedback');
  const dialog = document.getElementById('repo-dialog');
  const form = document.getElementById('repo-form');
  const title = document.getElementById('repo-dialog-title');
  const body = document.getElementById('repo-dialog-body');
  const confirm = document.getElementById('repo-confirm');
  const cancel = document.getElementById('repo-cancel');
  const selected = new Set();
  const history = [];
  const mockRoot = 'D:\\workspace\\examples';
  const isAbsolute = path => /^(?:[a-z]:[\\/]|\/|\\\\)/i.test(path);
  const normalize = path => path.trim().replaceAll('/', '\\').replace(/\\+(?=.)/g, '\\').replace(/\\+$/, '').toLowerCase();
  const repo = (name, path, branch = 'main', extra = {}) => ({
    name, path, branch, branches: [branch], changes: [], stashes: [], ahead: 0, behind: 0, ...extra,
  });
  const list = [
    repo('service-api', 'D:\\workspace\\service-api', 'feature/batch-query', {
      branches: ['feature/batch-query', 'main', 'release/1.8'], occupied: true,
    }),
    repo('workbench-web', 'D:\\workspace\\workbench-web', 'main', {
      branches: ['main', 'dev', 'feature/customer-tags', 'release/2.1', 'release/2.0', 'release/1.9', 'release/1.8', 'fix/board-tab-navigation', 'fix/mobile-dialog-scroll', 'feature/repository-registration-and-branch-selection', 'feature/dashboard-filters', 'feature/task-search'],
      behind: 2,
    }),
    repo('offline-worker', 'D:\\workspace\\offline-worker', 'fix/sync-log', {
      branches: ['fix/sync-log', 'main', 'dev', 'release/1.8'], ahead: 1,
      changes: [
        { file: '.gitignore', added: 2, removed: 1 },
        { file: 'src/sync/log.ts', added: 85, removed: 3 },
        { file: 'src/sync/handlers/handle-repository-synchronization-completed-event.ts', added: 32, removed: 4 },
        { file: 'tests/sync-log.test.ts', untracked: true },
      ],
    }),
  ];
  const samples = ['demo-api', 'demo-web'].map(name => repo(name, `${mockRoot}\\${name}`));
  const escape = text => text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const state = entry => entry.changes.length ? ['dirty', '有修改'] : entry.occupied ? ['busy', '审计中'] : ['clean', '干净'];
  const comparison = entry => entry.checked ? `领先 ${entry.ahead} · 落后 ${entry.behind}` : '未检查';
  const rowAction = (label, action, className = '') => `<button type="button" class="link-button ${className}" data-repo-action="${action}">${label}</button>`;
  const mobileLabel = label => `<span class="repo-mobile-label" aria-hidden="true">${label}</span>`;
  let submit;
  let opener;
  let openerEntry;

  function renderSelection() {
    selectAll.checked = list.length > 0 && selected.size === list.length;
    selectAll.indeterminate = selected.size > 0 && selected.size < list.length;
    selectAll.disabled = list.length === 0;
    batch.disabled = selected.size === 0;
  }

  function render() {
    count.textContent = `已登记 ${list.length} 个仓库`;
    rows.innerHTML = list.map((entry, index) => {
      const [tone, label] = state(entry);
      return `<tr role="row" data-repo-index="${index}">
        <td role="cell"><input type="checkbox" class="repo-select" aria-label="选中 ${escape(entry.name)}"${selected.has(entry) ? ' checked' : ''}></td>
        <td role="cell"><div class="repo-identity"><strong>${escape(entry.name)}</strong><code class="muted">${escape(entry.path)}</code></div></td>
        <td role="cell">${mobileLabel('分支')}<code>${escape(entry.branch)}</code></td>
        <td role="cell">${mobileLabel('状态')}<span class="repo-state" data-tone="${tone}">${label}</span></td>
        <td role="cell" class="muted">${mobileLabel('远端对比')}${comparison(entry)}</td>
        <td role="cell" class="muted">${mobileLabel('最近提交')}${entry.commit ?? '—'}</td>
        <td role="cell"><div class="repo-row-actions" role="group" aria-label="${escape(entry.name)} 操作">
          ${rowAction('更新', 'update', 'main-action')}${rowAction('详情', 'detail')}${rowAction('切分支', 'switch')}<button type="button" disabled title="Host 暂不支持移除仓库">移除</button>
        </div></td>
      </tr>`;
    }).join('') || '<tr role="row"><td role="cell" colspan="7" class="repo-empty">暂无已登记仓库</td></tr>';
    renderSelection();
  }

  function report(text) {
    feedback.hidden = false;
    feedback.textContent = text;
  }

  function show(heading, content, { label = '', onSubmit, cancelLabel = '取消', layout = '' } = {}) {
    dialog.dataset.layout = layout;
    title.textContent = heading;
    body.innerHTML = content;
    cancel.textContent = cancelLabel;
    cancel.hidden = layout === 'detail';
    confirm.textContent = label;
    confirm.hidden = !label;
    confirm.disabled = false;
    submit = onSubmit;
    body.scrollTop = 0;
    dialog.scrollTop = 0;
    dialog.showModal();
  }

  function finish(text) {
    history.unshift(text);
    dialog.close();
    render();
    report(text);
  }

  function addLocal() {
    let candidates = [];
    show('添加本地仓库', `<div class="repo-directory-form">
      <label for="repo-directory">本地目录</label>
      <input id="repo-directory" name="directory" maxlength="4096" placeholder="例如 /Users/you/work/my-repo" aria-describedby="repo-directory-hint">
      <button type="button" data-repo-action="browse">浏览...</button>
      <button type="button" id="repo-scan" data-repo-action="scan">扫描</button>
      <p id="repo-directory-hint" class="muted repo-directory-hint">选中的目录本身是 Git 仓库就直接添加。是父目录则列出其下的 Git 仓库供勾选。</p>
    </div><div class="repo-scan-results" id="repo-scan-results" role="region" aria-label="扫描结果" hidden></div>`, {
      onSubmit: values => {
        if (confirm.hidden) {
          scan();
          return;
        }
        const entries = values.getAll('candidate').map(index => candidates[Number(index)]);
        if (!entries.length) return;
        list.push(...entries);
        finish(`已添加 ${entries.length} 个示例仓库`);
      },
    });
    const input = document.getElementById('repo-directory');
    const results = document.getElementById('repo-scan-results');
    const setResults = html => {
      results.hidden = !html;
      results.innerHTML = html;
      confirm.hidden = true;
      confirm.disabled = false;
    };

    function scan() {
      const raw = input.value.trim();
      if (!isAbsolute(raw)) {
        setResults('<p class="repo-error" role="alert">请输入本地目录的绝对路径。</p>');
        return;
      }
      const path = normalize(raw);
      if (list.some(entry => normalize(entry.path) === path)) {
        setResults('<p role="status">该仓库已登记。</p>');
        return;
      }
      candidates = samples.filter(sample => (path === normalize(mockRoot) || path === normalize(sample.path)) && !list.some(entry => entry.name.toLowerCase() === sample.name.toLowerCase() || normalize(entry.path) === normalize(sample.path)));
      if (path !== normalize(mockRoot) && candidates.length === 1) {
        list.push(candidates[0]);
        finish('已添加 1 个示例仓库');
        return;
      }
      if (!candidates.length) {
        setResults('<p role="status">未发现可注册的示例仓库。可点击「浏览...」体验示例目录。</p>');
        return;
      }
      setResults(`<p role="status">找到 ${candidates.length} 个可登记的示例仓库</p><fieldset><legend>选择要添加的仓库</legend>${candidates.map((entry, index) => `<label><input type="checkbox" name="candidate" value="${index}"><span><strong>${escape(entry.name)}</strong><br><code class="muted">${escape(entry.path)}</code></span></label>`).join('')}</fieldset>`);
      confirm.textContent = '添加所选';
      confirm.hidden = false;
      confirm.disabled = true;
      results.querySelector('fieldset').addEventListener('change', () => {
        confirm.disabled = !results.querySelector('input:checked');
      });
    }

    input.addEventListener('input', () => setResults(''));
    document.getElementById('repo-scan').addEventListener('click', scan);
    body.querySelector('[data-repo-action="browse"]').addEventListener('click', () => {
      input.value = mockRoot;
      setResults('<p role="status">已填入示例目录。点击「扫描」查看可添加的仓库。</p>');
    });
  }

  const blockReason = entry => entry.occupied ? '有活动调用' : entry.changes.length ? '工作树有修改' : '';
  function update(entries) {
    const blocked = entries.map(entry => [entry, blockReason(entry)]).filter(([, reason]) => reason);
    const ready = entries.filter(entry => !blockReason(entry));
    const details = blocked.map(([entry, reason]) => `<li>${escape(entry.name)}：${reason}</li>`).join('');
    show(entries.length === 1 ? `更新 ${entries[0].name}` : '批量更新',
      `<p>${ready.length ? `将模拟快进更新 ${ready.length} 个仓库。` : '没有可更新的仓库。'}</p>${details ? `<p>以下仓库暂不能更新</p><ul>${details}</ul>` : ''}`, {
        label: ready.length ? '确认更新' : '', cancelLabel: ready.length ? '取消' : '关闭',
        onSubmit: () => {
          for (const entry of ready) {
            entry.checked = true;
            if (entry.behind) entry.commit = '示例提交 · 快进更新';
            entry.behind = 0;
          }
          finish(`已模拟更新 ${ready.length} 个仓库${blocked.length ? `，跳过 ${blocked.length} 个` : ''}`);
        },
      });
  }

  function detail(entry) {
    const added = entry.changes.reduce((sum, change) => sum + (change.added ?? 0), 0);
    const removed = entry.changes.reduce((sum, change) => sum + (change.removed ?? 0), 0);
    show(entry.name, `<div class="repo-detail-toolbar">
      ${entry.changes.length ? '<button type="button" class="link-button" disabled title="Host 暂不支持放弃工作树修改">放弃本地修改</button>' : ''}
    </div>
    <section class="repo-detail-section"><h3>最近提交</h3>
      <p class="muted">${entry.commit ? escape(entry.commit) : '无提交记录'}</p>
    </section>
    <section class="repo-detail-section"><h3>本地改动 ${entry.changes.length ? `<span class="muted">+${added} / −${removed}</span>` : ''}</h3>
      ${entry.changes.length ? `<ul class="repo-file-list">${entry.changes.map(change => `<li>
        <code class="muted">${escape(change.file)}</code>
        <span class="${change.untracked ? 'repo-untracked' : 'muted'}">${change.untracked ? '未跟踪' : `+${change.added} / −${change.removed}`}</span>
      </li>`).join('')}</ul>` : '<p class="muted">无本地改动</p>'}
    </section>
    <section class="repo-detail-section"><h3>Stash（${entry.stashes.length}）</h3>
      ${entry.stashes.length ? `<ul class="repo-detail-items">${entry.stashes.map(stash => `<li>${escape(stash)}</li>`).join('')}</ul>` : '<p class="muted">无 stash 记录</p>'}
    </section>
    <details class="repo-detail-section"><summary>仓库信息</summary><dl class="secondary-meta">
      <div><dt>本地目录</dt><dd><code>${escape(entry.path)}</code></dd></div>
      <div><dt>当前分支</dt><dd><code>${escape(entry.branch)}</code></dd></div>
      <div><dt>上游</dt><dd><code>origin/${escape(entry.branch)}</code></dd></div>
      <div><dt>远端对比</dt><dd>${comparison(entry)}</dd></div>
      ${entry.shallow ? '<div><dt>克隆方式</dt><dd>浅克隆（深度 1）</dd></div>' : ''}
    </dl></details>`, { layout: 'detail' });

  }

  function switchBranch(entry) {
    const reason = blockReason(entry);
    const hasAlternative = entry.branches.some(branch => branch !== entry.branch);
    show(`切换分支 — ${entry.name}`, `${reason ? `<p class="repo-branch-notice" role="status">${reason}，暂不能切换分支。</p>` : !hasAlternative ? '<p class="repo-branch-notice muted">无其他本地分支。</p>' : ''}
    <div class="repo-branch-list" role="radiogroup" aria-label="本地分支" tabindex="0">
      ${entry.branches.map(branch => {
        const current = branch === entry.branch;
        return `<label class="repo-branch-option">
          <input type="radio" name="branch" value="${escape(branch)}"${current || reason ? ' disabled' : ''}>
          <code>${escape(branch)}</code>${current ? '<span class="repo-current-branch">当前</span>' : ''}
        </label>`;
      }).join('')}
    </div>`, {
      label: '切换', layout: 'branch', onSubmit: values => {
        const branch = values.get('branch');
        if (reason || !branch || branch === entry.branch || !entry.branches.includes(branch)) return;
        entry.branch = branch;
        Object.assign(entry, { checked: false, ahead: 0, behind: 0, commit: undefined });
        finish(`已模拟切换 ${entry.name} 至 ${entry.branch}`);
      },
    });
    confirm.disabled = true;
    body.querySelector('.repo-branch-list').addEventListener('change', () => {
      confirm.disabled = !body.querySelector('input[name="branch"]:checked');
    });
  }

  const actions = {
    add: addLocal,
    close: () => dialog.close(),
    history: () => show('操作记录', history.length ? `<ol class="repo-detail-items">${history.map(item => `<li>${escape(item)}</li>`).join('')}</ol>` : '<p>暂无操作记录。</p>', { cancelLabel: '关闭' }),
    check: () => {
      const entries = list.filter(entry => !entry.occupied);
      for (const entry of entries) entry.checked = true;
      const text = `已模拟检查 ${entries.length} 个仓库${entries.length < list.length ? `，跳过 ${list.length - entries.length} 个占用中的仓库` : ''}`;
      history.unshift(text);
      render();
      report(text);
    },
    batch: () => update([...selected]),
    update: entry => update([entry]),
    detail,
    switch: switchBranch,
  };

  page.addEventListener('click', event => {
    const trigger = event.target.closest('[data-repo-action]');
    if (!trigger) return;
    const action = actions[trigger.dataset.repoAction];
    if (!action) return;
    const row = trigger.closest('[data-repo-index]');
    const entry = row ? list[Number(row.dataset.repoIndex)] : undefined;
    if (!dialog.open) {
      opener = trigger;
      openerEntry = entry;
    }
    action(entry);
  });
  page.addEventListener('change', event => {
    if (event.target === selectAll) {
      for (const [index, input] of [...rows.querySelectorAll('.repo-select')].entries()) {
        input.checked = selectAll.checked;
        if (input.checked) selected.add(list[index]);
      }
      if (!selectAll.checked) selected.clear();
    } else if (event.target.matches('.repo-select')) {
      const entry = list[Number(event.target.closest('tr').dataset.repoIndex)];
      if (event.target.checked) selected.add(entry);
      else selected.delete(entry);
    } else return;
    renderSelection();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    submit?.(new FormData(form));
  });
  dialog.addEventListener('close', () => {
    if (!page.hidden) {
      const rowIndex = list.indexOf(openerEntry);
      const replacement = openerEntry && rowIndex >= 0
        ? rows.querySelector(`[data-repo-index="${rowIndex}"] [data-repo-action="${opener.dataset.repoAction}"]`)
        : undefined;
      const target = opener?.isConnected && !opener.disabled ? opener : replacement ?? page.querySelector('[data-repo-action="add"]');
      target.focus({ preventScroll: true });
    }
    opener = undefined;
    openerEntry = undefined;
    submit = undefined;
  });
  render();
  return { entries: () => list.map(({ name, path }) => ({ name, path })) };
})();
