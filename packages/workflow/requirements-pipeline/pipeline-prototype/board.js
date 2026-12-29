const phases = [
  ['analysis', '待技术分析', '#64748b'],
  ['design', '待设计', '#8654e8'],
  ['development', '待开发', '#615df0'],
  ['rework', '开发返工', '#ef4756'],
  ['audit', '待审计', '#eea118'],
  ['acceptance', '待验收', '#f48037'],
  ['done', '已完成', '#1fa956'],
];
const { advanceMilestones, automaticMilestones, returnMilestones, documentsFor, bindingFor, allowsAutomation, milestoneRole } = window.pipelinePreview;
const autoOrder = phases.map(([id]) => id).filter(id => automaticMilestones.includes(id)).reverse();
const autoStages = phases.filter(([id]) => autoOrder.includes(id));
let nextId = 9;
const now = Date.now();
const sample = (id, stage, title, summary, state, days, extra = {}) => ({
  id, stage, title, summary, state, priority: '普通', primary: '', repositories: [], criteria: [],
  updated: now - days * 86_400_000, excluded: false, attempted: state !== '待处理',
  history: (fixtureHistory[stage] ?? [stage]).map(entry => ({ stage: entry, actor: '所有者' })),
  documents: new Map(), ...extra,
});
const fixtureHistory = {
  audit: ['analysis', 'design', 'development', 'audit'],
  acceptance: ['analysis', 'design', 'development', 'audit', 'acceptance'],
  done: ['analysis', 'design', 'development', 'audit', 'acceptance', 'done'],
};
const tasks = [
  sample(1, 'analysis', '统一通知记录查询条件', '梳理通知渠道、查询时间和接收方条件，统一管理端的查询规则。', '待处理', 3, { excluded: true }),
  sample(2, 'analysis', '补充消息发送状态筛选', '新增发送中、发送成功和发送失败筛选，验证空结果提示。', '待处理', 3, { excluded: true }),
  sample(3, 'audit', '优化服务参数批量查询', '合并批量请求，补齐异常参数与空结果的验证记录。', '待处理', 0, {
    primary: 'workbench-web', repositories: ['workbench-web'],
    criteria: [{ title: '批量查询', criteria: '错误参数与空结果都有验证记录' }],
  }),
  sample(4, 'acceptance', '查看离线任务同步记录', '在同步入口查看最近一次同步时间和记录，检查失败后的提示。', '上次中断', 2, {
    reworked: true, primary: 'offline-worker', repositories: ['offline-worker'],
    criteria: [{ title: '查看同步记录', criteria: '显示最近一次同步时间' }],
  }),
  sample(5, 'acceptance', '增加客户标签筛选条件', '增加常用标签筛选项，验证筛选后的列表和清空操作。', '待确认', 1),
  sample(6, 'done', '补全业务详情的证件类型展示', '在业务详情显示已录入的证件类型，校验历史数据的兼容展示。', '已完成', 2, { reworked: true }),
  sample(7, 'done', '完善标签启停配置', '确认标签停用后可重新启用，检查历史关联和筛选行为。', '已完成', 1),
  sample(8, 'done', '优化任务列表的空状态', '为空列表增加说明和返回筛选入口，统一布局间距。', '已完成', 1),
];
const runners = Object.fromEntries(autoOrder.map(id => [id, {
  state: 'stopped', enabled: false, started: null, processed: 0,
}]));
const scheduleRules = new Map();
const scheduleKinds = { start: { label: '开启自动运行', at: '21:00' }, drain: { label: '定时排空', at: '06:00' } };
let nextRuleId = 1;
const active = new Map();
const runs = [
  { taskId: 4, stage: 'acceptance', trigger: 'finalize', status: '已中断', result: '本次调用未生成验收结论。', started: tasks[3].updated },
  { taskId: 5, stage: 'acceptance', trigger: 'finalize', status: '成功', result: '已验证标签筛选和清空操作。', started: tasks[4].updated },
].map(run => ({ ...run, binding: { ...bindingFor(run.stage, run.trigger) } }));
const reservedAnalysisPaths = new Set();
let nextAnalysisSession = 1;
const embeddedPreview = document.documentElement.hasAttribute('data-shell-preview') && window.parent !== window;
const previewChannel = 'pipeline-analysis-preview';
const analysisLabels = { queued: '等待工作区', preparing: '准备工作区', running: '分析中', failed: '工作区准备失败', interrupted: '分析已中断', complete: '分析完成' };
let failNextPreparation = false;
let detailTask = null;
const chosenStages = new Set(['analysis', 'development', 'audit']);
const selectedTasks = new Set();
let phase = '';
let view = 'grid';
let onlyFailed = false;
let multi = false;
let noticeTimer;
const $ = id => document.getElementById(id);
$('limit').items = [['30', '30 条/列'], ['10', '10 条/列'], ['-1', '全部条数']];
$('limit').value = '30';
$('sort').items = [['manual', '按执行顺序'], ['updated', '按最近调用']];
$('sort').value = 'manual';
const dialog = $('dialog');
const cardMenu = $('card-menu');
let menuTrigger = null;
const actionGlyphs = {
  refresh: 'refresh-outline', new: 'plus-outline', import: 'upload-outline', multi: 'checklist-outline',
  grid: 'layers-outline', list: 'flat-list-outline', failed: 'warning-triangle-outline', 'hidden-view': 'eye-off-outline',
  schedule: 'clock-outline', 'select-all': 'check-outline', start: 'play-outline', stop: 'pause-outline',
  'stop-all': 'pause-outline', force: 'stop-fill', 'force-all': 'stop-fill',
  advance: 'check-outline', rework: 'refresh-outline', retry: 'refresh-outline', 'move-up': 'chevron-up-outline',
  'move-down': 'chevron-down-outline', withdraw: 'chevron-left-outline', hide: 'eye-off-outline',
  unhide: 'eye-outline', delete: 'trash-outline', 'bulk-exclude': 'pause-outline', 'bulk-restore': 'play-outline',
  exclude: 'pause-outline',
};
const glyph = name => boardGlyphs[name] ?? '';
const actionLabel = (label, name) => `${glyph(actionGlyphs[name])}${label}`;
const linkedName = workspace => workspace.path.split('\\').at(-1);
const escapeHtml = text => String(text).replace(/[&<>"']/g, mark => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[mark]);
const phaseName = id => phases.find(item => item[0] === id)?.[1] ?? '全部';
const date = time => new Date(time).toLocaleDateString('zh-CN');
const stamp = time => new Date(time).toLocaleString('zh-CN', { hour12: false });
const workIn = id => [...active].filter(([, run]) => run.stage === id);
const runnerLabel = { running: '运行中', draining: '停止取新中', stopped: '已停止' };
const action = (label, name, id = '', style = '', attrs = '') => `<button type="button" class="${style}" data-action="${name}" data-id="${id}" ${attrs}>${actionLabel(label, name)}</button>`;
for (const button of document.querySelectorAll('button[data-action]')) {
  button.innerHTML = actionLabel(button.textContent, button.dataset.action);
}
$('order-hint').firstElementChild.innerHTML = glyph('info-outline');
$('search').insertAdjacentHTML('beforebegin', glyph('search-outline'));
const dot = color => `<span class="dot" aria-hidden="true" style="--dot:${color}"></span>`;
$('auto-stages').innerHTML = autoStages.map(([id, label, color]) => `<button type="button" class="phase-pill auto-stage-pill" aria-pressed="false" data-action="select-stage" data-id="${id}">${dot(color)}${label}</button>`).join('');

function notify(text) {
  $('notice').textContent = text;
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 4200);
}

function showDialog(markup, onSubmit, className = '') {
  if (dialog.open) dialog.close();
  dialog.className = className;
  dialog.innerHTML = markup;
  dialog.onclose = null;
  dialog.onsubmit = event => {
    event.preventDefault();
    onSubmit?.(new FormData(event.target));
  };
  dialog.showModal();
}

function form(title, fields, submit, submitStyle = 'primary') {
  return `<form><h2 id="dialog-title">${title}</h2>${fields}<p id="form-error" role="alert" class="muted" hidden></p><div class="controls dialog-actions">${action('取消', 'close')}<button class="button ${submitStyle}" type="submit">${submit}</button></div></form>`;
}

function closeAndRender() {
  dialog.close();
  render();
}

function displayMatch(task) {
  const query = $('search').value.trim().toLocaleLowerCase();
  return (!onlyFailed || ['上次中断', '执行失败'].includes(task.state))
    && (!query || `${task.title} ${task.summary} ${task.id} ${task.repositories?.join(' ') ?? ''}`.toLocaleLowerCase().includes(query));
}

function runnerControls(id, compact) {
  if (!allowsAutomation(id)) return '<p class="muted">此节点的自动执行已在流程设置中关闭</p>';
  const enabled = runners[id].state === 'running';
  if (compact) {
    const label = `自动排队 · ${phaseName(id)}`;
    return `<button type="button" role="switch" aria-checked="${enabled}" aria-label="${label}" data-action="${enabled ? 'stop' : 'start'}" data-id="${id}">${enabled ? '自动运行已开启' : '自动运行已关闭'}</button>`;
  }
  return action(enabled ? '停止读取新任务' : '启动', enabled ? 'stop' : 'start', id, 'link-button');
}

const rulesFor = id => [...scheduleRules.values()].filter(rule => rule.stage === id);

function laneScheduleButton(id) {
  const count = rulesFor(id).length;
  const label = `${phaseName(id)}定时调度${count ? `（${count} 条规则）` : ''}`;
  return action('', 'schedule', id, `lane-schedule${count ? ' has-rules' : ''}`, `aria-label="${label}" title="${label}" aria-haspopup="dialog"`);
}

function renderRunner(id) {
  const run = runners[id];
  const jobs = workIn(id);
  const runnerState = jobs.length && run.state === 'draining' ? 'draining' : run.state === 'running' ? 'running' : 'stopped';
  const next = rulesFor(id).reduce((first, rule) => !first || rule.next < first.next ? rule : first, null);
  const capacity = pipelineSettings.quotas[id];
  const age = run => Math.floor((Date.now() - run.started) / 1000);
  return `<article class="run-card"><div class="run-head">${dot(run.state === 'running' ? 'var(--green)' : 'var(--muted)')}<h3>${phaseName(id)}</h3><span class="tag ${run.state === 'running' ? 'running' : ''}">${runnerLabel[runnerState]}</span></div>
    <div class="run-actions">${runnerControls(id, false)}</div>
    ${jobs.length ? jobs.map(([taskId, current]) => `<div class="live-task"><div class="task-line"><strong>正在处理 · ${escapeHtml(tasks.find(task => task.id === taskId).title)}</strong>${action('查看详情', 'detail', taskId, 'link-button')}</div><span class="run-note">处理工具结果 · 已用时 ${Math.floor(age(current) / 60)} 分 ${age(current) % 60} 秒</span><span class="run-note">0 秒前有输出</span></div>`).join('') : `<p class="run-note">${run.state === 'running' ? '扫描中…' : '当前没有活动自动调用'}</p>`}
    ${next ? `<p class="run-note">${scheduleKinds[next.kind].label} · ${stamp(next.next)}</p>` : ''}
    <div class="run-stats"><span>已处理 ${run.processed} 个</span><span>并发 ${jobs.length}/${capacity}</span>${run.started ? `<time title="本次启动时间">${stamp(run.started)}</time>` : ''}</div></article>`;
}

function renderCard(task, label) {
  const stateTag = task.block ? '<span class="tag alert">已阻塞</span>' : task.excluded ? '<span class="tag alert">已排除</span>' : task.state === '待处理' || task.stage === 'done' ? '' : `<span class="tag ${task.state === '执行中' ? 'running' : 'alert'}">${task.state}</span>`;
  const title = multi
    ? action(escapeHtml(task.title), 'toggle-task', task.id, 'link-button', `aria-pressed="${selectedTasks.has(task.id)}"`)
    : action(escapeHtml(task.title), 'detail', task.id, 'link-button');
  return `<article class="task-card" data-task="${task.id}" data-excluded="${task.excluded}">
    <div class="card-heading"><h3>${title}</h3><span class="tag">${label}</span>${action(glyph('ellipsis-outline'), 'more', task.id, 'card-more', `aria-label="更多操作：${escapeHtml(task.title)}" aria-haspopup="menu" aria-expanded="false" aria-controls="card-menu"`)}</div>
    <div>${stateTag}${task.reworked ? '<span class="tag alert">开发返工过</span>' : ''}</div>
    <p class="card-meta">${escapeHtml(task.priority)}${lastRun(task) ? ` · ${date(lastRun(task).started)}` : ''}</p>
    <p class="task-summary">${escapeHtml(task.summary) || '暂无需求说明'}</p>
    ${task.block ? `<p class="muted">${escapeHtml(task.block)}</p>` : ''}
</article>`;
}

function closeCardMenu(restoreFocus = false) {
  if (!menuTrigger) return;
  const trigger = menuTrigger;
  menuTrigger = null;
  cardMenu.hidePopover();
  trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus) trigger.focus({ preventScroll: true });
}

function openCardMenu(trigger, task, last = false) {
  if (trigger === menuTrigger) { closeCardMenu(true); return; }
  closeCardMenu();
  const busy = active.has(task.id);
  const unavailable = busy ? '需求正在执行' : '';
  const options = [['打开详情', 'detail']];
  if (task.stage !== 'done') {
    if (!busy && !task.block) {
      if (task.state === '待确认') {
        const label = task.stage === 'audit' ? '查看审计结果' : task.stage === 'acceptance' ? '通过验收' : '确认推进';
        options.push([label, 'advance']);
      } else if (canRun(task)) {
        if (task.state === '上次中断' || task.state === '执行失败') options.push(['重试', 'retry']);
        for (const trigger of triggersFor(task)) options.push([triggerLabels[trigger], trigger]);
      }
      if (returnMilestones[task.stage]) options.push(['退回返工', 'rework']);
      if (task.analysisRun && ['failed', 'interrupted'].includes(task.analysisRun.state) && task.stage === 'analysis') options.push(['重试技术分析', 'retry']);
    }
    options.push(task.block ? ['解除阻塞', 'unblock', unavailable] : ['标记阻塞', 'block', unavailable]);
    options.push([task.excluded ? '恢复自动运行' : '排除自动运行', 'exclude']);
    for (const priority of priorities.filter(value => value !== task.priority)) options.push([`设为${priority}优先级`, `priority-${priorities.indexOf(priority)}`]);
  }
  if (embeddedPreview && task.analysisRun?.sessionAvailable) options.push(['打开分析会话', 'open-analysis']);
  options.push(['撤回上一阶段', 'withdraw', 'Host 暂不支持'], ['隐藏', 'hide', 'Host 暂不支持']);
  cardMenu.innerHTML = options.map(([label, name, reason]) => action(label, name, task.id, name === 'delete' ? 'danger' : '',
    `role="menuitem" tabindex="-1"${reason ? ` aria-disabled="true" aria-label="${label}（${reason}）" title="${reason}"` : ''}`)).join('');
  menuTrigger = trigger;
  trigger.setAttribute('aria-expanded', 'true');
  cardMenu.showPopover();
  const anchor = trigger.getBoundingClientRect();
  const { width, height } = cardMenu.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  const below = anchor.bottom + 4;
  const top = below + height <= clientHeight - 8 ? below : anchor.top - height - 4;
  cardMenu.style.left = `${Math.max(8, Math.min(anchor.right - width, clientWidth - width - 8))}px`;
  cardMenu.style.top = `${Math.max(8, Math.min(top, clientHeight - height - 8))}px`;
  (last ? cardMenu.lastElementChild : cardMenu.firstElementChild).focus({ preventScroll: true });
}

function closeMenuOnLayoutChange() {
  closeCardMenu(cardMenu.contains(document.activeElement));
}

document.addEventListener('pointerdown', event => {
  if (menuTrigger && !cardMenu.contains(event.target) && !event.target.closest('[data-action="more"]')) closeMenuOnLayoutChange();
});
window.addEventListener('resize', closeMenuOnLayoutChange);
window.addEventListener('hashchange', () => {
  if ($('view-board').hidden) closeCardMenu();
});
document.addEventListener('scroll', event => {
  if (event.target !== cardMenu) closeMenuOnLayoutChange();
}, true);

document.addEventListener('keydown', event => {
  const trigger = event.target.closest('[data-action="more"]');
  if (trigger && !menuTrigger && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault();
    openCardMenu(trigger, tasks.find(task => task.id === Number(trigger.dataset.id)), event.key === 'ArrowUp');
    return;
  }
  if (!menuTrigger || !cardMenu.contains(event.target)) return;
  if (event.key === 'Escape' || event.key === 'Tab') {
    if (event.key === 'Escape') event.preventDefault();
    closeCardMenu(true);
  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const items = [...cardMenu.children];
    const index = items.indexOf(event.target);
    const next = { Home: 0, End: items.length - 1, ArrowDown: (index + 1) % items.length, ArrowUp: (index + items.length - 1) % items.length };
    items[next[event.key]].focus();
  }
});

function availableStages() {
  return autoStages.map(([id]) => id).filter(id => allowsAutomation(id) && runners[id].state !== 'running');
}

function selectedStages() {
  return availableStages().filter(id => chosenStages.has(id));
}

function renderAutomation(focused) {
  const available = availableStages();
  const selected = selectedStages();
  const allSelected = available.length > 0 && available.length === selected.length;
  for (const button of $('auto-stages').children) {
    const id = button.dataset.id;
    button.hidden = !available.includes(id);
    button.setAttribute('aria-pressed', chosenStages.has(id));
  }
  $('select-all').disabled = available.length === 0;
  $('select-all').setAttribute('aria-pressed', allSelected);
  $('start').innerHTML = actionLabel(`启动（${selected.length}）`, 'start');
  $('start').disabled = selected.length === 0;

  const running = id => allowsAutomation(id) && runners[id].state === 'running';
  const monitored = autoOrder.filter(id => running(id) || workIn(id).length);
  const activeCount = monitored.filter(running).length;
  $('stop-all').hidden = !autoOrder.some(running);
  $('force-all').hidden = active.size === 0;
  $('auto-monitor').hidden = monitored.length === 0;
  $('monitor-title').innerHTML = activeCount ? `${dot('var(--green)')}自动运行（${activeCount}）` : '定时调度';
  $('run-grid').innerHTML = monitored.map(renderRunner).join('');

  if (focused?.closest('.auto-toolbar') && (focused.hidden || focused.disabled)) {
    const next = document.querySelector('.auto-toolbar button:not([hidden]):not(:disabled)') ?? $('auto-title');
    next.focus({ preventScroll: true });
  }
}

function renderBulkCount() {
  $('bulk-count').textContent = `已选择 ${selectedTasks.size} 条`;
}

function render() {
  if (menuTrigger) closeMenuOnLayoutChange();
  const focused = document.activeElement;
  const focusWasInMonitor = focused?.closest('#run-grid');
  const focusQuery = focused?.matches('[data-action]') ? `[data-action="${focused.dataset.action}"][data-id="${focused.dataset.id ?? ''}"]` : '';
  const filtered = tasks.filter(displayMatch);
  $('phase-filters').innerHTML = [['', '全部', '#64748b'], ...phases].map(([id, label, color]) => `<button type="button" class="phase-pill" aria-pressed="${phase === id}" data-action="phase" data-id="${id}">${dot(color)}${label} ${id ? filtered.filter(task => task.stage === id).length : filtered.length}</button>`).join('');
  renderAutomation(focused);
  $('multi').setAttribute('aria-pressed', multi);
  $('failed').setAttribute('aria-pressed', onlyFailed);
  $('grid-view').setAttribute('aria-pressed', view === 'grid');
  $('list-view').setAttribute('aria-pressed', view === 'list');
  $('bulk').hidden = !multi;
  renderBulkCount();
  $('lanes').classList.toggle('list-mode', view === 'list');
  const executionOrder = $('sort').value === 'manual';
  $('order-hint').lastChild.textContent = executionOrder ? ' 合格需求按优先级领取，同级按登记顺序领取。' : ' 当前按最近调用的开始时间查看。';
  const limit = Number($('limit').value);
  $('lanes').innerHTML = phases.filter(([id]) => !phase || id === phase).map(([id, label, color]) => {
    const cards = filtered.filter(task => task.stage === id);
    cards.sort(executionOrder ? priorityOrder : (a, b) => (lastRun(b)?.started ?? 0) - (lastRun(a)?.started ?? 0));
    const shown = limit < 0 ? cards : cards.slice(0, limit);
    return `<section class="lane" style="--phase:${color}" aria-label="${label}"><header><h2 class="lane-title">${dot(color)}${label}${laneScheduleButton(id)}<span class="lane-count">${cards.length}</span></h2>${runners[id] ? `<div class="lane-tools">${runnerControls(id, true)}</div>` : ''}</header><div class="card-stack">${shown.map(task => renderCard(task, label)).join('') || '<p class="empty-lane">暂无匹配需求</p>'}${shown.length < cards.length ? `<p class="empty-lane">另有 ${cards.length - shown.length} 条</p>` : ''}</div></section>`;
  }).join('');
  renderDashboard();
  if (focusQuery && !focused.isConnected && !dialog.open) {
    const replacement = document.querySelector(focusQuery);
    (replacement ?? (focusWasInMonitor ? $('auto-title') : null))?.focus({ preventScroll: true });
  }
}

function start(id) {
  const runner = runners[id];
  if (runner.state !== 'running') Object.assign(runner, { state: 'running', enabled: true, processed: 0, started: Date.now() });
}

function stop(id) {
  Object.assign(runners[id], { state: 'stopped', enabled: false });
}

function transition(task, stage, automatic = false) {
  if (task.state === '待确认') {
    const run = lastRun(task);
    if (run?.stage === task.stage && run.status === '成功' && run.trigger !== 'chat') {
      for (const doc of documentsFor(run.stage)) task.documents.set(doc.nodeId, { ...doc, markdown: run.result, stage: run.stage });
    }
  }
  task.history.push({ stage, actor: automatic ? phaseName(task.stage) : '所有者' });
  task.stage = stage;
  task.state = stage === 'done' ? '已完成' : '待处理';
  task.attempted = stage === 'done';
  task.updated = Date.now();
}

function settle(id) {
  const task = tasks.find(item => item.id === id);
  const current = active.get(id);
  const stage = current.stage;
  active.delete(id);
  const failed = current.analysis && current.fail;
  current.status = failed ? '失败' : '成功';
  current.result = failed ? '工作区准备失败' : `# ${phaseName(stage)}

${task.title}的示例${triggerLabels[current.trigger]}结果。`;
  if (stage === 'done' && !failed) {
    for (const doc of documentsFor(stage)) task.documents.set(doc.nodeId, { ...doc, markdown: current.result, stage });
  }
  if (stage !== 'done') task.state = failed ? '执行失败' : current.trigger === 'chat' ? '待定稿' : '待确认';
  task.updated = Date.now();
  if (task.state === '待确认' && !task.excluded && stage !== 'audit' && stage !== 'done' && current.trigger === 'run'
      && allowsAutomation(stage) && (current.analysis || runners[stage]?.enabled)) {
    transition(task, advanceMilestones[stage], true);
  }
  if (current.analysis) updateAnalysis(task, failed ? 'failed' : 'complete');
  if (runners[stage]) runners[stage].processed += 1;
  refreshDetail(task);
}

function localDay(time) {
  const day = new Date(time);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
}

function nextDaily(at, after) {
  const [hours, minutes] = at.split(':').map(Number);
  const day = new Date(after);
  day.setHours(hours, minutes, 0, 0);
  if (day.getTime() <= after) {
    day.setDate(day.getDate() + 1);
    day.setHours(hours, minutes, 0, 0);
  }
  return day.getTime();
}

function renderScheduleList() {
  const filter = $('schedule-filter');
  const list = $('schedule-rules');
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.rule : null;
  const rules = [...scheduleRules].filter(([, rule]) => !filter.value || rule.stage === filter.value);
  list.innerHTML = rules.length ? `<ul>${rules.map(([id, rule]) => `<li>
      <div><strong>${phaseName(rule.stage)} · ${scheduleKinds[rule.kind].label}</strong><span class="muted">${rule.repeat === 'daily' ? `每天 ${rule.at}` : `单次 ${localDay(rule.next)} ${rule.at}`}</span></div>
      <button type="button" class="link-button danger" data-rule="${id}" aria-label="移除${phaseName(rule.stage)}${scheduleKinds[rule.kind].label}规则 ${rule.at}">移除</button>
    </li>`).join('')}</ul>` : `<div class="schedule-empty"><strong>${filter.value ? '该列暂无定时规则' : '暂无定时规则'}</strong><p>可从看板列头的时钟按钮按列配置，或在下方直接新增。</p></div>`;
  if (focused) (list.querySelector(`[data-rule="${focused}"]`) ?? filter).focus({ preventScroll: true });
}

const scheduleSegments = (group, label, options) => `<div class="schedule-segments" role="group" aria-label="${label}">${options.map(([key, text], index) => `<button type="button" data-${group}="${key}" aria-pressed="${index === 0}">${text}</button>`).join('')}</div>`;

function schedule(stage) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const options = phases.map(([id, label]) => [id, label]);
  const trigger = stage ? `.lane-schedule[data-id="${stage}"]` : '#schedule';
  let kind = 'start';
  let repeat = 'daily';
  const times = Object.fromEntries(Object.entries(scheduleKinds).map(([id, info]) => [id, info.at]));
  showDialog(`<header class="schedule-header"><h2 id="dialog-title">定时调度</h2>${action(glyph('close-outline'), 'close', '', 'schedule-close', 'aria-label="关闭定时调度" title="关闭"')}</header>
    <preview-choice id="schedule-filter" label="筛选列" autofocus></preview-choice>
    <div id="schedule-rules"></div>
    <section class="schedule-editor" aria-labelledby="schedule-heading">
      <header class="schedule-header"><h3 id="schedule-heading">新增规则</h3><button type="button" id="schedule-toggle" class="link-button" aria-expanded="true" aria-controls="schedule-form">收起</button></header>
      <form id="schedule-form">
        <div class="schedule-row">
          <div class="schedule-field"><label for="schedule-stage">列</label><preview-choice id="schedule-stage" label="列" name="stage"></preview-choice></div>
          <div class="schedule-field"><span>动作</span>${scheduleSegments('kind', '动作', Object.entries(scheduleKinds).map(([id, { label }]) => [id, label]))}</div>
        </div>
        <div class="schedule-row schedule-time-row">
          <div class="schedule-field"><span>时间</span>${scheduleSegments('repeat', '执行频率', [['daily', '每天'], ['once', '单次']])}</div>
          <div class="schedule-field"><input id="schedule-day" name="day" type="date" aria-label="执行日期" hidden disabled required><input id="schedule-at" name="at" type="time" step="60" aria-label="执行时间" title="使用浏览器时区：${escapeHtml(zone)}" required></div>
        </div>
        <p id="schedule-drain-note" class="muted" hidden>排空 = 到点不再取新任务，进行中的任务跑完自然结束</p>
        <p id="schedule-unavailable" class="muted" hidden>此列不支持自动运行，不能添加调度规则。</p>
        <p id="schedule-error" role="alert" hidden></p>
        <footer class="schedule-footer"><span id="schedule-status" class="muted" role="status"></span><button type="submit" id="schedule-add" class="button primary">添加规则</button></footer>
      </form>
    </section>`, values => {
    const stage = values.get('stage');
    const at = values.get('at');
    const now = Date.now();
    const next = repeat === 'daily' ? nextDaily(at, now) : new Date(`${values.get('day')}T${at}`).getTime();
    let error = '';
    if (!runners[stage]) error = '此列不支持自动运行，请选择其他列。';
    else if (!(next > now)) error = '请选择未来的日期和时间。';
    else if (rulesFor(stage).some(rule => rule.kind === kind && rule.repeat === repeat && (repeat === 'daily' ? rule.at === at : rule.next === next))) error = '该列已存在相同的规则。';
    $('schedule-error').textContent = error;
    $('schedule-error').hidden = !error;
    $('schedule-status').textContent = '';
    if (error) return;
    scheduleRules.set(nextRuleId++, { stage, kind, repeat, at, next });
    if ($('schedule-filter').value) $('schedule-filter').value = stage;
    renderScheduleList();
    render();
    $('schedule-status').textContent = '已添加规则';
  }, 'schedule-dialog');

  const stageInput = $('schedule-stage');
  stageInput.items = options;
  $('schedule-filter').items = [['', '全部阶段'], ...options];
  const dateInput = $('schedule-day');
  const timeInput = $('schedule-at');
  const form = $('schedule-form');
  const refreshEditor = () => {
    const unavailable = !runners[stageInput.value];
    const once = repeat === 'once';
    $('schedule-heading').textContent = `新增规则 · ${phaseName(stageInput.value)}`;
    $('schedule-drain-note').hidden = kind !== 'drain';
    $('schedule-unavailable').hidden = !unavailable;
    $('schedule-add').disabled = unavailable;
    dateInput.hidden = dateInput.disabled = !once;
    $('schedule-error').hidden = true;
    $('schedule-status').textContent = '';
  };
  stageInput.value = stage || phases[0][0];
  $('schedule-filter').value = stage;
  $('schedule-filter').focus();
  dateInput.value = dateInput.min = localDay(Date.now());
  timeInput.value = times[kind];
  refreshEditor();
  renderScheduleList();

  $('schedule-filter').addEventListener('change', renderScheduleList);
  $('schedule-rules').addEventListener('click', event => {
    const button = event.target.closest('[data-rule]');
    if (!button || !scheduleRules.delete(Number(button.dataset.rule))) return;
    renderScheduleList();
    render();
    $('schedule-status').textContent = '已移除规则';
  });
  $('schedule-toggle').addEventListener('click', event => {
    form.hidden = !form.hidden;
    event.currentTarget.setAttribute('aria-expanded', String(!form.hidden));
    event.currentTarget.textContent = form.hidden ? '展开' : '收起';
  });
  form.addEventListener('input', refreshEditor);
  form.addEventListener('click', event => {
    const button = event.target.closest('[data-kind], [data-repeat]');
    if (!button || button.getAttribute('aria-pressed') === 'true') return;
    button.parentElement.querySelector('[aria-pressed="true"]').setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-pressed', 'true');
    if (button.dataset.kind) {
      times[kind] = timeInput.value;
      kind = button.dataset.kind;
      timeInput.value = times[kind];
    } else repeat = button.dataset.repeat;
    refreshEditor();
  });
  dialog.onclose = () => {
    if (!dialog.open && !$('view-board').hidden) {
      (document.querySelector(trigger) ?? $('schedule')).focus({ preventScroll: true });
    }
  };
}

const priorities = ['低', '普通', '高', '紧急'];
const triggerLabels = { run: '执行', chat: '讨论', finalize: '定稿' };
const priorityOrder = (a, b) => priorities.indexOf(b.priority) - priorities.indexOf(a.priority);
const lastRun = task => runs.findLast(run => run.taskId === task.id);
function triggersFor(task) {
  if (task.stage === 'acceptance') return ['chat', 'finalize'];
  if (task.stage !== 'design') return ['run'];
  return task.flow?.designMode === 'automatic' ? ['finalize', 'chat'] : ['chat', 'finalize'];
}

function canRun(task) {
  if (task.stage === 'analysis' && task.analysisRun?.state === 'queued' && !task.analysisRun.retryRequested
      && !allowsAutomaticInitial(task)) return !task.block && !active.has(task.id) && !repositoryBusy(task, true);
  return task.stage !== 'done' && !task.block && !active.has(task.id) && !!task.primary
    && task.criteria.length > 0 && !(task.stage === 'analysis' && task.analysisRun) && !repositoryBusy(task, false);
}

function hasCapacity(stage) {
  const quotas = pipelineSettings.quotas;
  if (active.size >= quotas.global) return false;
  if (stage === 'acceptance' || stage === 'done') return true;
  if (stage === 'development' || stage === 'rework') return workIn('development').length + workIn('rework').length === 0;
  return workIn(stage).length < quotas[stage];
}

function startRole(task, trigger, input, binding = bindingFor(task.stage, trigger), time = Date.now()) {
  if (!hasCapacity(task.stage)) {
    notify('并发已满，请等待调用结束');
    return;
  }
  const run = { taskId: task.id, stage: task.stage, trigger, input, binding: { ...binding }, primary: task.primary,
    started: time, ends: time + 3200, status: '执行中', result: '' };
  runs.push(run);
  active.set(task.id, run);
  if (task.stage !== 'done') task.state = '执行中';
  task.attempted = true;
  return run;
}

function renderDashboard() {
  $('dashboard-count').textContent = `共 ${tasks.length} 条需求`;
  $('dashboard-totals').innerHTML = phases.map(([stage, label]) =>
    `<div class="phase-total phase-${stage}"><dt>${label}</dt><dd>${tasks.filter(task => task.stage === stage).length}</dd></div>`).join('');
  const latest = runs.toReversed().slice(0, 50);
  const list = $('dashboard-runs');
  const open = new Set([...list.querySelectorAll('details[open]')].map(entry => entry.dataset.run));
  list.innerHTML = latest.length ? latest.map(run => {
    const task = tasks.find(entry => entry.id === run.taskId);
    const key = `${run.taskId}-${runs.indexOf(run)}`;
    return `<details data-run="${key}" ${open.has(key) ? 'open' : ''}>
      <summary class="record-summary"><span class="record-title">${escapeHtml(task.title)}<span class="record-subtitle">${phaseName(run.stage)} · ${triggerLabels[run.trigger]}</span></span>
      <span class="secondary-tag">${run.status}</span><time class="muted">${stamp(run.started)}</time></summary>
      <div class="detail-body"><p>角色版本 <code>${escapeHtml(run.binding.id)} v${run.binding.version}</code></p>
      <p>${escapeHtml(run.result)}</p></div></details>`;
  }).join('') : '<p class="muted">暂无调用记录</p>';
}


function appendNewTasks(items) {
  tasks.push(...items);
  phase = items[0].stage;
  $('search').value = '';
  onlyFailed = false;
  closeAndRender();
}

const designChoice = `<div class="requirement-row" role="group" aria-labelledby="req-design-label">
  <span id="req-design-label">设计方式</span>
  <div class="controls requirement-options">
    <label><input type="radio" name="designMode" value="interactive" checked>人工聊天</label>
    <label><input type="radio" name="designMode" value="automatic">AI 自动设计</label>
  </div>
</div>`;

function importTasks() {
  showDialog(form('导入需求', designChoice + '<label>需求标题（每行一条）<textarea name="titles" rows="6" required></textarea></label>', '导入'), values => {
    const titles = values.get('titles').split(/\r?\n/).map(title => title.trim()).filter(Boolean);
    if (!titles.length || titles.length > 30 || titles.some(title => title.length > 200)) {
      $('form-error').textContent = '请输入 1–30 条需求，每条标题最多 200 字';
      $('form-error').hidden = false;
      return;
    }
    const flow = { ...pipelineSettings.defaults, designMode: values.get('designMode') };
    appendNewTasks(titles.map(title => sample(nextId++, flow.analysis ? 'analysis' : 'design', title, '', '待处理', 0, { flow })));
    notify(`已导入 ${titles.length} 条示例需求`);
  });
}

function newRequirement() {
  const defaults = pipelineSettings.defaults;
  const registered = repositoryRegistry.entries();
  const selectedEntries = values => registered.filter(repo => values.getAll('repositories').includes(repo.name));
  const planWorkspace = values => analysisWorkspace.plan(selectedEntries(values), values.get('workspace') ?? '');
  showDialog(`<form class="requirement-form">
    <header class="requirement-header">
      <h2 id="dialog-title" tabindex="-1" autofocus>新建需求</h2>
      <button type="button" class="requirement-close" aria-label="关闭" title="关闭" data-action="close">${glyph('close-outline')}</button>
    </header>
    <div class="requirement-body">
      <div class="requirement-row"><label for="req-name">需求名</label><input id="req-name" name="title" required maxlength="200" placeholder="需求名称（作为目录名）"></div>
      <div class="requirement-row"><label for="req-summary">需求描述</label><div class="requirement-editor">
        <div class="controls requirement-file-actions">
          <button type="button" id="req-markdown-button">${glyph('files-diff-outline')}导入 Markdown</button><input id="req-markdown" type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" hidden>
          <button type="button" disabled title="Host 暂不支持图片附件">${glyph('paperclip-outline')}添加图片</button>
        </div>
        <textarea id="req-summary" name="summary" maxlength="16000" placeholder="Markdown 格式的需求描述"></textarea>
        <p class="muted requirement-feedback" id="req-feedback" role="status" hidden></p>
      </div></div>
      <div class="requirement-row"><label for="req-priority">优先级</label><preview-choice id="req-priority" name="priority" label="优先级"></preview-choice></div>
      <div class="requirement-row" role="group" aria-labelledby="req-repo-label"><span id="req-repo-label">关联仓库</span><div class="requirement-repos">
        <div class="controls requirement-options">${registered.map(({ name }) => `<label><input type="checkbox" name="repositories" value="${escapeHtml(name)}">${escapeHtml(name)}</label>`).join('')}</div>
        <p class="muted">可多选。主仓库用于设计及后续阶段。</p>
        <div class="requirement-primary" id="req-primary-row" hidden><label for="req-primary">主仓库</label><preview-choice id="req-primary" name="primary" label="主仓库"></preview-choice></div>
      </div></div>
      ${designChoice}
      <div class="requirement-row"><span>流程档位</span><p class="muted">技术分析${defaults.analysis ? '开启' : '跳过'} · 自动审计${defaults.audit ? '开启' : '关闭'}</p></div>
      <details><summary>子任务和验收标准</summary><div id="req-criteria"></div><button type="button" id="req-add-criterion">添加子任务</button></details>
      <div class="requirement-row" id="req-workspace-row"><span>分析工作区</span><div class="analysis-workspace">
        <div id="req-workspace-name-row" hidden><label for="req-workspace">目录名</label><input id="req-workspace" name="workspace" maxlength="80" placeholder="例如 批量查询" aria-describedby="req-workspace-error"><p id="req-workspace-error" role="alert" hidden></p></div>
        <div id="req-workspace-preview" aria-live="polite"></div>
      </div></div>
    </div>
    <footer class="controls requirement-actions">${action('取消', 'close')}<button class="button primary" type="submit">创建</button></footer>
  </form>`, values => {
    const title = values.get('title').trim();
    const criteria = readCriteria(values);
    if (!title || /[<>:"/\\|?*\u0000-\u001f]|\.$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(title) || title === '..') {
      titleField.setCustomValidity('请输入可用作目录名的需求名');
      titleField.reportValidity();
      return;
    }
    const analysis = defaults.analysis;
    const workspace = analysis ? planWorkspace(values) : null;
    if (workspace?.mode === 'linked') {
      const error = analysisWorkspace.nameError(values.get('workspace'), workspace, [...reservedAnalysisPaths, ...registered.map(repo => repo.path)]);
      if (error) {
        showWorkspaceError(error);
        workspaceName.focus();
        return;
      }
      reservedAnalysisPaths.add(workspace.path);
    }
    const summary = values.get('summary');
    const item = sample(nextId++, analysis ? 'analysis' : 'design', title, summary, '待处理', 0, {
      priority: values.get('priority'), repositories: values.getAll('repositories'), primary: values.get('primary'),
      flow: { ...defaults, designMode: values.get('designMode') }, criteria, updated: Date.now(),
      analysisRun: workspace && { workspace, state: 'queued', attempt: 0 },
    });
    appendNewTasks([item]);
    detail(item);
    notify('已创建需求');
    if (workspace) tick();
  }, 'requirement-dialog');

  const formElement = dialog.querySelector('form');
  const titleField = $('req-name');
  const editor = $('req-summary');
  const markdown = $('req-markdown');
  const primary = $('req-primary');
  $('req-priority').items = priorities.map(label => [label, label]);
  $('req-priority').value = '普通';
  const feedback = $('req-feedback');
  const report = message => {
    feedback.textContent = message;
    feedback.hidden = !message;
  };

  titleField.addEventListener('input', () => titleField.setCustomValidity(''));
  const workspaceName = $('req-workspace');
  const workspaceError = $('req-workspace-error');

  function showWorkspaceError(message) {
    workspaceError.textContent = message;
    workspaceError.hidden = !message;
    if (message) workspaceName.setAttribute('aria-invalid', 'true');
    else workspaceName.removeAttribute('aria-invalid');
  }

  function updateWorkspace() {
    const workspace = analysisWorkspace.plan(selectedEntries(new FormData(formElement)), workspaceName.value);
    const linked = defaults.analysis && workspace.mode === 'linked';
    $('req-workspace-row').hidden = !defaults.analysis;
    $('req-workspace-name-row').hidden = workspaceName.disabled = !linked;
    $('req-workspace-preview').innerHTML = workspaceMarkup(workspace);
    showWorkspaceError('');
  }
  workspaceName.addEventListener('input', updateWorkspace);
  formElement.addEventListener('change', event => {
    if (event.target.name !== 'repositories') return;
    const selected = [...formElement.querySelectorAll('input[name="repositories"]:checked')].map(input => input.value);
    const previousPrimary = primary.value;
    primary.items = selected.map(repo => [repo, repo]);
    primary.value = selected.includes(previousPrimary) ? previousPrimary : (selected[0] ?? '');
    $('req-primary-row').hidden = !selected.length;
    updateWorkspace();
  });
  updateWorkspace();
  const markdownButton = $('req-markdown-button');
  const submitButton = formElement.querySelector('button[type="submit"]');
  markdownButton.addEventListener('click', () => markdown.click());
  markdown.addEventListener('change', async () => {
    const file = markdown.files[0];
    markdown.value = '';
    if (!file) return;
    markdownButton.disabled = true;
    submitButton.disabled = true;
    report('正在读取 Markdown');
    try {
      const text = await file.text();
      if (!editor.isConnected || !dialog.open) return;
      const merged = [editor.value, text].filter(Boolean).join('\n\n');
      if (merged.length > editor.maxLength) { report('导入后描述将超过 16,000 字符'); return; }
      editor.value = merged;
      report(`已导入 ${file.name}`);
      editor.focus();
    } catch {
      report('无法读取 Markdown 文件，请重试');
    } finally {
      markdownButton.disabled = false;
      submitButton.disabled = false;
    }
  });

  $('req-add-criterion').onclick = () => {
    const container = $('req-criteria');
    container.insertAdjacentHTML('beforeend', `<fieldset>${criterionFields()}
      <button type="button" data-remove-criterion>移除子任务</button></fieldset>`);
    const row = container.lastElementChild;
    row.querySelector('button').onclick = () => {
      row.remove();
      $('req-add-criterion').disabled = false;
      $('req-add-criterion').focus();
    };
    $('req-add-criterion').disabled = container.children.length >= 50;
    row.querySelector('input').focus();
  };
}

function workspaceMarkup({ label, path, links }) {
  return `<strong>${label}</strong><code>${escapeHtml(path)}</code>${links.length ? `<ul>${links.map(({ name, target }) => `<li><code>${escapeHtml(name)} → ${escapeHtml(target)}</code></li>`).join('')}</ul>` : ''}`;
}

function sendPreview(type, payload = {}) {
  if (embeddedPreview) window.parent.postMessage({ channel: previewChannel, type, ...payload }, '*');
}

function analysisDetail(task) {
  const { analysisRun: run } = task;
  const failed = run.state === 'failed' || run.state === 'interrupted';
  return `<p><strong>${analysisLabels[run.state]}</strong></p>${workspaceMarkup(run.workspace)}
    ${run.state === 'failed' ? '<p class="analysis-error">模拟目录准备失败。需求已保存，重试将使用同一工作区。</p>' : ''}
    <div class="controls">${failed && task.stage === 'analysis' ? action('重试技术分析', 'retry', task.id, 'button primary') : ''}
    ${embeddedPreview && run.sessionAvailable ? action('打开分析会话', 'open-analysis', task.id) : ''}</div>`;
}

function updateAnalysis(task, state) {
  const run = task.analysisRun;
  run.state = state;
  if (state === 'running') run.sessionAvailable = true;
  if (state === 'failed') sendPreview('preparation-failed');
  if (run.sessionAvailable) {
    sendPreview('session', { session: {
      id: run.sessionId, requirementId: task.id, title: task.title, summary: task.summary,
      repositories: task.repositories, workspace: run.workspace, state, label: analysisLabels[state], attempt: run.attempt,
    } });
  }
  const panel = dialog.open && detailTask === task ? $('analysis-detail') : null;
  if (panel) {
    const focus = panel.contains(document.activeElement) ? document.activeElement.dataset.action : null;
    panel.innerHTML = analysisDetail(task);
    if (focus) (panel.querySelector(`[data-action="${focus}"]`) ?? panel.querySelector('button') ?? dialog.querySelector('[data-action="close"]'))?.focus();
    $('detail-status').textContent = detailStatus(task);
  }
}

const detailStatus = task => `${phaseName(task.stage)} · ${task.state} · ${task.priority}`;

function criterionFields() {
  return '<label>子任务<input name="subtask" maxlength="200" required></label><label>验收标准<textarea name="criterion" maxlength="2000" required></textarea></label>';
}

function readCriteria(values) {
  const criteria = values.getAll('criterion');
  return values.getAll('subtask').map((title, index) => ({ title: title.trim(), criteria: criteria[index].trim() }));
}

function detail(task) {
  detailTask = task;
  showDialog(`<h2 id="dialog-title" tabindex="-1" autofocus>${escapeHtml(task.title)}</h2>
    <p class="muted" id="detail-status">${escapeHtml(detailStatus(task))}</p>
    <div class="controls"><button type="button" class="button" data-action="delete" data-id="${task.id}" ${active.has(task.id) ? 'disabled' : ''}>删除需求</button></div>
    <div id="requirement-documents"></div>
    <section aria-labelledby="transition-heading">
      <h3 id="transition-heading">流转记录</h3><ol id="transition-history"></ol>
    </section>
    <div class="controls dialog-actions">${action('返回看板', 'close')}</div>`);
  refreshDetail(task);
}

function showDocument(task, nodeId) {
  const documents = [...task.documents.values()];
  const selected = task.documents.get(nodeId);
  const canEdit = task.stage !== 'done' && !active.has(task.id);
  const canEditRepos = canEdit && !runs.some(run => run.taskId === task.id && (!run.analysis || run.primary));
  const tabs = [['', '原始需求'], ...documents.map(doc => [doc.nodeId, doc.name || phaseName(doc.stage)])];
  const target = $('requirement-documents');
  target.innerHTML = `<div class="controls" role="group" aria-label="需求文档">${tabs.map(([id, label], index) =>
    `<button type="button" data-document-index="${index}" aria-pressed="${(nodeId ?? '') === id}">${escapeHtml(label)}</button>`).join('')}</div>`;
  if (selected) {
    target.insertAdjacentHTML('beforeend', `<div class="controls"><code>${escapeHtml(selected.fileName)}</code>
      <a download="${escapeHtml(selected.fileName)}" href="data:text/markdown;charset=utf-8,${encodeURIComponent(selected.markdown.toWellFormed())}">下载 Markdown</a></div>
      <pre class="requirement-description">${escapeHtml(selected.markdown)}</pre>`);
  } else {
    target.insertAdjacentHTML('beforeend', `<h3>需求和验收标准</h3>
      <p class="requirement-description">${escapeHtml(task.summary || '暂无需求说明')}</p>
      ${task.criteria.length ? `<ol>${task.criteria.map(entry => `<li><strong>${escapeHtml(entry.title)}</strong><p>${escapeHtml(entry.criteria)}</p></li>`).join('')}</ol>` : '<p class="muted">暂无验收标准</p>'}
      ${canEdit && task.criteria.length < 50 ? `<details><summary>添加子任务</summary><form id="add-criterion">${criterionFields()}<button type="submit">保存子任务</button></form></details>` : ''}
      ${task.analysisRun && task.analysisRun.state !== 'complete' ? `<section class="analysis-workspace" id="analysis-detail" aria-label="技术分析" aria-live="polite">${analysisDetail(task)}</section>` : ''}
      <h3>关联仓库</h3><p>${escapeHtml(task.primary || '未绑定主仓库')}${task.repositories.filter(repo => repo !== task.primary).map(repo => ` · ${escapeHtml(repo)}`).join('')}</p>
      ${canEditRepos ? '<button type="button" id="edit-repositories">编辑仓库</button>' : ''}`);
    const add = $('add-criterion');
    if (add) dialog.onsubmit = event => {
      if (event.target !== add) return;
      event.preventDefault();
      const [criterion] = readCriteria(new FormData(add));
      if (!criterion.title || !criterion.criteria || task.analysisRun?.retryRequested) return;
      task.criteria.push(criterion);
      if (task.analysisRun?.state !== 'queued') {
        task.state = '待处理';
        task.attempted = false;
      }
      showDocument(task);
      render();
      target.querySelector('summary')?.focus();
    };
    if (canEditRepos) $('edit-repositories').onclick = () => editRepositories(task);
  }
  for (const button of target.querySelectorAll('[data-document-index]')) {
    button.onclick = () => {
      showDocument(task, tabs[Number(button.dataset.documentIndex)][0]);
      target.querySelector('[aria-pressed="true"]').focus();
    };
  }
}

function refreshDetail(task) {
  if (!dialog.open || detailTask !== task || !$('transition-history')) return;
  $('detail-status').textContent = detailStatus(task);
  $('transition-history').innerHTML = task.history.map(({ stage, actor }) =>
    `<li>${phaseName(stage)} · ${escapeHtml(actor)}</li>`).join('');
  dialog.querySelector('[data-action="delete"]').disabled = active.has(task.id);
  const selected = $('requirement-documents').querySelector('[aria-pressed="true"]');
  const browsingDocument = Number(selected?.dataset.documentIndex) > 0;
  const typing = document.activeElement?.matches('input, textarea, select');
  if (!browsingDocument && !typing) showDocument(task);
}

function editRepositories(task) {
  const registered = repositoryRegistry.entries();
  const checkboxes = registered.map(entry => `<label><input type="checkbox" name="related" value="${escapeHtml(entry.name)}"
    ${task.repositories.includes(entry.name) && task.primary !== entry.name ? 'checked' : ''}> ${escapeHtml(entry.name)}</label>`).join('');
  showDialog(form('编辑仓库', `<label for="edit-primary">主仓库</label><preview-choice id="edit-primary" name="primary" label="主仓库"></preview-choice>
    <fieldset><legend>其他关联仓库</legend>${checkboxes}</fieldset>
    ${task.analysisRun?.state === 'queued' ? '<label>分析工作区目录名<input name="directory" maxlength="80"></label>' : ''}`, '保存'), values => {
    const primary = values.get('primary');
    const related = values.getAll('related').filter(repo => repo !== primary);
    if (!primary && related.length) {
      $('form-error').textContent = '添加其他关联仓库前请选择主仓库';
      $('form-error').hidden = false;
      return;
    }
    const repositories = [primary, ...related].filter(Boolean);
    if (task.analysisRun?.state === 'queued') {
      const name = values.get('directory');
      const workspace = analysisWorkspace.plan(registered.filter(repo => repositories.includes(repo.name)), name);
      const previous = task.analysisRun.workspace.path;
      if (workspace.mode === 'linked') {
        const used = [...reservedAnalysisPaths].filter(path => path !== previous);
        const error = analysisWorkspace.nameError(name, workspace, [...used, ...registered.map(repo => repo.path)]);
        if (error) {
          $('form-error').textContent = error;
          $('form-error').hidden = false;
          return;
        }
      }
      reservedAnalysisPaths.delete(previous);
      if (workspace.mode === 'linked') reservedAnalysisPaths.add(workspace.path);
      task.analysisRun.workspace = workspace;
    }
    task.primary = primary;
    task.repositories = repositories;
    render();
    detail(task);
  });
  $('edit-primary').items = [['', '未绑定'], ...registered.map(entry => [entry.name, entry.name])];
  $('edit-primary').value = task.primary;
  const directory = dialog.querySelector('[name="directory"]');
  if (directory && task.analysisRun.workspace.mode === 'linked') directory.value = linkedName(task.analysisRun.workspace);
}

function deleteTask(task) {
  const detailWasOpen = dialog.open && detailTask === task;
  showDialog(form('删除需求', `<p>确定删除「${escapeHtml(task.title)}」？此操作无法撤销。</p>`, '删除', 'destructive'), () => {
    if (active.has(task.id)) {
      $('form-error').textContent = '需求正在执行，请等待执行结束后再删除。';
      $('form-error').hidden = false;
      return;
    }
    tasks.splice(tasks.indexOf(task), 1);
    if (task.analysisRun?.workspace.mode === 'linked') reservedAnalysisPaths.delete(task.analysisRun.workspace.path);
    for (let index = runs.length - 1; index >= 0; index--) if (runs[index].taskId === task.id) runs.splice(index, 1);
    selectedTasks.delete(task.id);
    closeAndRender();
    document.querySelector('[data-action="new"]').focus({ preventScroll: true });
    notify('已删除需求');
  });
  dialog.addEventListener('close', () => {
    if (!tasks.includes(task) || dialog.open) return;
    if (detailWasOpen) { detail(task); return; }
    (document.querySelector(`[data-action="more"][data-id="${task.id}"]`) ?? document.querySelector('[data-action="new"]')).focus({ preventScroll: true });
  }, { once: true });
}

document.addEventListener('click', event => {
  const button = event.target.closest('[data-action]')
    ?? event.target.closest('.task-card')?.querySelector('[data-action="toggle-task"]');
  if (!button) {
    if (event.target === dialog) dialog.close();
    return;
  }
  if (button.getAttribute('aria-disabled') === 'true') return;
  const { action: name, id = '' } = button.dataset;
  if (cardMenu.contains(button)) closeCardMenu(true);
  const task = tasks.find(item => item.id === Number(id));
  switch (name) {
    case 'more': openCardMenu(button, task); return;
    case 'withdraw': case 'hide': return;
    case 'delete': deleteTask(task); return;
    case 'close': dialog.close(); return;
    case 'detail': detail(task); return;
    case 'toggle-task': {
      const selected = !selectedTasks.delete(task.id);
      if (selected) selectedTasks.add(task.id);
      button.setAttribute('aria-pressed', String(selected));
      renderBulkCount();
      return;
    }
    case 'new': newRequirement(); return;
    case 'import': importTasks(); return;
    case 'refresh': notify('已刷新本页的示例数据'); break;
    case 'phase': phase = id; break;
    case 'grid': case 'list': view = name; break;
    case 'failed': onlyFailed = !onlyFailed; phase = ''; break;
    case 'multi': multi = !multi; selectedTasks.clear(); break;
    case 'bulk-exclude': case 'bulk-restore':
      for (const item of tasks) if (selectedTasks.has(item.id) && item.stage !== 'done') item.excluded = name === 'bulk-exclude';
      selectedTasks.clear();
      break;
    case 'select-stage':
      if (runners[id].state === 'running') return;
      if (chosenStages.has(id)) chosenStages.delete(id);
      else chosenStages.add(id);
      break;
    case 'select-all': {
      const available = availableStages();
      const allSelected = available.every(stage => chosenStages.has(stage));
      for (const stage of available) {
        if (allSelected) chosenStages.delete(stage);
        else chosenStages.add(stage);
      }
      break;
    }
    case 'start': (id ? [id] : selectedStages()).forEach(start); break;
    case 'stop': case 'stop-all': (id ? [id] : autoOrder).forEach(stop); break;
    case 'schedule': schedule(id); return;
    case 'exclude': task.excluded = !task.excluded; break;
    case 'run': case 'chat': case 'finalize':
      showDialog(form(triggerLabels[name], '<label>本轮补充说明<textarea name="input" maxlength="16000"></textarea></label>', triggerLabels[name]), values => {
        if (!canRun(task)) return;
        const input = values.get('input');
        if (task.stage === 'analysis' && task.analysisRun) {
          if (!hasCapacity(task.stage)) { notify('并发已满，请等待调用结束'); return; }
          beginAnalysis(task, Date.now(), input);
          closeAndRender();
        } else if (startRole(task, name, input)) closeAndRender();
      });
      return;
    case 'unblock': task.block = ''; break;
    case 'block':
      showDialog(form('标记阻塞', '<label>阻塞原因<textarea name="reason" required maxlength="1000"></textarea></label>', '标记阻塞'), values => {
        task.block = values.get('reason').trim();
        if (task.block) closeAndRender();
      });
      return;
    case 'open-analysis':
      if (task?.analysisRun?.sessionId) sendPreview('open', { id: task.analysisRun.sessionId });
      return;
    case 'retry':
      if (task.analysisRun && task.stage === 'analysis') { retryAnalysis(task); return; }
      if (canRun(task)) { const run = lastRun(task); startRole(task, run?.trigger ?? triggersFor(task)[0], run?.input ?? '', run?.binding); }
      break;
    case 'advance': {
      const next = advanceMilestones[task.stage];
      if (task.state !== '待确认' || !next || task.block) return;
      const advance = () => {
        transition(task, next);
        closeAndRender();
        notify(`已推进到${phaseName(task.stage)}`);
      };
      if (task.stage === 'audit') showDialog(form('查看审计结果', `<pre class="requirement-description">${escapeHtml(lastRun(task)?.result ?? '示例审计结果')}</pre>`, '确认推进'), advance);
      else advance();
      return;
    }
    case 'rework':
      showDialog(form('退回返工', '<label>返工原因<textarea name="reason" required maxlength="4000"></textarea></label>', '退回返工'), values => {
        if (!values.get('reason').trim()) {
          $('form-error').textContent = '请填写返工原因';
          $('form-error').hidden = false;
          return;
        }
        if (active.has(task.id) || task.block) {
          $('form-error').textContent = '需求正在执行，请等待执行结束后再退回。';
          $('form-error').hidden = false;
          return;
        }
        task.feedback = values.get('reason').trim();
        transition(task, returnMilestones[task.stage]);
        task.reworked = true;
        closeAndRender(); notify('已移至开发返工');
      });
      return;
    default:
      if (!name.startsWith('priority-') || !task) return;
      task.priority = priorities[Number(name.slice('priority-'.length))];

  }
  render();
});

document.addEventListener('change', event => {
  if (['limit', 'sort'].includes(event.target.id)) render();
});
$('search').addEventListener('input', render);
function retryAnalysis(task) {
  const run = task?.analysisRun;
  if (task?.stage !== 'analysis' || task.block || !run || !['failed', 'interrupted'].includes(run.state)) return;
  task.state = '待处理';
  task.updated = Date.now();
  run.retryRequested = true;
  updateAnalysis(task, 'queued');
  tick();
  render();
}

function beginAnalysis(task, time, input = '') {
  const run = task.analysisRun;
  run.sessionId ??= nextAnalysisSession++;
  run.attempt += 1;
  const binding = run.retryRequested ? lastRun(task)?.binding : undefined;
  run.retryRequested = false;
  const attempt = startRole(task, 'run', input, binding, time);
  Object.assign(attempt, { analysis: true, ends: time + 2200, fail: failNextPreparation });
  refreshDetail(task);
  failNextPreparation = false;
  task.state = '执行中';
  task.updated = time;
  updateAnalysis(task, 'preparing');
}

function repositoryBusy(task, automaticAnalysis) {
  const repos = automaticAnalysis || task.stage === 'analysis' ? task.repositories : [task.primary].filter(Boolean);
  return [...active].some(([taskId, running]) => {
    const activeTask = tasks.find(item => item.id === taskId);
    const occupied = running.stage === 'analysis' ? activeTask.repositories : [activeTask.primary];
    return repos.some(repo => occupied.includes(repo));
  });
}

function allowsAutomaticInitial(task) {
  return allowsAutomation('analysis') && !task.excluded && runners.analysis.state !== 'draining';
}

if (embeddedPreview) {
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.data?.channel !== previewChannel) return;
    const { type, id, enabled } = event.data;
    if (type === 'simulate-failure') { failNextPreparation = enabled === true; return; }
    const task = tasks.find(item => item.id === id);
    if (!task) return;
    if (type === 'retry') retryAnalysis(task);
    if (type === 'requirement') {
      if (dialog.open && detailTask === task && $('detail-status')) {
        $('dialog-title').focus({ preventScroll: true });
        return;
      }
      if (location.hash && location.hash !== '#board') {
        window.addEventListener('hashchange', () => detail(task), { once: true });
        location.hash = '#board';
      } else detail(task);
    }
  });
}

function tick() {
  let changed = false;
  const time = Date.now();
  for (const [id, current] of active) {
    if (current.ends > time) continue;
    const task = tasks.find(item => item.id === id);
    if (current.analysis && task.analysisRun.state === 'preparing' && !current.fail) {
      current.ends = time + 8000;
      updateAnalysis(task, 'running');
    } else settle(id);
    changed = true;
  }
  const due = [...scheduleRules].filter(([, rule]) => rule.next <= time)
    .sort(([, a], [, b]) => a.next - b.next || Number(a.kind === 'drain') - Number(b.kind === 'drain'));
  for (const [id, rule] of due) {
    if (rule.kind === 'start') start(rule.stage);
    else runners[rule.stage].state = 'draining';
    if (rule.repeat === 'daily') rule.next = nextDaily(rule.at, time);
    else scheduleRules.delete(id);
    changed = true;
  }
  if (due.length && dialog.open && dialog.classList.contains('schedule-dialog')) renderScheduleList();
  for (const task of [...tasks].sort(priorityOrder)) {
    const stage = task.stage;
    if (!runners[stage] || task.block || active.has(task.id) || !hasCapacity(stage)) continue;
    const analysis = stage === 'analysis' ? task.analysisRun : undefined;
    const initial = analysis?.state === 'queued';
    if (initial) {
      if (!analysis.retryRequested && !allowsAutomaticInitial(task)) continue;
      if (repositoryBusy(task, true)) continue;
      beginAnalysis(task, time);
    } else {
      const role = milestoneRole(stage);
      const trigger = ['design', 'acceptance'].includes(role) ? 'finalize' : 'run';
      const binding = bindingFor(stage, trigger);
      const ready = stage === 'done'
        ? task.primary && task.criteria.length && !repositoryBusy(task, false) && !runs.some(run => run.taskId === task.id && run.stage === stage)
        : !task.attempted && canRun(task);
      if (!allowsAutomation(stage) || task.excluded || runners[stage].state !== 'running' || !ready || !binding
          || (stage === 'design' && task.flow?.designMode !== 'automatic')
          || (stage === 'audit' && task.flow?.audit === false)) continue;
      startRole(task, trigger, '', binding, time);
    }
    changed = true;
  }
  if (changed) render();
}
document.addEventListener('pipeline-quota-change', render);
document.addEventListener('pipeline-node-automation-change', () => { tick(); render(); });
render();
setInterval(tick, 1000);
