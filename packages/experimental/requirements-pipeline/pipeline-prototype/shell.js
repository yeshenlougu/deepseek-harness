const $ = id => document.getElementById(id);
const frame = $('pipeline');
const sidebar = $('sidebar');
const toggle = $('sidebar-toggle');
const pipelineNav = $('pipeline-nav');
const sessionPage = $('session-page');
const retryButton = $('retry-analysis');
const sessions = new Map();
const sessionButtons = new Map();
const narrow = matchMedia('(max-width: 700px)');
const channel = 'pipeline-analysis-preview';
let selectedId;
let sidebarOpen = false;

function send(type, payload) {
  frame.contentWindow.postMessage({ channel, type, ...payload }, '*');
}

function updateSidebar() {
  const focusInSidebar = sidebar.contains(document.activeElement);
  const focusOnToggle = document.activeElement === toggle;
  sidebar.hidden = narrow.matches && !sidebarOpen;
  toggle.setAttribute('aria-expanded', String(!sidebar.hidden));
  if (sidebar.hidden && focusInSidebar) toggle.focus();
  if (!narrow.matches && focusOnToggle) (sessionButtons.get(selectedId) ?? pipelineNav).focus();
}

toggle.addEventListener('click', () => {
  sidebarOpen = !sidebarOpen;
  updateSidebar();
});
narrow.addEventListener('change', updateSidebar);
updateSidebar();

function showPipeline(focusTarget) {
  selectedId = undefined;
  frame.hidden = false;
  sessionPage.hidden = true;
  pipelineNav.setAttribute('aria-current', 'page');
  for (const button of sessionButtons.values()) button.removeAttribute('aria-current');
  focusTarget.focus();
  sidebarOpen = false;
  updateSidebar();
}

pipelineNav.addEventListener('click', () => showPipeline(frame));
$('open-requirement').addEventListener('click', () => {
  const id = sessions.get(selectedId).requirementId;
  showPipeline(frame);
  send('requirement', { id });
});
retryButton.addEventListener('click', () => send('retry', { id: sessions.get(selectedId).requirementId }));
$('simulate-failure').addEventListener('change', event => send('simulate-failure', { enabled: event.target.checked }));
frame.addEventListener('load', () => send('simulate-failure', { enabled: $('simulate-failure').checked }));

const progressMessages = {
  queued: '等待分析名额或关联仓库释放。',
  preparing: '正在准备会话目录及所需的仓库软链接。',
  running: '正在根据需求描述和关联仓库梳理影响范围。',
  failed: '模拟目录准备失败。需求已保存，可用同一目录重试。',
  interrupted: '本次运行已中断，可在同一会话重试。',
  complete: '已生成示例分析。设计阶段可继续确认影响范围、边界条件及验证方法。',
};

function renderSession(session) {
  $('session-title').textContent = session.title;
  $('workspace-mode').textContent = session.workspace.label;
  $('workspace-path').textContent = session.workspace.path;
  $('workspace-repositories').textContent = session.repositories.join('、') || '无';
  const links = $('workspace-links');
  links.replaceChildren(...session.workspace.links.map(({ name, target }) => {
    const item = document.createElement('li');
    const code = document.createElement('code');
    code.textContent = `${name} → ${target}`;
    item.append(code);
    return item;
  }));
  links.hidden = !links.childElementCount;
  $('session-description').textContent = session.summary || '暂无需求描述';

  const progress = $('session-progress');
  const status = document.createElement('strong');
  status.textContent = `${session.label} · 第 ${session.attempt} 次`;
  const message = document.createElement('p');
  message.textContent = progressMessages[session.state];
  progress.replaceChildren(status, message);
  const restoreFocus = document.activeElement === retryButton;
  retryButton.hidden = !['failed', 'interrupted'].includes(session.state);
  if (restoreFocus && retryButton.hidden) {
    progress.tabIndex = -1;
    progress.focus();
  }
}

function openSession(id) {
  if (!sessions.has(id)) return;
  selectedId = id;
  pipelineNav.removeAttribute('aria-current');
  for (const [sessionId, button] of sessionButtons) {
    if (sessionId === id) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  frame.hidden = true;
  sessionPage.hidden = false;
  sessionPage.scrollTop = 0;
  renderSession(sessions.get(id));
  $('session-title').focus();
  sidebarOpen = false;
  updateSidebar();
}

function saveSession(session) {
  sessions.set(session.id, session);
  let button = sessionButtons.get(session.id);
  if (!button) {
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'nav-button session-nav';
    button.append(document.createElement('span'), document.createElement('small'));
    button.firstElementChild.textContent = session.title;
    button.addEventListener('click', () => openSession(session.id));
    const item = document.createElement('li');
    item.append(button);
    $('session-list').prepend(item);
    sessionButtons.set(session.id, button);
    $('session-empty').hidden = true;
    $('session-announcement').textContent = `已添加技术分析会话：${session.title}`;
  }
  button.lastElementChild.textContent = session.label;
  if (selectedId === session.id) renderSession(session);
}

window.addEventListener('message', event => {
  if (event.source !== frame.contentWindow || event.data?.channel !== channel) return;
  const { type, id, session } = event.data;
  if (type === 'session') {
    if (session.state === 'preparing') $('simulate-failure').checked = false;
    saveSession(session);
  }
  if (type === 'open') openSession(id);
  if (type === 'remove' && sessions.delete(id)) {
    sessionButtons.get(id).closest('li').remove();
    sessionButtons.delete(id);
    $('session-empty').hidden = sessions.size > 0;
    if (selectedId === id) showPipeline(frame);
  }
});
