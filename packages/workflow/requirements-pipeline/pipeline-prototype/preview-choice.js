// Form-associated menu shared by the standalone HTML forms and the offline React canvas.
customElements.define('preview-choice', class extends HTMLElement {
  static formAssociated = true;
  #form = this.attachInternals();
  #trigger = document.createElement('button');
  #menu = document.createElement('div');
  #value = '';
  #items = [];

  constructor() {
    super();
    const trigger = this.#trigger;
    const menu = this.#menu;
    trigger.type = 'button';
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.popoverTargetElement = menu;
    menu.popover = 'auto';
    menu.className = 'card-menu choice-menu';
    menu.setAttribute('role', 'menu');
    menu.addEventListener('beforetoggle', event => {
      trigger.setAttribute('aria-expanded', String(event.newState === 'open'));
    });
    menu.addEventListener('toggle', event => {
      if (event.newState !== 'open') return;
      (menu.querySelector('[aria-checked="true"]') ?? menu.firstElementChild)?.focus();
    });
    trigger.onkeydown = event => {
      if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      menu.showPopover({ source: trigger });
    };
    menu.onkeydown = event => {
      if (event.key === 'Tab' || event.key === 'Escape') {
        if (event.key === 'Escape') event.preventDefault();
        menu.hidePopover();
        trigger.focus();
        return;
      }
      const rows = [...menu.children];
      const index = rows.indexOf(document.activeElement);
      const next = { Home: 0, End: rows.length - 1, ArrowDown: (index + 1) % rows.length,
        ArrowUp: (index + rows.length - 1) % rows.length };
      if (!Object.hasOwn(next, event.key)) return;
      event.preventDefault();
      rows[next[event.key]].focus();
    };
    menu.onclick = event => {
      const row = event.target.closest('[role="menuitemradio"]');
      if (!row) return;
      menu.hidePopover();
      trigger.focus();
      if (row.value === this.value) return;
      this.value = row.value;
      this.dispatchEvent(new Event('input', { bubbles: true }));
      this.dispatchEvent(new Event('change', { bubbles: true }));
    };
  }

  connectedCallback() {
    this.replaceChildren(this.#trigger, this.#menu);
    this.#trigger.autofocus = this.hasAttribute('autofocus');
    this.#refresh();
  }

  focus(options) { this.#trigger.focus(options); }
  get value() { return this.#value; }
  set value(value) { this.#value = value; this.#refresh(); }
  set items(items) {
    this.#items = items;
    this.#menu.replaceChildren(...items.map(([value, text]) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.tabIndex = -1;
      row.value = value;
      row.setAttribute('role', 'menuitemradio');
      row.textContent = text;
      return row;
    }));
    this.#refresh();
  }

  #refresh() {
    const label = this.getAttribute('label');
    const text = this.#items.find(([key]) => key === this.value)?.[1] ?? this.getAttribute('placeholder') ?? label;
    this.#form.setFormValue(this.#items.length ? this.value : null);
    this.#trigger.disabled = !this.#items.length;
    this.#trigger.textContent = text;
    this.#trigger.setAttribute('aria-label', label + ' ' + text);
    this.#menu.setAttribute('aria-label', label);
    for (const row of this.#menu.children) row.setAttribute('aria-checked', String(row.value === this.value));
  }
});
