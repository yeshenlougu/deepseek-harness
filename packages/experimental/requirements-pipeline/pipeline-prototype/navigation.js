(() => {
  const links = [...document.querySelectorAll('.top-nav a')];
  const views = new Map(links.map(link => [link.hash, document.getElementById(`view-${link.hash.slice(1)}`)]));
  let current;

  function showView() {
    const hash = views.has(location.hash) ? location.hash : '#board';
    if (hash === current) return;
    if (current === '#board') document.querySelector('#dialog[open]')?.close();
    else if (current) views.get(current).querySelector('dialog[open]')?.close();
    const view = views.get(hash);
    for (const [id, panel] of views) panel.hidden = id !== hash;
    for (const link of links) {
      if (link.hash === hash) {
        link.setAttribute('aria-current', 'page');
        document.title = `${link.textContent} · Pipeline Manager`;
      } else {
        link.removeAttribute('aria-current');
      }
    }
    if (current) {
      view.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
    current = hash;
  }

  showView();
  window.addEventListener('hashchange', showView);
})();
