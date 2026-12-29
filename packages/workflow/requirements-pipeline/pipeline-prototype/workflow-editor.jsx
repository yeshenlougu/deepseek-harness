import React, { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ReactFlow, ReactFlowProvider, Background, Handle, Position, MarkerType,
  applyNodeChanges, getNodesBounds, getViewportForBounds, useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './workflow.css';
import { destination, hostDiagram, initialWorkflow, outcomes, setDestination, validateWorkflow } from './workflow.js';

import { automaticMilestones } from '../src/milestones.ts';
import { starterRolePrompts } from '../src/starter-role-prompts.ts';
import { allowsStageAutomation, nodeAutomationEnabled, defaultWorkflowDocumentName, documentsForStage, initialWorkflowDiagram } from '../src/workflow-diagram.ts';

const idPattern = /^[a-z][a-z0-9-]{0,79}$/;
const port = { pass: 'pass', return: 'return' };
const edgeId = ({ source, outcome }) => `${source}:${outcome}`;
const overview = { kind: 'overview' };
const emptyCreation = { name: '', id: '' };
const milestoneSize = { width: 152, height: 91 };
const minZoom = .1;

function Milestone({ data, id }) {
  const { name, roleNames, isStart, isEnd, active, invalid } = data;
  const rework = id === 'rework';
  return <article className={`flow-node${active ? ' is-current' : ''}${invalid ? ' is-invalid' : ''}${rework ? ' is-rework' : ''}`}>
    <Handle id="in" type="target" position={Position.Left} className="flow-handle flow-in" />
    {rework && <Handle id="branch-in" type="target" position={Position.Top} className="flow-handle flow-branch-in" />}
    {id === 'audit' && <Handle id="rework-in" type="target" position={Position.Bottom} className="flow-handle flow-rework-in" />}
    <div className="flow-node-caption"><span className="flow-node-mark" />{isStart ? '起点' : isEnd ? '终点' : rework ? '返工节点' : '里程碑'}</div>
    <strong title={name}>{name.trim() || '未命名节点'}</strong>
    <span className="flow-node-roles" title={roleNames.join('、')}>{roleNames.join('、') || '未绑定角色节点'}</span>
    <Handle id={port.pass} type="source" position={rework ? Position.Left : Position.Right} className="flow-handle flow-pass" title="通过" isConnectable={!isEnd} style={{ visibility: isEnd ? 'hidden' : undefined }} />
    <Handle id={port.return} type="source" position={Position.Bottom} className="flow-handle flow-return" title="退回" isConnectable={!isEnd} style={{ visibility: isEnd ? 'hidden' : undefined }} />
  </article>;
}

const nodeTypes = { milestone: Milestone };

function NodeChoice({ nodes, except, label, value, change, empty }) {
  const counts = new Map();
  for (const { data } of nodes) counts.set(data.name, (counts.get(data.name) ?? 0) + 1);
  const items = nodes.filter(node => node.id !== except).map(({ id, data }) => [id,
    !data.name.trim() ? `未命名节点 (${id})` : counts.get(data.name) > 1 ? `${data.name} (${id})` : data.name]);
  if (empty) items.unshift(['', empty]);
  return <div className="flow-field">{label}
    <preview-choice label={label} items={items} value={value} placeholder="选择节点查看属性"
      onInput={event => change(event.currentTarget.value)} />
  </div>;
}

function Workflow({ stageNames, roles, onSave }) {
  const flow = useReactFlow();
  const [saved, setSaved] = useState(() => initialWorkflow(stageNames));
  const [draft, setDraft] = useState(saved);
  const [mode, setMode] = useState('preview');
  const [measurements, setMeasurements] = useState({});
  const workspace = useRef(null);
  const canvas = useRef(null);
  const modeAction = useRef(null);
  const previousMode = useRef(mode);
  const expanded = mode !== 'preview';
  const editing = mode === 'edit';
  const viewing = editing ? draft : saved;
  const [panel, setPanel] = useState(overview);
  const [creation, setCreation] = useState(emptyCreation);
  const [issue, setIssue] = useState(null);
  const [notice, setNotice] = useState('');
  const [steps, setSteps] = useState([]);
  const sidebar = useRef(null);
  const panelHeading = useRef(null);
  const propertyFocus = useRef(false);
  const simFocus = useRef(null);
  const { nodes, routes, start, end } = viewing;
  const dirty = saved !== draft;
  const findNode = id => nodes.find(node => node.id === id);
  const nameOf = id => findNode(id)?.data.name.trim() || '未命名节点';
  const roleNames = useMemo(() => new Map(roles.map(([id, name]) => [id, name])), [roles]);
  const active = editing && panel.kind === 'simulate' ? steps.at(-1)?.id : null;
  const selectedNode = editing && panel.kind === 'node' ? findNode(panel.id) : null;
  const defaultDocumentName = selectedNode && defaultWorkflowDocumentName({ id: selectedNode.id, roleStages: selectedNode.data.bindings });
  const selectedEdge = editing && panel.kind === 'edge' ? routes.find(route => edgeId(route) === panel.id) : null;
  const currentRoute = outcome => active && active !== end ? destination(routes, active, outcome) : '';
  const viewNodes = useMemo(() => nodes.map(node => ({
    ...node,
    measured: measurements[node.id],
    ariaLabel: `${node.data.name.trim() || '未命名节点'}${node.id === start ? '，起点' : node.id === end ? '，终点' : ''}`,
    selected: selectedNode?.id === node.id,
    data: {
      ...node.data,
      roleNames: node.data.bindings.map(id => roleNames.get(id) ?? id),
      active: node.id === active,
      invalid: editing && node.id === issue?.id,
      isStart: node.id === start,
      isEnd: node.id === end,
    },
  })), [nodes, measurements, start, end, selectedNode, roleNames, active, issue, editing]);
  const edges = routes.filter(route => route.source !== end).map(route => {
    const { source, outcome, target } = route;
    const id = edgeId(route);
    const returning = outcome === 'return';
    const selected = selectedEdge && id === edgeId(selectedEdge);
    const color = selected ? 'var(--accent-ink)' : returning ? 'var(--flow-return)' : 'var(--flow-pass)';
    const branchReturn = returning && target === 'rework';
    const rejoins = source === 'rework' && !returning && target === 'audit';
    return {
      id, source, target, selected: Boolean(selected),
      sourceHandle: port[outcome],
      targetHandle: branchReturn ? 'branch-in' : rejoins ? 'rework-in' : 'in',
      type: branchReturn || rejoins ? 'default' : 'smoothstep',
      label: outcomes[outcome],
      ariaLabel: `${nameOf(source)}${outcomes[outcome]}后前往${nameOf(target)}`,
      labelStyle: { fill: color, fontSize: 11, fontWeight: 600 },
      labelBgStyle: { fill: 'var(--flow-canvas)', fillOpacity: 1 },
      labelBgPadding: [3, 3],
      style: { stroke: color, strokeWidth: selected ? 2.6 : 1.65, strokeDasharray: returning ? '6 4' : undefined },
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color },
      interactionWidth: 22,
    };
  });

  function showPanel(next, focus = false) {
    propertyFocus.current = focus;
    setPanel(next);
  }

  useEffect(() => {
    if (propertyFocus.current) {
      panelHeading.current?.focus();
      propertyFocus.current = false;
    }
  }, [panel]);

  useEffect(() => {
    if (panel.kind === 'simulate' && simFocus.current?.disabled) {
      (sidebar.current.querySelector('button[data-step]:not(:disabled)') ?? panelHeading.current)?.focus();
    }
    simFocus.current = null;
  }, [panel.kind, steps]);

  function update(fn) {
    setDraft(fn);
    setIssue(null);
    setNotice('');
  }

  function editNode(id, data) {
    update(previous => ({ ...previous, nodes: previous.nodes.map(node => node.id === id ? { ...node, data: { ...node.data, ...data } } : node) }));
  }

  function updateRoute(source, outcome, target) {
    update(previous => setDestination(previous, source, outcome, target));
  }

  function onNodesChange(changes) {
    const dimensions = changes.filter(change => change.type === 'dimensions' && change.dimensions);
    if (dimensions.length) {
      // React Flow retains handle bounds on controlled updates only while the node stays measured.
      setMeasurements(previous => {
        let next = previous;
        for (const { id, dimensions: size } of dimensions) {
          if (next[id]?.width !== size.width || next[id]?.height !== size.height) next = { ...next, [id]: size };
        }
        return next;
      });
    }
    if (!editing || panel.kind === 'simulate') return;
    const picked = changes.find(change => change.type === 'select' && change.selected);
    if (picked) showPanel({ kind: 'node', id: picked.id });
    const positions = changes.filter(change => change.type === 'position' && change.position);
    if (positions.length) update(previous => ({ ...previous, nodes: applyNodeChanges(positions, previous.nodes) }));
  }

  function fitCanvas(graph = nodes) {
    const { clientWidth, clientHeight } = canvas.current;
    if (!clientWidth || !clientHeight) return;
    const bounds = getNodesBounds(graph.map(node => ({ ...node, ...milestoneSize })));
    const padding = expanded ? { left: '30px', right: '30px', top: '60px', bottom: '64px' } : '22px';
    flow.setViewport(getViewportForBounds(bounds, clientWidth, clientHeight, minZoom, 1.12, padding));
  }

  const fitOnLayout = useEffectEvent(() => fitCanvas());
  const visibleSavedNodes = editing ? null : saved.nodes;
  useLayoutEffect(() => {
    if (!flow.viewportInitialized) return;
    fitOnLayout();
    if (expanded) return;
    const observer = new ResizeObserver(fitOnLayout);
    observer.observe(canvas.current);
    return () => observer.disconnect();
  }, [expanded, flow.viewportInitialized, mode, visibleSavedNodes]);

  useLayoutEffect(() => {
    if (!expanded) return;
    const background = [document.querySelector('.site-header'), document.getElementById('settings-title'), document.getElementById('settings-side')];
    for (const part of background) part.inert = true;
    function handleNavigation() {
      if (workspace.current.closest('main').hidden) setMode('preview');
    }
    window.addEventListener('hashchange', handleNavigation);
    return () => {
      for (const part of background) part.inert = false;
      window.removeEventListener('hashchange', handleNavigation);
    };
  }, [expanded]);

  useLayoutEffect(() => {
    if (previousMode.current !== mode) modeAction.current.focus({ preventScroll: true });
    previousMode.current = mode;
  }, [mode]);

  const canConnect = ({ source, target, sourceHandle }) => Boolean(source && target && source !== target && source !== end && Object.hasOwn(port, sourceHandle));

  function focusNode(id) {
    flow.fitView({ nodes: [{ id }], maxZoom: 1.12, padding: .45, duration: 230 });
  }

  function beginCreate() {
    setCreation(emptyCreation);
    setIssue(null);
    setNotice('');
    showPanel({ kind: 'create' }, true);
  }

  function createNode(event) {
    event.preventDefault();
    const name = creation.name.trim();
    const id = creation.id.trim();
    if (!name || !idPattern.test(id) || findNode(id)) {
      const field = !name ? 'name' : 'id';
      const message = !name ? '请输入里程碑名称。' : findNode(id) ? '此节点 ID 已存在。' : 'ID 须以小写字母开头，只能包含小写字母、数字和连字符。';
      setIssue({ field, message });
      event.currentTarget.elements[field].focus();
      return;
    }
    const x = Math.max(...nodes.map(node => node.position.x)) + 203;
    update(previous => ({ ...previous, nodes: [...previous.nodes, { id, type: 'milestone', position: { x, y: 34 }, data: { name, bindings: [] } }] }));
    flow.setCenter(x + 76, 80, { zoom: Math.max(flow.getZoom(), .85), duration: 230 });
    showPanel({ kind: 'node', id }, true);
  }

  function save() {
    const stale = nodes.find(node => window.pipelinePreview.promptFields(node).some(field => field.stale));
    const error = stale ? { id: stale.id, message: '选中的提示词已移除或已有新版，请重新选择。' } : validateWorkflow(draft);
    setIssue(error ?? null);
    if (error) {
      if (error.id) {
        showPanel({ kind: 'node', id: error.id }, true);
        focusNode(error.id);
      }
      return;
    }
    const next = { ...draft, nodes: nodes.map(({ data: { name, documentName, ...data }, ...node }) => ({
      ...node, data: { ...data, name: name.trim(), ...(documentName?.trim() ? { documentName: documentName.trim() } : {}) },
    })) };
    setSaved(next);
    onSave(hostDiagram(next));
    setDraft(next);
    setNotice('流程已保存');
  }

  function reset() {
    setDraft(saved);
    setIssue(null);
    setNotice('已恢复到上次保存');
    showPanel(overview, true);
    flow.fitView({ padding: .12, maxZoom: 1.1, duration: 230, nodes: saved.nodes });
  }

  function startSimulation() {
    setSteps([{ id: start }]);
    setIssue(null);
    showPanel({ kind: 'simulate' }, true);
  }

  function step(outcome, button) {
    const id = currentRoute(outcome);
    if (!id) return;
    simFocus.current = button;
    setSteps(previous => [...previous, { id, outcome }]);
    const node = findNode(id);
    flow.setCenter(node.position.x + 76, node.position.y + 45, { zoom: flow.getZoom(), duration: 230 });
  }

  const heading = selectedNode ? nameOf(selectedNode.id) : selectedEdge ? `${outcomes[selectedEdge.outcome]}连线` :
    panel.kind === 'simulate' ? '试运行' : panel.kind === 'create' ? '新增里程碑' : '流程属性';

  const interactive = editing && panel.kind !== 'simulate';

  return <section ref={workspace} className={`flow-workspace flow-mode-${mode}${expanded ? ' is-expanded' : ''}`}
    aria-labelledby="flow-title" onKeyDown={event => {
      if (expanded && event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        setMode(editing ? 'view' : 'preview');
      }
    }}>
    <header className="flow-toolbar">
      <div className="flow-title">
        <h2 id="flow-title">离线画布示例</h2>
        <p>此原型仅模拟旧版配置。编辑和发布实际流程，请打开插件中的「工作流」。</p>
        {editing ? <><p className="flow-desktop-hint">拖动节点排布，从输出端口连到目标节点。</p><p className="flow-mobile-hint">滑动画布，或在下方定位节点。</p></> : !expanded && <p>{nodes.length} 个节点 · {edges.length} 条连线</p>}
      </div>
      <div className="flow-toolbar-actions">
        {!expanded && <button type="button" ref={modeAction} onClick={() => setMode('view')}>全屏</button>}
        {expanded && !editing && <>
          <button type="button" ref={modeAction} className="button primary" onClick={() => setMode('edit')}>编辑</button>
          <button type="button" onClick={() => setMode('preview')}>退出全屏</button>
        </>}
        {editing && <>
          <button type="button" onClick={beginCreate} disabled={panel.kind === 'simulate'}>＋ 新增节点</button>
          <button type="button" onClick={panel.kind === 'simulate' ? () => showPanel(overview, true) : startSimulation}>{panel.kind === 'simulate' ? '退出试运行' : '试运行'}</button>
          <button type="button" className="button primary" onClick={save} disabled={!dirty}>保存流程</button>
          <button type="button" ref={modeAction} onClick={() => setMode('view')}>结束编辑</button>
          <button type="button" onClick={() => setMode('preview')}>退出全屏</button>
        </>}
      </div>
    </header>
    <div className="flow-main">
      <div className="flow-stage">
        <div ref={canvas} className="flow-canvas" role="region" aria-label="里程碑画布">
          <ReactFlow nodes={viewNodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange}
            onEdgesChange={changes => {
              const picked = changes.find(change => change.type === 'select' && change.selected);
              if (interactive && picked) showPanel({ kind: 'edge', id: picked.id });
            }}
            onNodeClick={(_, node) => { if (interactive) showPanel({ kind: 'node', id: node.id }); }}
            onEdgeClick={(_, edge) => { if (interactive) showPanel({ kind: 'edge', id: edge.id }); }}
            onPaneClick={() => { if (interactive && (panel.kind === 'node' || panel.kind === 'edge')) showPanel(overview); }}
            isValidConnection={canConnect} onConnect={connection => {
              if (!interactive || !canConnect(connection)) return;
              const { source, sourceHandle: outcome, target } = connection;
              updateRoute(source, outcome, target);
              showPanel({ kind: 'edge', id: edgeId({ source, outcome }) });
            }}
            nodesDraggable={interactive} nodesConnectable={interactive} elementsSelectable={interactive}
            nodesFocusable={interactive} edgesFocusable={interactive} panOnDrag={expanded} zoomOnPinch={expanded} zoomOnDoubleClick={expanded}
            deleteKeyCode={null} multiSelectionKeyCode={null} zoomActivationKeyCode={expanded ? 'Control' : null} minZoom={minZoom} maxZoom={1.8} zoomOnScroll={false}
            proOptions={{ hideAttribution: true }} ariaLabelConfig={{ 'node.a11yDescription.default': '按 Enter 选择节点，使用方向键移动节点。', 'edge.a11yDescription.default': '按 Enter 选择连线。' }}>
            <Background gap={20} size={1.1} color="var(--flow-dot)" />
          </ReactFlow>
          {expanded && <>
            <div className="flow-legend" aria-label="连线图例"><span><i />通过</span><span><i />退回</span></div>
            <div className="flow-viewport" aria-label="画布缩放">
              <button type="button" aria-label="缩小" title="缩小" onClick={() => flow.zoomOut({ duration: 160 })}>−</button>
              <button type="button" aria-label="放大" title="放大" onClick={() => flow.zoomIn({ duration: 160 })}>＋</button>
              <button type="button" onClick={() => fitCanvas()}>查看全图</button>
            </div>
          </>}
        </div>
      </div>
      {editing && <aside className="flow-inspector" ref={sidebar} aria-labelledby="flow-inspector-title">
        <div className="flow-inspector-heading">
          <h3 id="flow-inspector-title" ref={panelHeading} tabIndex={-1}>{heading}</h3>
          {(selectedNode || selectedEdge) && <button type="button" className="flow-back" onClick={() => showPanel(overview, true)}>概览</button>}
        </div>
        {issue && <p className="flow-error" role="alert">{issue.message}</p>}
        {panel.kind === 'overview' && <>
          <NodeChoice label="起点" nodes={nodes} except={end} value={start}
            change={value => update(previous => ({ ...previous, start: value }))} />
          <NodeChoice label="终点" nodes={nodes} except={start} value={end}
            change={value => update(previous => ({ ...previous, end: value }))} />
          <hr />
          <NodeChoice label="定位节点" nodes={nodes} value="" change={id => {
            focusNode(id);
            showPanel({ kind: 'node', id }, true);
          }} />
        </>}
        {panel.kind === 'create' && <form className="flow-fields" onSubmit={createNode} noValidate>
          <label className="flow-field">名称<input name="name" maxLength={100} value={creation.name} aria-invalid={issue?.field === 'name'} onChange={event => {
            setIssue(null);
            setCreation({ ...creation, name: event.target.value });
          }} /></label>
          <label className="flow-field">节点 ID<input name="id" maxLength={80} autoComplete="off" spellCheck={false} placeholder="例如 release-review" value={creation.id} aria-invalid={issue?.field === 'id'} onChange={event => {
            setIssue(null);
            setCreation({ ...creation, id: event.target.value });
          }} /></label>
          <div className="flow-property-actions">
            <button type="submit" className="button primary">添加到画布</button>
            <button type="button" onClick={() => { setIssue(null); showPanel(overview, true); }}>取消</button>
          </div>
        </form>}
        {selectedNode && <>
          <span className="flow-id"><span>节点 ID</span> <code>{selectedNode.id}</code></span>
          <label className="flow-field">名称<input maxLength={100} value={selectedNode.data.name} onChange={event => editNode(selectedNode.id, { name: event.target.value })} /></label>
          {selectedNode.id === 'design' ? <p className="muted">新建需求时选择人工聊天或 AI 自动设计。自动设计由看板或定时启动，结果等待人工确认。</p>
            : <fieldset className="flow-bindings"><legend>自动化</legend>
            <div className="flow-automation-row">
              <span>启用自动执行</span>
              <button className="flow-switch" type="button" role="switch" aria-label="启用自动执行"
                aria-checked={nodeAutomationEnabled({ id: selectedNode.id, automatic: selectedNode.data.automatic })}
                aria-describedby="flow-automation-help"
                onClick={() => editNode(selectedNode.id, {
                  automatic: !nodeAutomationEnabled({ id: selectedNode.id, automatic: selectedNode.data.automatic }),
                })} />
            </div>
            <div id="flow-automation-help">
              {selectedNode.id !== 'done' && <p className="muted">{selectedNode.id === 'analysis' ? '允许自动启动首轮分析。后续分析仍由看板开关和定时规则控制。' : '允许按看板开关和定时规则自动领取需求。关闭后仍可手动执行。'}</p>}
              {selectedNode.id === 'acceptance' && <p className="muted">自动执行定稿，结果仍由配置所有者确认</p>}
              {selectedNode.id === 'audit' && <p className="muted">审计结果始终由配置所有者复核</p>}
              {selectedNode.id === 'done' && <>
                <p className="muted">开启看板开关或定时启动后，为已完成的需求运行首个绑定角色。</p>
                {!selectedNode.data.bindings.length && <p className="muted">此节点尚未绑定角色</p>}
              </>}
              {!automaticMilestones.includes(selectedNode.id) && <p className="muted">适用于绑定的阶段。内置节点的显式设置优先。</p>}
            </div>
          </fieldset>}
          <fieldset className="flow-bindings"><legend>绑定角色节点</legend>
            {roles.map(([id, name]) => <label key={id}><input type="checkbox" checked={selectedNode.data.bindings.includes(id)} onChange={event => {
              const bindings = event.target.checked ? [...selectedNode.data.bindings, id] : selectedNode.data.bindings.filter(value => value !== id);
              const reset = selectedNode.id === 'done' && bindings[0] !== selectedNode.data.bindings[0];
              editNode(selectedNode.id, { bindings, ...(reset && { promptBindings: undefined }) });
            }} /><span>{name} <code>{id}</code></span></label>)}
          </fieldset>
          {window.pipelinePreview.promptFields(selectedNode).map(({ trigger, label, items, value, stale, find }) =>
            <div className="flow-field" key={trigger}>{label}
              <preview-choice label={label} placeholder={stale} items={items} value={value} onInput={event => {
                const { [trigger]: _previous, ...promptBindings } = selectedNode.data.promptBindings ?? {};
                const choice = find(event.currentTarget.value);
                if (choice) promptBindings[trigger] = choice;
                editNode(selectedNode.id, { promptBindings: Object.keys(promptBindings).length ? promptBindings : undefined });
              }} />
              {stale && <span className="muted">已保存的流程仍使用此版本。再次保存前请重新选择。</span>}
            </div>)}
          <label className="flow-field">定档文件名
            <input maxLength={120} value={selectedNode.data.documentName ?? defaultDocumentName} placeholder={defaultDocumentName}
              aria-describedby="flow-document-name" onChange={event => editNode(selectedNode.id, { documentName: event.target.value })} />
          </label>
          <p className="muted" id="flow-document-name">默认：{defaultDocumentName}。清空并保存可恢复默认名。</p>
          {selectedNode.id !== end && <fieldset className="flow-fields flow-destinations"><legend>流转去向</legend>
            {Object.entries(outcomes).map(([outcome, text]) => <NodeChoice key={outcome} label={text + '后前往'}
              value={destination(routes, selectedNode.id, outcome)} nodes={nodes} except={selectedNode.id}
              empty={outcome === 'pass' ? '未连接' : '不提供退回'} change={id => updateRoute(selectedNode.id, outcome, id)} />)}
          </fieldset>}
        </>}
        {selectedEdge && <>
          <p className="flow-edge-from"><span>来自</span><strong>{nameOf(selectedEdge.source)}</strong></p>
          <NodeChoice label="前往" nodes={nodes} except={selectedEdge.source} value={selectedEdge.target}
            change={id => updateRoute(selectedEdge.source, selectedEdge.outcome, id)} />
          <div className="flow-property-actions"><button type="button" className="button danger" onClick={() => {
            updateRoute(selectedEdge.source, selectedEdge.outcome, '');
            showPanel({ kind: 'node', id: selectedEdge.source }, true);
          }}>删除连线</button></div>
        </>}
        {panel.kind === 'simulate' && <>
          <p className="flow-sim-current" role="status">{active === end ? '已到达终点' : `当前节点：${nameOf(active)}`}</p>
          <div className="flow-property-actions">
            {Object.entries(outcomes).map(([outcome, text]) => <button key={outcome} type="button" data-step disabled={!currentRoute(outcome)} onClick={event => step(outcome, event.currentTarget)}>{text}</button>)}
            <button type="button" onClick={event => {
              simFocus.current = event.currentTarget;
              setSteps([{ id: start }]);
              focusNode(start);
            }} disabled={steps.length <= 1}>重新开始</button>
          </div>
          <ol className="flow-trace">{steps.map(({ id, outcome }, index) => <li key={index}>{outcome && <span>{outcomes[outcome]} → </span>}{nameOf(id)}</li>)}</ol>
        </>}
      </aside>}
    </div>
    {editing && <footer className="flow-footer">
      <span className={dirty ? 'flow-unsaved' : ''} role="status">{notice || (dirty ? '有未保存的修改' : '离线原型 · 配置保留至页面关闭或刷新')}</span>
      {dirty && <button type="button" onClick={reset}>放弃修改</button>}
    </footer>}
    {mode === 'view' && dirty && <footer className="flow-footer" role="status">有未保存的草稿，进入编辑可继续。</footer>}
  </section>;
}

const starterRoutes = initialWorkflowDiagram().routes;
const destinations = outcome => Object.fromEntries(starterRoutes.filter(edge => edge.outcome === outcome).map(edge => [edge.source, edge.target]));
let savedDiagram;
window.pipelinePreview = {
  advanceMilestones: destinations('pass'), automaticMilestones, returnMilestones: destinations('return'), starterRolePrompts,
  documentsFor: stage => documentsForStage(savedDiagram, stage),
  nodePrompt: (stage, trigger) => savedDiagram?.nodes.find(node => node.id === stage)?.promptBindings?.[trigger],
  allowsAutomation: stage => stage === 'design' || allowsStageAutomation(savedDiagram, stage),
  milestoneRole: stage => stage === 'done' ? savedDiagram?.nodes.find(node => node.id === stage)?.roleStages[0] : stage,
};
window.mountPipelineWorkflow = (stageNames, roleNodes) => {
  const mount = document.getElementById('workflow-root');
  let root;
  function refresh() {
    if (!root && mount.closest('main').hidden) return;
    root ??= createRoot(mount);
    root.render(<ReactFlowProvider><Workflow stageNames={stageNames} roles={roleNodes} onSave={diagram => {
      savedDiagram = diagram;
      document.dispatchEvent(new Event('pipeline-node-automation-change'));
    }} /></ReactFlowProvider>);
  }
  refresh();
  window.addEventListener('hashchange', refresh);
  return refresh;
};
