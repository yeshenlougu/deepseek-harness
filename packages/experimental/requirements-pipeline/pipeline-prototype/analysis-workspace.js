const analysisWorkspace = (() => {
  const defaultRoot = 'D:\\DSH\\工作区';
  const linkedRoot = `${defaultRoot}\\需求分析`;
  const labels = { default: '默认工作区', single: '仓库根目录', common: '共同父目录', linked: '软链接工作区' };

  function parsePath(path) {
    const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(path);
    const separator = windows ? '\\' : '/';
    const value = windows ? path.replaceAll('/', separator) : path;
    const prefix = windows ? value.match(/^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+|\\\\)/i)[0] : '/';
    const parts = [];
    for (const part of value.slice(prefix.length).split(separator)) {
      if (part === '..') parts.pop();
      else if (part && part !== '.') parts.push(part);
    }
    const root = prefix.endsWith(separator) ? prefix : prefix + separator;
    const full = root + parts.join(separator);
    return { full, parent: root + parts.slice(0, -1).join(separator), key: windows ? full.toLowerCase() : full };
  }

  function plan(repositories, name = '') {
    const entries = repositories.map(repo => ({ ...repo, pathInfo: parsePath(repo.path) }));
    const parents = new Set(entries.map(repo => parsePath(repo.pathInfo.parent).key));
    let mode = 'default';
    let path = defaultRoot;
    if (entries.length === 1) {
      mode = 'single';
      path = entries[0].pathInfo.full;
    } else if (entries.length > 1 && parents.size === 1) {
      mode = 'common';
      path = entries[0].pathInfo.parent;
    } else if (entries.length > 1) {
      mode = 'linked';
      path = `${linkedRoot}\\${name || '<目录名>'}`;
    }
    const links = mode === 'linked' ? entries.map(repo => ({ name: repo.name, target: repo.pathInfo.full })) : [];
    return { mode, path, links, label: labels[mode], repositoryKeys: entries.map(repo => repo.pathInfo.key) };
  }

  function nameError(name, workspace, usedPaths) {
    if (!name.trim()) return '请输入工作区目录名。';
    if (name.length > 80 || name !== name.trim() || /[<>:"/\\|?*\u0000-\u001f]|\.$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name)) {
      return '请输入有效的目录名（1–80 字符，避免路径分隔符、首尾空格和系统保留名称）。';
    }
    const key = parsePath(workspace.path).key;
    if (usedPaths.some(path => {
      const other = parsePath(path).key;
      return other === key || other.startsWith(`${key}\\`);
    })) return '此目录已被使用，请换一个名称。';
    return '';
  }

  return { plan, nameError };
})();
