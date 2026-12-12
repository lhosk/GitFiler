/* GitFiler - where repos come from.
 *  GitHub:  2 REST calls (repo info + recursive tree), then file contents from raw.githubusercontent.com
 *           (not rate limited like the API). Private repos / tokens: blobs API.
 *  Fallback: jsDelivr (data.jsdelivr.com listing + cdn.jsdelivr.net files) when the API is rate limited.
 *  Local:   a folder picked with <input webkitdirectory> or dropped on the page.
 *  Cache:   file contents in IndexedDB keyed by git blob sha, so re-opening a repo is instant. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;

  const S = GF.sources = {};

  S.EXAMPLES = ['lhosk/EUSTASS', 'pallets/flask', 'expressjs/express', 'gin-gonic/gin', 'BurntSushi/ripgrep', 'nlohmann/json'];

  /** "owner/name", GitHub URLs (tree/blob/subpath), git@ URLs, owner/name@ref -> {owner, name, ref, path} */
  S.parseRepoInput = function (input) {
    let s = String(input || '').trim();
    if (!s) return null;
    s = s.replace(/^git\+/, '').replace(/\s+/g, '');
    let m = /^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/i.exec(s);
    if (m) return { owner: m[1], name: m[2], ref: null, path: '' };
    m = /^(?:https?:\/\/)?(?:www\.)?(?:github\.com|gitdiagram\.com|githubbox\.com|github1s\.com|gitingest\.com)\/([^/?#]+)\/([^/?#]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^?#]+))?\/?(?:[?#].*)?$/i.exec(s);
    if (m) {
      let ref = null, path = '';
      if (m[3]) {
        const parts = decodeURIComponent(m[3]).split('/');
        ref = parts.shift();
        path = parts.join('/');
      }
      return { owner: m[1], name: m[2], ref, path };
    }
    m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[@#:]([^\s/]+))?(?:\/(.*))?$/.exec(s);
    if (m) return { owner: m[1], name: m[2], ref: m[3] || null, path: m[4] || '' };
    return null;
  };

  S.token = function () { return U.store.get('token', '') || ''; };
  S.setToken = function (t) { if (t) U.store.set('token', t.trim()); else U.store.remove('token'); };

  class FetchError extends Error {
    constructor(msg, status, extra) { super(msg); this.status = status; Object.assign(this, extra || {}); }
  }
  S.FetchError = FetchError;

  async function api(path, opt) {
    const headers = { Accept: 'application/vnd.github+json' };
    const tok = S.token();
    if (tok) headers.Authorization = 'Bearer ' + tok;
    let res;
    try {
      res = await fetch('https://api.github.com' + path, { headers, signal: opt && opt.signal, cache: 'no-cache' });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new FetchError('Could not reach api.github.com (' + e.message + '). Check your internet connection.', 0, { network: true });
    }
    if (res.ok) return res.json();
    const remaining = res.headers.get('x-ratelimit-remaining');
    const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
    let body = null;
    try { body = await res.json(); } catch (e) { /* ignore */ }
    if ((res.status === 403 || res.status === 429) && (remaining === '0' || /rate limit/i.test((body && body.message) || ''))) {
      const when = reset ? new Date(reset).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'soon';
      throw new FetchError('GitHub API rate limit reached (' + (tok ? 'token limit' : '60 requests/hour without a token') + '). It resets at ' + when + '.', res.status, { rateLimited: true, reset });
    }
    if (res.status === 404) throw new FetchError('Not found on GitHub' + (tok ? '' : ' (if it is a private repo, add a token in Settings)') + '.', 404, { notFound: true });
    if (res.status === 401) throw new FetchError('GitHub rejected the token (401). Fix or remove it in Settings.', 401, { badToken: true });
    if (res.status === 409) throw new FetchError('The repository is empty.', 409, { empty: true });
    throw new FetchError('GitHub API error ' + res.status + ': ' + ((body && body.message) || res.statusText), res.status);
  }

  /** Short-lived cache of repo info + tree listings (saves API calls when re-opening). */
  async function cached(key, maxAgeMs, fn) {
    const hit = await U.idb.get('meta', key);
    if (hit && Date.now() - hit.t < maxAgeMs) return hit.v;
    const v = await fn();
    U.idb.put('meta', key, { t: Date.now(), v }).catch(U.noop);
    return v;
  }

  /** Load the file listing of a GitHub repo. Returns a Source: {repo, entries, fetchText(entry)} */
  S.openGitHub = async function (spec, opt) {
    opt = opt || {};
    const onStatus = opt.onStatus || U.noop;
    const owner = spec.owner, name = spec.name;
    let info = null, ref = spec.ref, tree = null, via = 'api';
    try {
      onStatus('Asking GitHub about ' + owner + '/' + name + ' …');
      info = await cached('repo:' + owner + '/' + name, 10 * 60e3, () => api('/repos/' + owner + '/' + name, opt));
      ref = ref || info.default_branch;
      onStatus('Listing files on ' + ref + ' …');
      tree = await cached('tree:' + owner + '/' + name + '@' + ref, 5 * 60e3, () => api('/repos/' + owner + '/' + name + '/git/trees/' + encodeURIComponent(ref) + '?recursive=1', opt));
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      if (!(e.rateLimited || e.network)) throw e;
      // jsDelivr fallback
      onStatus(e.message + ' Trying jsDelivr instead …');
      const jd = await openJsDelivr(spec, opt).catch((err) => { throw new FetchError(e.message + ' The jsDelivr fallback also failed: ' + err.message, e.status, { rateLimited: e.rateLimited }); });
      return jd;
    }
    const entries = [];
    for (const t of tree.tree || []) {
      if (t.type !== 'blob') continue;
      if (spec.path && !(t.path === spec.path || t.path.startsWith(spec.path + '/'))) continue;
      entries.push({ path: t.path, size: t.size || 0, sha: t.sha, mode: t.mode });
    }
    const repo = {
      source: 'github', via, owner, name: info.name || name, ref, path: spec.path || '',
      fullName: info.full_name || owner + '/' + name,
      url: info.html_url || 'https://github.com/' + owner + '/' + name,
      description: info.description || '', stars: info.stargazers_count || 0, forks: info.forks_count || 0,
      language: info.language || '', private: !!info.private, defaultBranch: info.default_branch, pushedAt: info.pushed_at,
      truncated: !!tree.truncated, submodules: (tree.tree || []).filter((t) => t.type === 'commit').map((t) => t.path),
      topics: info.topics || [], license: info.license && info.license.spdx_id,
    };
    const useBlobApi = repo.private;
    return {
      repo,
      entries,
      async fetchText(entry, signal) {
        if (useBlobApi) {
          const headers = { Accept: 'application/vnd.github.raw' };
          const tok = S.token();
          if (tok) headers.Authorization = 'Bearer ' + tok;
          const res = await fetch('https://api.github.com/repos/' + owner + '/' + name + '/git/blobs/' + entry.sha, { headers, signal });
          if (!res.ok) throw new FetchError('blob ' + res.status, res.status);
          return res.text();
        }
        const url = 'https://raw.githubusercontent.com/' + owner + '/' + name + '/' + encodeURIComponent(ref).replace(/%2F/g, '/') + '/' + entry.path.split('/').map(encodeURIComponent).join('/');
        const res = await fetch(url, { signal });
        if (!res.ok) throw new FetchError('raw ' + res.status + ' for ' + entry.path, res.status);
        return res.text();
      },
      cacheKey(entry) { return entry.sha ? 'gh:' + entry.sha : null; },
      fileUrl(path, line) { return repo.url + '/blob/' + encodeURIComponent(ref) + '/' + path.split('/').map(encodeURIComponent).join('/') + (line ? '#L' + line : ''); },
    };
  };

  async function openJsDelivr(spec, opt) {
    const onStatus = (opt && opt.onStatus) || U.noop;
    const refs = spec.ref ? [spec.ref] : ['main', 'master'];
    let listing = null, ref = null, lastErr = null;
    for (const r of refs) {
      try {
        onStatus('Listing files via jsDelivr (' + r + ') …');
        const res = await fetch('https://data.jsdelivr.com/v1/packages/gh/' + spec.owner + '/' + spec.name + '@' + encodeURIComponent(r) + '?structure=flat', { signal: opt && opt.signal });
        if (!res.ok) { lastErr = new Error('jsDelivr ' + res.status); continue; }
        listing = await res.json();
        ref = r;
        break;
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        lastErr = e;
      }
    }
    if (!listing) throw lastErr || new Error('jsDelivr could not list the repo');
    const entries = [];
    for (const f of listing.files || []) {
      const path = f.name.replace(/^\//, '');
      if (spec.path && !(path === spec.path || path.startsWith(spec.path + '/'))) continue;
      entries.push({ path, size: f.size || 0, sha: null, hash: f.hash });
    }
    const repo = {
      source: 'github', via: 'jsdelivr', owner: spec.owner, name: spec.name, ref, path: spec.path || '',
      fullName: spec.owner + '/' + spec.name, url: 'https://github.com/' + spec.owner + '/' + spec.name,
      description: '', stars: 0, language: '', private: false, truncated: false, submodules: [], topics: [],
    };
    return {
      repo,
      entries,
      async fetchText(entry, signal) {
        const res = await fetch('https://cdn.jsdelivr.net/gh/' + spec.owner + '/' + spec.name + '@' + encodeURIComponent(ref) + '/' + entry.path.split('/').map(encodeURIComponent).join('/'), { signal });
        if (!res.ok) throw new FetchError('jsDelivr ' + res.status + ' for ' + entry.path, res.status);
        return res.text();
      },
      cacheKey(entry) { return entry.hash ? 'jd:' + entry.hash : null; },
      fileUrl(path, line) { return repo.url + '/blob/' + encodeURIComponent(ref) + '/' + path.split('/').map(encodeURIComponent).join('/') + (line ? '#L' + line : ''); },
    };
  }
  S.openJsDelivr = openJsDelivr;

  /** A folder chosen with <input type=file webkitdirectory> (FileList) or collected from drag & drop ([{path, file}]). */
  S.openLocal = function (items, label) {
    const list = [];
    if (items && typeof items.length === 'number' && items[0] && items[0].webkitRelativePath !== undefined) {
      for (const f of items) list.push({ path: f.webkitRelativePath || f.name, file: f });
    } else for (const it of items || []) list.push(it);
    // strip the common top folder
    let rootName = label || 'local';
    if (list.length && list.every((x) => x.path.includes('/'))) {
      const first = list[0].path.split('/')[0];
      if (list.every((x) => x.path.split('/')[0] === first)) {
        rootName = label || first;
        for (const x of list) x.path = x.path.slice(first.length + 1);
      }
    }
    const byPath = new Map();
    const entries = [];
    for (const x of list) {
      if (!x.path || /(^|\/)\.git\//.test(x.path)) continue;
      byPath.set(x.path, x.file);
      entries.push({ path: x.path, size: x.file.size, sha: null, lastModified: x.file.lastModified });
    }
    const repo = { source: 'local', via: 'local', owner: 'local', name: rootName, ref: '', path: '', fullName: rootName, url: '', description: 'Local folder', stars: 0, truncated: false, submodules: [] };
    return {
      repo,
      entries,
      async fetchText(entry) { return byPath.get(entry.path).text(); },
      cacheKey() { return null; },
      fileUrl() { return null; },
    };
  };

  /** Collect files from a drag & drop DataTransfer (folders included). Resolves to [{path, file}] */
  S.collectDropped = async function (dataTransfer) {
    const out = [];
    const items = [...(dataTransfer.items || [])].map((it) => it.webkitGetAsEntry && it.webkitGetAsEntry()).filter(Boolean);
    const readAll = (dirReader) => new Promise((resolve) => {
      const all = [];
      const next = () => dirReader.readEntries((batch) => { if (!batch.length) resolve(all); else { all.push(...batch); next(); } }, () => resolve(all));
      next();
    });
    async function walk(entry, prefix) {
      if (entry.isFile) {
        const file = await new Promise((res, rej) => entry.file(res, rej)).catch(() => null);
        if (file) out.push({ path: prefix + entry.name, file });
      } else if (entry.isDirectory) {
        if (/^(node_modules|\.git|__pycache__|\.venv|venv)$/.test(entry.name)) return;
        const kids = await readAll(entry.createReader());
        for (const k of kids) await walk(k, prefix + entry.name + '/');
      }
    }
    for (const it of items) await walk(it, '');
    if (!out.length) for (const f of dataTransfer.files || []) out.push({ path: f.name, file: f });
    return out;
  };

  /**
   * Download the text of many files with a concurrency limit, the IndexedDB cache, binary detection,
   * progress and cancellation. Returns Map(path -> text).
   */
  S.fetchAll = async function (source, entries, opt) {
    opt = Object.assign({ concurrency: 12, onProgress: U.noop, signal: null }, opt);
    const out = new Map();
    const keys = entries.map((e) => source.cacheKey(e));
    let cachedHits = 0, failed = [];
    // cache lookup
    const known = keys.filter(Boolean);
    if (known.length) {
      const got = await U.idb.getMany('blobs', known).catch(() => new Map());
      entries.forEach((e, i) => { const k = keys[i]; if (k && got.has(k)) { out.set(e.path, got.get(k)); cachedHits++; } });
    }
    const todo = entries.filter((e) => !out.has(e.path));
    let done = entries.length - todo.length;
    opt.onProgress({ done, total: entries.length, cached: cachedHits });
    const toStore = [];
    let i = 0;
    async function worker() {
      while (i < todo.length) {
        if (opt.signal && opt.signal.aborted) return;
        const e = todo[i++];
        let text = null;
        for (let attempt = 0; attempt < 3 && text == null; attempt++) {
          try {
            text = await source.fetchText(e, opt.signal);
          } catch (err) {
            if (err.name === 'AbortError') return;
            if (err.status === 404) break;
            if (err.status === 429 || err.status === 403) await U.sleep(800 * (attempt + 1));
            else await U.sleep(200 * (attempt + 1));
          }
        }
        if (text == null) failed.push(e.path);
        else if (/\u0000/.test(text.slice(0, 8000))) { /* binary - skip */ }
        else {
          out.set(e.path, text);
          const k = source.cacheKey(e);
          if (k) toStore.push([k, text]);
        }
        done++;
        opt.onProgress({ done, total: entries.length, cached: cachedHits, path: e.path });
      }
    }
    const workers = [];
    for (let w = 0; w < Math.min(opt.concurrency, todo.length); w++) workers.push(worker());
    await Promise.all(workers);
    if (opt.signal && opt.signal.aborted) { const err = new Error('Cancelled'); err.name = 'AbortError'; throw err; }
    if (toStore.length) U.idb.putMany('blobs', toStore).catch(U.noop);
    out.failed = failed;
    return out;
  };
})(typeof window !== 'undefined' ? window : globalThis);
