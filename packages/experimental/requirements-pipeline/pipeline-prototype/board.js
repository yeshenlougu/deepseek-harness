const phases = [
  ['analysis', '待技术分析', '#64748b'],
  ['design', '待设计', '#8654e8'],
  ['dev', '待开发', '#615df0'],
  ['rework', '开发返工', '#ef4756'],
  ['audit', '待审计', '#eea118'],
  ['accept', '待验收', '#f48037'],
  ['done', '已完成', '#1fa956'],
];
const autoOrder = ['audit', 'rework', 'dev', 'analysis'];
const autoStages = phases.filter(([id]) => autoOrder.includes(id));
const authors = ['林晓', '周宁', '陈一'];
let nextId = 9;
const now = Date.now();
const sample = (id, stage, title, summary, author, state, days, extra = {}) => ({
  id, stage, title, summary, author: authors[author], state,
  updated: now - days * 86_400_000, excluded: false, hidden: false, attempted: state !== '待处理',
  history: [...(fixtureHistory[stage] ?? [])], ...extra,
});
const fixtureHistory = {
  audit: ['analysis', 'design', 'dev'],
  accept: ['analysis', 'design', 'dev', 'audit'],
  done: ['analysis', 'design', 'dev', 'audit', 'accept'],
};
const tasks = [
  sample(1, 'analysis', '统一通知记录查询条件', '梳理通知渠道、查询时间和接收方条件，统一管理端的查询规则。', 0, '待处理', 3, { excluded: true }),
  sample(2, 'analysis', '补充消息发送状态筛选', '新增发送中、发送成功和发送失败筛选，验证空结果提示。', 1, '待处理', 3, { excluded: true }),
  sample(3, 'audit', '优化服务参数批量查询', '合并批量请求，补齐异常参数与空结果的验证记录。', 2, '待处理', 0),
  sample(4, 'accept', '查看离线任务同步记录', '在同步入口查看最近一次同步时间和记录，检查失败后的提示。', 0, '上次中断', 2, { reworked: true }),
  sample(5, 'accept', '增加客户标签筛选条件', '增加常用标签筛选项，验证筛选后的列表和清空操作。', 1, '待确认', 1),
  sample(6, 'done', '补全业务详情的证件类型展示', '在业务详情显示已录入的证件类型，校验历史数据的兼容展示。', 2, '已完成', 2, { reworked: true }),
  sample(7, 'done', '完善标签启停配置', '确认标签停用后可重新启用，检查历史关联和筛选行为。', 1, '已完成', 1),
  sample(8, 'done', '优化任务列表的空状态', '为空列表增加说明和返回筛选入口，统一布局间距。', 0, '已完成', 1),
];
const runners = Object.fromEntries(autoOrder.map(id => [id, {
  state: 'stopped', started: null, processed: 0,
}]));
const scheduleRules = new Map();
const scheduleKinds = { start: { label: '开启自动运行', at: '21:00' }, drain: { label: '定时排空', at: '06:00' } };
let nextRuleId = 1;
const active = new Map();
const reservedAnalysisPaths = new Set();
let nextAnalysisSession = 1;
const embeddedPreview = document.documentElement.hasAttribute('data-shell-preview') && window.parent !== window;
const previewChannel = 'pipeline-analysis-preview';
const analysisLabels = { queued: '等待工作区', preparing: '准备工作区', running: '分析中', failed: '工作区准备失败', interrupted: '分析已中断', complete: '分析完成' };
let failNextPreparation = false;
let detailTask = null;
const chosenStages = new Set(['analysis', 'dev', 'audit']);
const selectedTasks = new Set();
let phase = '';
let view = 'grid';
let onlyFailed = false;
let multi = false;
let dragId = null;
let noticeTimer;
const $ = id => document.getElementById(id);
const dialog = $('dialog');
const cardMenu = $('card-menu');
let menuTrigger = null;
let showHidden = false;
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
$('author').insertAdjacentHTML('beforeend', authors.map(author => `<option>${author}</option>`).join(''));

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
  return task.hidden === showHidden && (!$('author').value || task.author === $('author').value)
    && (!onlyFailed || ['上次中断', '执行失败'].includes(task.state))
    && (!query || `${task.title} ${task.summary} ${task.id} ${task.repositories?.join(' ') ?? ''}`.toLocaleLowerCase().includes(query));
}

function runnerControls(id, compact) {
  const run = runners[id];
  const link = compact ? 'button' : 'link-button';
  const count = workIn(id).length;
  return [
    run.state === 'running' ? action(compact ? `停止取新（${count}）` : '停止读取新任务', 'stop', id, `${link} caution`) : '',
    run.state !== 'stopped' ? action('强制停止', 'force', id, `${link} danger`) : action('启动', 'start', id, `${link} ${compact ? 'primary' : ''}`),
  ].join('');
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
  const next = rulesFor(id).reduce((first, rule) => !first || rule.next < first.next ? rule : first, null);
  const capacity = pipelineSettings.quotas[id];
  const age = run => Math.floor((Date.now() - run.started) / 1000);
  return `<article class="run-card"><div class="run-head">${dot(run.state === 'running' ? 'var(--green)' : 'var(--muted)')}<h3>${phaseName(id)}</h3><span class="tag ${run.state === 'running' ? 'running' : ''}">${runnerLabel[run.state]}</span></div>
    <div class="run-actions">${runnerControls(id, false)}</div>
    ${jobs.length ? jobs.map(([taskId, current]) => `<div class="live-task"><div class="task-line"><strong>正在处理 · ${escapeHtml(tasks.find(task => task.id === taskId).title)}</strong>${action('查看详情', 'detail', taskId, 'link-button')}</div><span class="run-note">处理工具结果 · 已用时 ${Math.floor(age(current) / 60)} 分 ${age(current) % 60} 秒</span><span class="run-note">0 秒前有输出</span></div>`).join('') : `<p class="run-note">${run.state === 'running' ? '扫描中…' : '当前没有活动自动调用'}</p>`}
    ${next ? `<p class="run-note">${scheduleKinds[next.kind].label} · ${stamp(next.next)}</p>` : ''}
    <div class="run-stats"><span>已处理 ${run.processed} 个</span><span>并发 ${jobs.length}/${capacity}</span>${run.started ? `<time title="本次启动时间">${stamp(run.started)}</time>` : ''}</div></article>`;
}

function renderCard(task, label, canReorder) {
  const stateTag = task.excluded ? '<span class="tag alert">已排除</span>' : task.state === '待处理' || task.stage === 'done' ? '' : `<span class="tag ${task.state === '执行中' ? 'running' : 'alert'}">${task.state}</span>`;
  const title = multi
    ? action(escapeHtml(task.title), 'toggle-task', task.id, 'link-button', `aria-pressed="${selectedTasks.has(task.id)}"`)
    : action(escapeHtml(task.title), 'detail', task.id, 'link-button');
  return `<article class="task-card" data-task="${task.id}" data-excluded="${task.excluded}" draggable="${canReorder}">
    <div class="card-heading"><h3>${title}</h3><span class="tag">${label}</span>${action(glyph('ellipsis-outline'), 'more', task.id, 'card-more', `aria-label="更多操作：${escapeHtml(task.title)}" aria-haspopup="menu" aria-expanded="false" aria-controls="card-menu"`)}</div>
    <div>${stateTag}${task.reworked ? '<span class="tag alert">开发返工过</span>' : ''}</div>
    <p class="card-meta">${date(task.updated)} · ${escapeHtml(task.author)}${task.priority ? ` · ${escapeHtml(task.priority)}` : ''}</p>
    <p class="task-summary">${escapeHtml(task.summary) || '暂无需求说明'}</p>
    <div class="card-actions">
    ${task.stage === 'accept' && task.state === '待确认' ? action('通过验收', 'advance', task.id, 'link-button success') : ''}
    ${task.stage === 'accept' || task.stage === 'audit' ? (task.state !== '执行中' ? action('退回返工', 'rework', task.id, 'link-button danger') : '') : ''}
    ${task.stage !== 'done' ? action(task.excluded ? '恢复' : '排除', 'exclude', task.id, `link-button ${task.excluded ? 'success' : ''}`) : ''}</div></article>`;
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
  const options = [
    ['撤回上一阶段', 'withdraw', unavailable || (!task.history.length ? '尚未流转到其他阶段' : '')],
    task.hidden ? ['取消隐藏', 'unhide'] : ['隐藏', 'hide'],
    ['删除', 'delete', unavailable],
  ];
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
  return autoStages.map(([id]) => id).filter(id => runners[id].state === 'stopped');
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

  const monitored = autoOrder.filter(id => runners[id].state !== 'stopped' || rulesFor(id).length);
  const activeCount = monitored.filter(id => runners[id].state !== 'stopped').length;
  $('stop-all').hidden = !autoOrder.some(id => runners[id].state === 'running');
  $('force-all').hidden = monitored.length === 0;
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
  closeMenuOnLayoutChange();
  const focused = document.activeElement;
  const focusWasInMonitor = focused?.closest('#run-grid');
  const focusQuery = focused?.matches('[data-action]') ? `[data-action="${focused.dataset.action}"][data-id="${focused.dataset.id ?? ''}"]` : '';
  const filtered = tasks.filter(displayMatch);
  $('phase-filters').innerHTML = [['', '全部', '#64748b'], ...phases].map(([id, label, color]) => `<button type="button" class="phase-pill" aria-pressed="${phase === id}" data-action="phase" data-id="${id}">${dot(color)}${label} ${id ? filtered.filter(task => task.stage === id).length : filtered.length}</button>`).join('');
  renderAutomation(focused);
  $('multi').setAttribute('aria-pressed', multi);
  $('failed').setAttribute('aria-pressed', onlyFailed);
  $('hidden-view').setAttribute('aria-pressed', showHidden);
  $('grid-view').setAttribute('aria-pressed', view === 'grid');
  $('list-view').setAttribute('aria-pressed', view === 'list');
  $('bulk').hidden = !multi;
  renderBulkCount();
  $('lanes').classList.toggle('list-mode', view === 'list');
  const manual = $('sort').value === 'manual';
  $('order-hint').lastChild.textContent = manual ? ' 拖拽任务卡片可调整列内执行顺序，位置靠上的合格任务优先取用。也可从卡片详情上移或下移。' : ' 当前按更新时间查看。切回「按执行顺序」可拖拽调整自动运行的取用顺序。';
  const limit = Number($('limit').value);
  $('lanes').innerHTML = phases.filter(([id]) => !phase || id === phase).map(([id, label, color]) => {
    const cards = filtered.filter(task => task.stage === id);
    if (!manual) cards.sort((a, b) => b.updated - a.updated);
    const shown = limit < 0 ? cards : cards.slice(0, limit);
    return `<section class="lane" style="--phase:${color}" aria-label="${label}"><header><h2 class="lane-title">${dot(color)}${label}${laneScheduleButton(id)}<span class="lane-count">${cards.length}</span></h2>${runners[id] ? `<div class="lane-tools">${runnerControls(id, true)}</div>` : ''}</header><div class="card-stack">${shown.map(task => renderCard(task, label, manual && view === 'grid' && !multi)).join('') || '<p class="empty-lane">暂无匹配需求</p>'}${shown.length < cards.length ? `<p class="empty-lane">另有 ${cards.length - shown.length} 条</p>` : ''}</div></section>`;
  }).join('');
  if (focusQuery && !focused.isConnected && !dialog.open) {
    const replacement = document.querySelector(focusQuery);
    (replacement ?? (focusWasInMonitor ? $('auto-title') : null))?.focus({ preventScroll: true });
  }
}

function start(id) {
  const run = runners[id];
  if (run.state !== 'stopped') return;
  Object.assign(run, { state: 'running', processed: 0, started: Date.now() });
}

function stop(id) {
  const run = runners[id];
  if (run.state === 'running') run.state = workIn(id).length ? 'draining' : 'stopped';
}

function transition(task, stage, withdrawing = false) {
  if (withdrawing) task.history.pop();
  else task.history.push(task.stage);
  task.stage = stage;
  task.state = stage === 'done' ? '已完成' : '待处理';
  task.attempted = stage === 'done';
  task.updated = Date.now();
}

function settle(id, forced) {
  const task = tasks.find(item => item.id === id);
  const stage = task.stage;
  const run = runners[stage];
  const activeRun = active.get(id);
  active.delete(id);
  if (activeRun.analysis) {
    const failed = !forced && activeRun.fail;
    task.updated = Date.now();
    task.state = failed ? '执行失败' : forced ? '上次中断' : '待确认';
    if (!failed && !forced && !task.excluded) transition(task, 'design');
    updateAnalysis(task, failed ? 'failed' : forced ? 'interrupted' : 'complete');
  } else {
    run.processed += 1;
    task.state = forced ? '上次中断' : '待确认';
    task.updated = Date.now();
    if (!forced && !task.excluded && task.stage !== 'audit') {
      transition(task, task.stage === 'analysis' ? 'design' : 'audit');
    }
  }
  if (run.state === 'draining' && !workIn(stage).length) run.state = 'stopped';
}

function force(stages) {
  const count = stages.reduce((total, stage) => total + workIn(stage).length, 0);
  const plans = [...scheduleRules].filter(([, rule]) => stages.includes(rule.stage));
  showDialog(form('确认强制停止', `<p>${stages.map(phaseName).join('、')}</p><p>将停止取新、取消 ${count} 个活动自动调用和 ${plans.length} 条定时规则。</p>`, '强制停止'), () => {
    for (const [ruleId] of plans) scheduleRules.delete(ruleId);
    for (const id of stages) {
      runners[id].state = 'stopped';
      for (const [taskId] of workIn(id)) settle(taskId, true);
    }
    closeAndRender();
    notify('已强制停止所选阶段的自动运行');
  });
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
  const options = phases.map(([id, label]) => `<option value="${id}">${label}</option>`).join('');
  const trigger = stage ? `.lane-schedule[data-id="${stage}"]` : '#schedule';
  let kind = 'start';
  let repeat = 'daily';
  const times = Object.fromEntries(Object.entries(scheduleKinds).map(([id, info]) => [id, info.at]));
  showDialog(`<header class="schedule-header"><h2 id="dialog-title">定时调度</h2>${action(glyph('close-outline'), 'close', '', 'schedule-close', 'aria-label="关闭定时调度" title="关闭"')}</header>
    <select id="schedule-filter" aria-label="筛选列" autofocus><option value="">筛选列</option>${options}</select>
    <div id="schedule-rules"></div>
    <section class="schedule-editor" aria-labelledby="schedule-heading">
      <header class="schedule-header"><h3 id="schedule-heading">新增规则</h3><button type="button" id="schedule-toggle" class="link-button" aria-expanded="true" aria-controls="schedule-form">收起</button></header>
      <form id="schedule-form">
        <div class="schedule-row">
          <div class="schedule-field"><label for="schedule-stage">列</label><select id="schedule-stage" name="stage">${options}</select></div>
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

function appendNewTasks(items) {
  tasks.push(...items);
  phase = items[0].stage;
  showHidden = false;
  $('author').value = '';
  $('search').value = '';
  onlyFailed = false;
  closeAndRender();
}

function importTasks() {
  showDialog(form('导入需求', '<label>需求标题（每行一条）<textarea name="titles" rows="6" required></textarea></label>', '导入'), values => {
    const titles = values.get('titles').split(/\r?\n/).map(title => title.trim()).filter(Boolean);
    if (!titles.length || titles.some(title => title.length > 200)) {
      $('form-error').textContent = '每条需求须有标题，最多 200 字';
      $('form-error').hidden = false;
      return;
    }
    appendNewTasks(titles.map(title => sample(nextId++, 'analysis', title, '', 0, '待处理', 0, { excluded: true, updated: Date.now() })));
    notify(`已导入 ${titles.length} 条示例需求`);
  });
}

function newRequirement() {
  const attachments = [];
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
          <button type="button" id="req-images-button">${glyph('paperclip-outline')}添加图片</button><input id="req-images" type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp" multiple hidden>
        </div>
        <textarea id="req-summary" name="summary" maxlength="16000" placeholder="Markdown 格式的需求描述，支持粘贴图片"></textarea>
        <p class="muted requirement-feedback" id="req-feedback" role="status" hidden></p>
      </div></div>
      <div class="requirement-row"><label for="req-priority">优先级</label><select id="req-priority" name="priority">${priorities.map(label => `<option${label === '普通' ? ' selected' : ''}>${label}</option>`).join('')}</select></div>
      <div class="requirement-row" role="group" aria-labelledby="req-repo-label"><span id="req-repo-label">关联仓库</span><div class="requirement-repos">
        <div class="controls requirement-options">${registered.map(({ name }) => `<label><input type="checkbox" name="repositories" value="${escapeHtml(name)}">${escapeHtml(name)}</label>`).join('')}</div>
        <p class="muted">可多选。主仓库用于设计及后续阶段。</p>
        <div class="requirement-primary" id="req-primary-row" hidden><label for="req-primary">主仓库</label><select id="req-primary" name="primary" disabled></select></div>
      </div></div>
      <div class="requirement-row" role="group" aria-labelledby="req-flow-label"><span id="req-flow-label">流程档位</span><div class="requirement-flow">
        <div class="requirement-flow-row"><label for="req-analysis">技术分析</label><input class="requirement-switch" id="req-analysis" name="analysis" type="checkbox" role="switch"${defaults.analysis ? ' checked' : ''}></div>
        <div class="requirement-flow-row" role="group" aria-labelledby="req-design-label"><span id="req-design-label">设计方式</span><div class="controls requirement-options">
          <label><input name="design" type="radio" value="interactive"${defaults.design === 'interactive' ? ' checked' : ''}>交互设计（和我聊）</label>
          <label><input name="design" type="radio" value="automatic"${defaults.design === 'automatic' ? ' checked' : ''}>自动设计（AI 直接出图）</label>
        </div></div>
        <div class="requirement-flow-row"><label for="req-audit">自动审计</label><input class="requirement-switch" id="req-audit" name="audit" type="checkbox" role="switch"${defaults.audit ? ' checked' : ''}></div>
      </div></div>
      <div class="requirement-row" id="req-workspace-row"><span>分析工作区</span><div class="analysis-workspace">
        <div id="req-workspace-name-row" hidden><label for="req-workspace">目录名</label><input id="req-workspace" name="workspace" maxlength="80" placeholder="例如 批量查询" aria-describedby="req-workspace-error"><p id="req-workspace-error" role="alert" hidden></p></div>
        <div id="req-workspace-preview" aria-live="polite"></div>
      </div></div>
    </div>
    <footer class="controls requirement-actions">${action('取消', 'close')}<button class="button primary" type="submit">创建</button></footer>
  </form>`, values => {
    const title = values.get('title').trim();
    if (!title || /[<>:"/\\|?*\u0000-\u001f]|\.$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(title) || title === '..') {
      titleField.setCustomValidity('请输入可用作目录名的需求名');
      titleField.reportValidity();
      return;
    }
    const analysis = values.has('analysis');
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
    const images = attachments.filter(image => summary.includes(`](${image.ref})`));
    const item = sample(nextId++, analysis ? 'analysis' : 'design', title, summary, 0, '待处理', 0, {
      priority: values.get('priority'), repositories: values.getAll('repositories'), primary: values.get('primary'),
      analysis, design: values.get('design'), autoAudit: values.has('audit'), images, updated: Date.now(),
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
  const imageInput = $('req-images');
  const primary = $('req-primary');
  const feedback = $('req-feedback');
  const report = message => {
    feedback.textContent = message;
    feedback.hidden = !message;
  };

  titleField.addEventListener('input', () => titleField.setCustomValidity(''));
  const workspaceName = $('req-workspace');
  const workspaceError = $('req-workspace-error');
  const analysisSwitch = $('req-analysis');

  function showWorkspaceError(message) {
    workspaceError.textContent = message;
    workspaceError.hidden = !message;
    if (message) workspaceName.setAttribute('aria-invalid', 'true');
    else workspaceName.removeAttribute('aria-invalid');
  }

  function updateWorkspace() {
    const workspace = analysisWorkspace.plan(selectedEntries(new FormData(formElement)), workspaceName.value);
    const linked = analysisSwitch.checked && workspace.mode === 'linked';
    $('req-workspace-row').hidden = !analysisSwitch.checked;
    $('req-workspace-name-row').hidden = workspaceName.disabled = !linked;
    $('req-workspace-preview').innerHTML = workspaceMarkup(workspace);
    showWorkspaceError('');
  }
  workspaceName.addEventListener('input', updateWorkspace);
  analysisSwitch.addEventListener('change', updateWorkspace);
  formElement.addEventListener('change', event => {
    if (event.target.name !== 'repositories') return;
    const selected = [...formElement.querySelectorAll('input[name="repositories"]:checked')].map(input => input.value);
    const previousPrimary = primary.value;
    primary.replaceChildren(...selected.map(repo => new Option(repo, repo)));
    primary.value = selected.includes(previousPrimary) ? previousPrimary : (selected[0] ?? '');
    primary.disabled = !selected.length;
    $('req-primary-row').hidden = !selected.length;
    updateWorkspace();
  });
  updateWorkspace();
  const markdownButton = $('req-markdown-button');
  const submitButton = formElement.querySelector('button[type="submit"]');
  markdownButton.addEventListener('click', () => markdown.click());
  $('req-images-button').addEventListener('click', () => imageInput.click());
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

  function insertImages(files) {
    const images = files.filter(file => /^image\/(?:png|jpeg|gif|webp|avif|bmp)$/.test(file.type));
    if (!images.length) { report('请选择 PNG、JPEG、GIF、WebP、AVIF 或 BMP 图片'); return; }
    const links = images.map((_, index) => `![图片](${`attachment-${attachments.length + index + 1}`})`).join('\n');
    const text = `\n${links}\n`;
    if (editor.value.length - (editor.selectionEnd - editor.selectionStart) + text.length > editor.maxLength) {
      report('插入图片后描述将超过 16,000 字符');
      return;
    }
    const offset = attachments.length;
    attachments.push(...images.map((file, index) => ({ name: file.name || `图片 ${offset + index + 1}`, ref: `attachment-${offset + index + 1}`, url: URL.createObjectURL(file) })));
    editor.setRangeText(text, editor.selectionStart, editor.selectionEnd, 'end');
    report(`已添加 ${images.length} 张图片`);
    editor.focus();
  }

  imageInput.addEventListener('change', () => {
    if (imageInput.files.length) insertImages([...imageInput.files]);
    imageInput.value = '';
  });
  editor.addEventListener('paste', event => {
    const files = [...event.clipboardData.files].filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    insertImages(files);
  });
  dialog.addEventListener('close', () => {
    for (const image of attachments) {
      if (!tasks.some(task => task.images?.includes(image))) URL.revokeObjectURL(image.url);
    }
  }, { once: true });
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
    ${embeddedPreview && run.sessionId ? action('打开分析会话', 'open-analysis', task.id) : ''}</div>`;
}

function updateAnalysis(task, state) {
  const run = task.analysisRun;
  run.state = state;
  if (run.sessionId) {
    sendPreview('session', { session: {
      id: run.sessionId, requirementId: task.id, title: task.title, summary: task.summary,
      repositories: task.repositories, workspace: run.workspace, state, label: analysisLabels[state], attempt: run.attempt,
    } });
  }
  const panel = dialog.open && detailTask === task ? $('analysis-detail') : null;
  if (panel) {
    const focus = panel.contains(document.activeElement) ? document.activeElement.dataset.action : null;
    panel.innerHTML = analysisDetail(task);
    if (focus) (panel.querySelector(`[data-action="${focus}"]`) ?? panel.querySelector('button') ?? dialog.querySelector('[data-action="close"]')).focus();
    $('detail-status').textContent = detailStatus(task);
    const advance = $('detail-advance');
    if (advance) advance.hidden = task.state !== '待确认';
  }
}

const detailStatus = task => `${phaseName(task.stage)} · ${task.state} · ${task.author} · ${date(task.updated)}`;

function detail(task) {
  const siblings = tasks.filter(item => item.stage === task.stage);
  const index = siblings.indexOf(task);
  const settings = task.repositories ? `<dl class="requirement-detail-meta">
    <dt>优先级</dt><dd>${escapeHtml(task.priority)}</dd>
    <dt>主仓库</dt><dd>${escapeHtml(task.primary || '未绑定')}</dd>
    <dt>其他关联仓库</dt><dd>${escapeHtml(task.repositories.filter(repo => repo !== task.primary).join('、') || '无')}</dd>
    <dt>流程档位</dt><dd>技术分析${task.analysis ? '开启' : '跳过'} · ${task.design === 'interactive' ? '交互设计' : '自动设计'} · 自动审计${task.autoAudit ? '开启' : '关闭'}</dd>
  </dl>` : '';
  const images = (task.images ?? []).map(image => `<figure class="requirement-image"><img src="${escapeHtml(image.url)}" alt="${escapeHtml(image.name)}"><figcaption>${escapeHtml(image.name)}</figcaption></figure>`).join('');
  detailTask = task;
  showDialog(`<h2 id="dialog-title" tabindex="-1" autofocus>${escapeHtml(task.title)}</h2><p class="muted" id="detail-status">${escapeHtml(detailStatus(task))}</p><p class="requirement-description">${escapeHtml(task.summary || '暂无需求说明')}</p>${images}${settings}
    ${task.analysisRun ? `<section class="analysis-workspace" id="analysis-detail" aria-label="技术分析" aria-live="polite">${analysisDetail(task)}</section>` : ''}
    ${task.excluded ? '<p>已排除自动运行</p>' : ''}<div class="controls dialog-actions">
    ${index > 0 ? action('上移', 'move-up', task.id) : ''}${index < siblings.length - 1 ? action('下移', 'move-down', task.id) : ''}
    ${task.state === '上次中断' && !(task.analysisRun && task.stage === 'analysis') ? action('重试', 'retry', task.id, 'button primary') : ''}
    ${(task.analysisRun && task.stage === 'analysis') || task.state === '待确认' ? action(task.stage === 'accept' ? '通过验收' : '确认推进', 'advance', task.id, 'button primary', `id="detail-advance"${task.state !== '待确认' ? ' hidden' : ''}`) : ''}
    ${action('关闭', 'close')}</div>`);
}

function move(task, target, position) {
  tasks.splice(tasks.indexOf(task), 1);
  tasks.splice(tasks.indexOf(target) + Number(position === 'after'), 0, task);
  render();
  notify('已更新本列执行顺序');
}

function deleteTask(task) {
  showDialog(form('删除需求', `<p>确定删除「${escapeHtml(task.title)}」？此操作无法撤销。</p>`, '删除', 'destructive'), () => {
    if (active.has(task.id)) {
      $('form-error').textContent = '需求正在执行，请等待执行结束后再删除。';
      $('form-error').hidden = false;
      return;
    }
    tasks.splice(tasks.indexOf(task), 1);
    if (task.analysisRun?.sessionId) sendPreview('remove', { id: task.analysisRun.sessionId });
    selectedTasks.delete(task.id);
    for (const image of task.images ?? []) URL.revokeObjectURL(image.url);
    closeAndRender();
    $('hidden-view').focus({ preventScroll: true });
    notify('已删除需求');
  });
  dialog.addEventListener('close', () => {
    if (!tasks.includes(task) || dialog.open) return;
    (document.querySelector(`[data-action="more"][data-id="${task.id}"]`) ?? $('hidden-view')).focus({ preventScroll: true });
  }, { once: true });
}

document.addEventListener('click', event => {
  const button = event.target.closest('[data-action]')
    ?? event.target.closest('.task-card')?.querySelector('[data-action="toggle-task"]');
  if (!button) {
    if (event.target === dialog) dialog.close();
    return;
  }
  const { action: name, id = '' } = button.dataset;
  const task = tasks.find(item => item.id === Number(id));
  switch (name) {
    case 'more': openCardMenu(button, task); return;
    case 'withdraw': case 'hide': case 'unhide': case 'delete': {
      if (!menuTrigger || button.getAttribute('aria-disabled') === 'true') return;
      closeCardMenu(true);
      if (name === 'delete') { deleteTask(task); return; }
      if (name === 'withdraw') {
        const previous = task.history.at(-1);
        if (!previous || active.has(task.id)) return;
        transition(task, previous, true);
        if (phase) phase = previous;
        render();
        if (document.activeElement === document.body) $('phase-filters').querySelector('[aria-pressed="true"]').focus();
        notify(`已撤回到${phaseName(previous)}`);
        return;
      }
      task.hidden = name === 'hide';
      selectedTasks.delete(task.id);
      render();
      $('hidden-view').focus({ preventScroll: true });
      notify(task.hidden ? '已隐藏需求，可在「已隐藏」中恢复显示' : '已恢复显示需求');
      return;
    }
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
    case 'hidden-view': showHidden = !showHidden; phase = ''; onlyFailed = false; selectedTasks.clear(); break;
    case 'multi': multi = !multi; selectedTasks.clear(); break;
    case 'bulk-exclude': case 'bulk-restore':
      for (const item of tasks) if (selectedTasks.has(item.id) && item.stage !== 'done') item.excluded = name === 'bulk-exclude';
      selectedTasks.clear();
      break;
    case 'select-stage':
      if (runners[id].state !== 'stopped') return;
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
    case 'force': case 'force-all': force(id ? [id] : autoOrder); return;
    case 'schedule': schedule(id); return;
    case 'exclude': task.excluded = !task.excluded; break;
    case 'move-up': case 'move-down': {
      const siblings = tasks.filter(item => item.stage === task.stage);
      const target = siblings[siblings.indexOf(task) + (name === 'move-up' ? -1 : 1)];
      if (target) move(task, target, name === 'move-up' ? 'before' : 'after');
      detail(task);
      return;
    }
    case 'open-analysis':
      if (task?.analysisRun?.sessionId) sendPreview('open', { id: task.analysisRun.sessionId });
      return;
    case 'retry':
      if (task.analysisRun && task.stage === 'analysis') { retryAnalysis(task); return; }
      task.state = '待处理';
      task.attempted = true;
      dialog.close();
      notify('预览中已登记重试请求');
      break;
    case 'advance': {
      const next = ({ analysis: 'design', dev: 'audit', rework: 'audit', audit: 'accept', accept: 'done' })[task.stage];
      if (task.state !== '待确认' || !next) return;
      transition(task, next);
      if (dialog.open) dialog.close();
      notify(`已推进到${phaseName(task.stage)}`);
      break;
    }
    case 'rework':
      showDialog(form('退回返工', '<label>返工原因<textarea name="reason" required maxlength="4000"></textarea></label>', '退回返工'), values => {
        if (!values.get('reason').trim()) {
          $('form-error').textContent = '请填写返工原因';
          $('form-error').hidden = false;
          return;
        }
        if (active.has(task.id)) {
          $('form-error').textContent = '需求正在执行，请等待执行结束后再退回。';
          $('form-error').hidden = false;
          return;
        }
        transition(task, 'rework');
        task.reworked = true;
        closeAndRender(); notify('已移至开发返工');
      });
      return;
    default: return;
  }
  render();
});

document.addEventListener('change', event => {
  if (['author', 'limit', 'sort'].includes(event.target.id)) render();
});
$('search').addEventListener('input', render);
$('lanes').addEventListener('dragstart', event => {
  const card = event.target.closest('.task-card[draggable="true"]');
  if (!card) return;
  dragId = Number(card.dataset.task);
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', String(dragId));
});
function dropPair(event) {
  const source = tasks.find(task => task.id === dragId);
  const card = event.target.closest('.task-card');
  const target = tasks.find(task => task.id === Number(card?.dataset.task));
  return source && target && source !== target && source.stage === target.stage ? { source, target, card } : null;
}
$('lanes').addEventListener('dragover', event => {
  document.querySelector('.drop-target')?.classList.remove('drop-target');
  const pair = dropPair(event);
  if (!pair) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  pair.card.classList.add('drop-target');
});
$('lanes').addEventListener('dragleave', event => {
  const card = event.target.closest('.drop-target');
  if (card && !card.contains(event.relatedTarget)) card.classList.remove('drop-target');
});
$('lanes').addEventListener('drop', event => {
  const pair = dropPair(event);
  if (!pair) return;
  event.preventDefault();
  const box = pair.card.getBoundingClientRect();
  move(pair.source, pair.target, event.clientY > box.top + box.height / 2 ? 'after' : 'before');
  dragId = null;
});
$('lanes').addEventListener('dragend', () => {
  dragId = null;
  document.querySelector('.drop-target')?.classList.remove('drop-target');
});

function retryAnalysis(task) {
  const run = task?.analysisRun;
  if (task?.stage !== 'analysis' || !run || !['failed', 'interrupted'].includes(run.state)) return;
  task.state = '待处理';
  task.updated = Date.now();
  updateAnalysis(task, 'queued');
  tick();
  render();
}

function beginAnalysis(task, time) {
  const run = task.analysisRun;
  run.sessionId ??= nextAnalysisSession++;
  run.attempt += 1;
  active.set(task.id, { stage: 'analysis', analysis: true, started: time, ends: time + 2200, fail: failNextPreparation });
  failNextPreparation = false;
  task.state = '执行中';
  task.updated = time;
  updateAnalysis(task, 'preparing');
}

function repositoryBusy(task, automaticAnalysis) {
  const repos = automaticAnalysis ? task.repositories : [task.primary].filter(Boolean);
  return [...active].some(([taskId, running]) => {
    const activeTask = tasks.find(item => item.id === taskId);
    const occupied = running.analysis ? activeTask.repositories : [activeTask.primary];
    return repos.some(repo => occupied.includes(repo));
  });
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
    } else settle(id, false);
    changed = true;
  }
  const due = [...scheduleRules].filter(([, rule]) => rule.next <= time)
    .sort(([, a], [, b]) => a.next - b.next || Number(a.kind === 'drain') - Number(b.kind === 'drain'));
  for (const [id, rule] of due) {
    if (rule.kind === 'start') start(rule.stage);
    else stop(rule.stage);
    if (rule.repeat === 'daily') rule.next = nextDaily(rule.at, time);
    else scheduleRules.delete(id);
    changed = true;
  }
  if (due.length && dialog.open && dialog.classList.contains('schedule-dialog')) renderScheduleList();
  const quotas = pipelineSettings.quotas;
  for (const [id] of autoStages) {
    const runner = runners[id];
    if (id !== 'analysis' && runner.state !== 'running') continue;
    let available = Math.min(quotas[id] - workIn(id).length, quotas.global - active.size);
    if (!quotas.worktree && (id === 'dev' || id === 'rework')) {
      available = Math.min(available, 1 - workIn('dev').length - workIn('rework').length);
    }
    for (const task of tasks) {
      if (available <= 0) break;
      if (task.stage !== id || task.excluded || task.state !== '待处理') continue;
      const automaticAnalysis = id === 'analysis' && task.analysisRun;
      if (automaticAnalysis) {
        if (automaticAnalysis.state !== 'queued' || repositoryBusy(task, true)) continue;
        beginAnalysis(task, time);
      } else {
        if (runner.state !== 'running' || task.attempted) continue;
        if (task.repositories && (!task.primary || (id === 'audit' && !task.autoAudit))) continue;
        if (repositoryBusy(task, false)) continue;
        active.set(task.id, { stage: id, started: time, ends: time + 20_000 });
        task.state = '执行中';
        task.attempted = true;
      }
      available -= 1;
      changed = true;
    }
  }
  if (changed) render();
}
document.addEventListener('pipeline-quota-change', render);
render();
setInterval(tick, 1000);
