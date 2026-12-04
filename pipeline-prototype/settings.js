const pipelineSettings = (() => {
  const defaultsForm = document.getElementById('pipeline-defaults');
  const quotaForm = document.getElementById('auto-run-settings');
  const defaultsStatus = document.getElementById('pipeline-defaults-status');
  const quotaStatus = document.getElementById('settings-quota-status');
  const quotaTotal = document.getElementById('settings-quota-total');
  const rows = document.getElementById('settings-quota-rows');
  const limit = 50;
  const fields = [
    ['global', '全局总配额'], ['analysis', '分析师'], ['design', '设计师'],
    ['dev', '开发者'], ['rework', '开发返工'], ['audit', '审计员'],
  ];
  const stages = fields.slice(1).map(([id]) => id);
  const development = ['dev', 'rework'];
  const conservative = { global: 10, analysis: 2, design: 2, dev: 1, rework: 1, audit: 2 };
  let defaults = { analysis: true, design: 'interactive', audit: true };
  let quotas = { ...conservative, worktree: false };
  const quotaField = id => quotaForm.elements.namedItem(id);
  const locked = id => development.includes(id) && !quotaField('worktree').checked;

  for (const [id, label] of fields) {
    rows.insertAdjacentHTML('beforeend', `<div class="settings-row">
      <label for="settings-quota-${id}">${label}</label>
      <div class="settings-stepper">
        <button type="button" data-step="-1" data-field="${id}" aria-label="减少${label}">−</button>
        <input id="settings-quota-${id}" name="${id}" type="number" min="1" max="${limit}" step="1" required inputmode="numeric" value="${quotas[id]}">
        <button type="button" data-step="1" data-field="${id}" aria-label="增加${label}">+</button>
      </div>
    </div>`);
  }
  defaultsForm.elements.namedItem('analysis').checked = defaults.analysis;
  defaultsForm.elements.namedItem('design').value = defaults.design;
  defaultsForm.elements.namedItem('audit').checked = defaults.audit;
  quotaField('worktree').checked = quotas.worktree;

  defaultsForm.addEventListener('change', () => { defaultsStatus.textContent = '有未保存的更改'; });
  defaultsForm.addEventListener('submit', event => {
    event.preventDefault();
    const values = new FormData(defaultsForm);
    defaults = { analysis: values.has('analysis'), design: values.get('design'), audit: values.has('audit') };
    defaultsStatus.textContent = '默认档位已保存';
  });

  function updateQuotaStatus(text, error = false) {
    quotaStatus.hidden = !text;
    quotaStatus.textContent = text;
    quotaStatus.classList.toggle('is-error', error);
  }

  function refreshQuotas() {
    for (const [id] of fields) {
      const input = quotaField(id);
      input.disabled = locked(id);
      if (input.disabled) input.value = 1;
      for (const button of rows.querySelectorAll(`[data-field="${id}"]`)) {
        button.disabled = input.disabled || (button.dataset.step === '-1' ? input.valueAsNumber <= 1 : input.valueAsNumber >= limit);
      }
    }
    const sum = stages.reduce((total, id) => total + quotaField(id).valueAsNumber, 0);
    const global = quotaField('global').valueAsNumber;
    quotaTotal.textContent = `配额合计 ${Number.isFinite(sum) ? sum : '—'} / 总配额 ${Number.isFinite(global) ? global : '—'}`;
    quotaTotal.classList.toggle('is-error', sum > global);
    return sum;
  }

  function markQuotaDraft() {
    refreshQuotas();
    updateQuotaStatus('有未保存的更改');
  }

  quotaForm.addEventListener('input', markQuotaDraft);
  quotaForm.addEventListener('click', event => {
    const stepper = event.target.closest('button[data-step]');
    const preset = event.target.closest('button[data-preset]');
    if (stepper) {
      const input = quotaField(stepper.dataset.field);
      const previous = input.valueAsNumber;
      input.value = Number.isFinite(previous) ? Math.min(limit, Math.max(1, previous + Number(stepper.dataset.step))) : 1;
    } else if (preset) {
      for (const [id] of fields) quotaField(id).value = conservative[id];
      if (preset.dataset.preset === 'balanced') {
        const adjustable = stages.filter(id => !locked(id));
        const extra = conservative.global - stages.length;
        adjustable.forEach((id, index) => {
          quotaField(id).value = 1 + Math.floor(extra / adjustable.length) + Number(index < extra % adjustable.length);
        });
      }
    } else return;
    markQuotaDraft();
  });

  quotaForm.addEventListener('submit', event => {
    event.preventDefault();
    const invalid = fields.find(([id]) => !quotaField(id).validity.valid);
    if (invalid) {
      updateQuotaStatus(`「${invalid[1]}」须为 1–${limit} 的整数。`, true);
      quotaField(invalid[0]).focus();
      return;
    }
    if (refreshQuotas() > quotaField('global').valueAsNumber) {
      updateQuotaStatus('各项配额之和不能超过全局总配额。请减少分项配额或提高总配额。', true);
      quotaField('global').focus();
      return;
    }
    quotas = Object.fromEntries(fields.map(([id]) => [id, quotaField(id).valueAsNumber]));
    quotas.worktree = quotaField('worktree').checked;
    updateQuotaStatus('并发配置已保存');
    document.dispatchEvent(new Event('pipeline-quota-change'));
  });
  refreshQuotas();

  return {
    get defaults() { return { ...defaults }; },
    get quotas() { return { ...quotas }; },
  };
})();
