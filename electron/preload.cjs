"use strict";

const { ipcRenderer } = require("electron");

const CUSTOM_PATH_LABELS = new Set([
  "Custom path...",
  "Custom path…",
  "自定义路径…",
  "自訂路徑…",
]);
const ADD_PLUGIN_LABELS = new Set([
  "Add plugin",
  "添加插件",
  "新增插件",
  "添加外掛",
  "新增外掛",
]);
const MARKETPLACE_TYPES = [
  ["", "全部类型"],
  ["extension", "扩展"],
  ["skill", "技能"],
  ["theme", "主题"],
  ["prompt", "提示词"],
];
const MARKETPLACE_SORTS = [
  ["downloads", "下载最多"],
  ["recent", "最近更新"],
  ["name", "名称排序"],
];
let bypassNextClick = false;
let directoryDialogOpen = false;
let marketplacePanel = null;
let marketplaceSearchTimer = null;
let marketplaceMutationScheduled = false;
let desktopEnhancementScheduled = false;
let pdfUploadInProgress = false;
let desktopToastTimer = null;
let currentSessionId = null;
let attachmentDraftId = null;

function discardCurrentAttachmentDraft() {
  const draftId = attachmentDraftId;
  attachmentDraftId = null;
  if (draftId) {
    void ipcRenderer.invoke("pi-desktop:discard-attachment-draft", draftId).catch(() => {});
  }
}

ipcRenderer.on("pi-desktop:session-active", (_event, value) => {
  const sessionId = typeof value?.sessionId === "string" ? value.sessionId : null;
  if (!sessionId) return;
  if (attachmentDraftId) discardCurrentAttachmentDraft();
  currentSessionId = sessionId;
});

ipcRenderer.on("pi-desktop:session-created", (_event, value) => {
  const sessionId = typeof value?.sessionId === "string" ? value.sessionId : null;
  if (!sessionId) return;
  if (!value?.draftId || value.draftId === attachmentDraftId) attachmentDraftId = null;
  currentSessionId = sessionId;
});

ipcRenderer.on("pi-desktop:session-deleted", (_event, value) => {
  if (value?.sessionId === currentSessionId) currentSessionId = null;
});

const systemFileSearchState = {
  scope: "project",
  query: "",
  loading: false,
  error: null,
  results: [],
  selectedIndex: 0,
  requestId: 0,
  timer: null,
  pendingMention: null,
  browsing: false,
};

const marketplaceState = {
  mode: "market",
  query: "",
  type: "",
  sort: "downloads",
  page: 1,
  scope: "global",
  cwd: null,
  projectResourcesLoaded: true,
  installedPackages: [],
  result: null,
  loading: false,
  error: null,
  notice: null,
  installing: null,
  requestId: 0,
  searchComposing: false,
};

function installVersionBadge(version) {
  const style = document.createElement("style");
  style.dataset.piDesktopVersionStyle = "true";
  style.textContent = `
    button[data-pi-desktop-version] {
      display: inline-flex !important;
      align-items: baseline !important;
      gap: 7px !important;
    }

    button[data-pi-desktop-version]::after {
      content: "App v" attr(data-pi-desktop-version);
      padding: 1px 5px;
      border: 1px solid var(--border);
      border-radius: 999px;
      background: var(--bg-hover);
      color: var(--text-muted);
      font-family: var(--font-mono);
      font-size: 9px;
      font-weight: 600;
      line-height: 1.4;
      letter-spacing: 0;
      white-space: nowrap;
    }
  `;
  document.head.append(style);

  const addBadge = () => {
    if (document.querySelector("button[data-pi-desktop-version]")) return;

    const logoButton = [...document.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Pi Web",
    );
    if (!logoButton) return;

    logoButton.dataset.piDesktopVersion = version;
    logoButton.title = `Pi Agent Desktop v${version}`;
  };

  addBadge();
  new MutationObserver(addBadge).observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
}

function installBrandIcon(dataUrl) {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/png;base64,")) {
    return;
  }

  const style = document.createElement("style");
  style.dataset.piDesktopBrandStyle = "true";
  style.textContent = `
    button.sidebar-brand[data-pi-desktop-brand] {
      display: inline-flex !important;
      align-items: center !important;
      gap: 7px !important;
    }

    button.sidebar-brand[data-pi-desktop-brand]::before {
      width: 28px;
      height: 28px;
      flex: 0 0 28px;
      border-radius: 9px;
      background: center / contain no-repeat var(--pi-desktop-brand-icon);
      content: "";
    }

    img.new-session-logo[data-pi-desktop-brand] {
      width: 44px !important;
      height: 44px !important;
      object-fit: contain;
    }
  `;
  document.head.append(style);

  const replaceIcons = () => {
    for (const button of document.querySelectorAll("button.sidebar-brand")) {
      if (!(button instanceof HTMLButtonElement)) continue;
      button.dataset.piDesktopBrand = "true";
      button.style.setProperty("--pi-desktop-brand-icon", `url("${dataUrl}")`);
    }

    for (const image of document.querySelectorAll("img.new-session-logo")) {
      if (!(image instanceof HTMLImageElement)) continue;
      image.dataset.piDesktopBrand = "true";
      if (image.src !== dataUrl) image.src = dataUrl;
    }
  };

  replaceIcons();
  new MutationObserver(replaceIcons).observe(document.body, {
    childList: true,
    subtree: true,
  });
}

window.addEventListener("DOMContentLoaded", () => {
  ipcRenderer
    .invoke("pi-desktop:get-brand-icon")
    .then(installBrandIcon)
    .catch(() => {});

  ipcRenderer
    .invoke("pi-desktop:get-app-version")
    .then((version) => {
      if (typeof version === "string" && version) installVersionBadge(version);
    })
    .catch(() => {});

  installPluginMarketplace();
  installClaudeStyle();
  installGlobalFileSearch();
  installPdfAttachments();
});

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function safePiDevUrl(value, fallback = "https://pi.dev/packages") {
  try {
    const url = new URL(value, "https://pi.dev");
    return url.protocol === "https:" && url.hostname === "pi.dev"
      ? url.toString()
      : fallback;
  } catch {
    return fallback;
  }
}

function getCurrentProjectDirectory() {
  const resources = performance.getEntriesByType("resource").slice().reverse();
  for (const resource of resources) {
    try {
      const url = new URL(resource.name);
      const cwd = url.searchParams.get("cwd");
      if (cwd && url.pathname.startsWith("/api/")) return cwd;
    } catch {
      // Ignore malformed performance entries.
    }
  }
  return null;
}

function formatTargetPath() {
  if (marketplaceState.scope === "global") return "~/.pi/agent/{npm,git}";
  const project = marketplaceState.cwd || "<当前项目>";
  return `${project.replace(/[\\/]+$/, "")}/.pi/{npm,git}`;
}

function normalizeInstalledScope(scope) {
  return scope === "project" ? "project" : "global";
}

function packageNameFromSource(source) {
  if (typeof source !== "string" || !source.startsWith("npm:")) return null;
  const value = source.slice(4);
  if (value.startsWith("@")) {
    const versionSeparator = value.indexOf("@", value.indexOf("/") + 1);
    return versionSeparator > 0 ? value.slice(0, versionSeparator) : value;
  }
  const versionSeparator = value.lastIndexOf("@");
  return versionSeparator > 0 ? value.slice(0, versionSeparator) : value;
}

function findInstalledPackage(name, scope) {
  return marketplaceState.installedPackages.find((plugin) => {
    const installedName = plugin.packageName || packageNameFromSource(plugin.source);
    return installedName === name && normalizeInstalledScope(plugin.scope) === scope;
  });
}

function parseMarketplacePage(payload) {
  const documentNode = new DOMParser().parseFromString(payload.html, "text/html");
  const seen = new Set();
  const packages = [];

  for (const card of documentNode.querySelectorAll('[data-package-card="true"]')) {
    const name = card.getAttribute("data-package-name")?.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);

    const detailLink = card.querySelector("[data-package-link]")?.getAttribute("href");
    const meta = [...card.querySelectorAll(".packages-meta > span")].map((item) =>
      item.textContent?.trim(),
    );
    const types = [...card.querySelectorAll(".packages-badge")]
      .map((badge) => badge.textContent?.trim())
      .filter(Boolean);

    packages.push({
      name,
      description: card.querySelector(".packages-desc")?.textContent?.trim() || "暂无描述",
      author: meta[0] || "",
      downloads: meta[1] || "",
      updated: meta[2] || "",
      types,
      detailUrl: safePiDevUrl(detailLink),
    });
  }

  const pageText = documentNode.body?.textContent || "";
  const rangeMatch = pageText.match(/([\d,]+)\s*[-–]\s*([\d,]+)\s*\/\s*([\d,]+)/);
  const start = rangeMatch ? Number(rangeMatch[1].replaceAll(",", "")) : 0;
  const end = rangeMatch ? Number(rangeMatch[2].replaceAll(",", "")) : packages.length;
  const total = rangeMatch ? Number(rangeMatch[3].replaceAll(",", "")) : packages.length;

  return {
    packages,
    start,
    end,
    total,
    hasPrevious: payload.options.page > 1,
    hasNext: end < total || packages.length >= 50,
  };
}

async function refreshInstalledPlugins() {
  marketplaceState.cwd = getCurrentProjectDirectory() || marketplaceState.cwd;
  if (!marketplaceState.cwd) return;

  try {
    const response = await fetch(
      `/api/plugins?cwd=${encodeURIComponent(marketplaceState.cwd)}`,
      { cache: "no-store" },
    );
    if (!response.ok) return;
    const data = await response.json();
    marketplaceState.installedPackages = Array.isArray(data.packages) ? data.packages : [];
    marketplaceState.projectResourcesLoaded = data.projectResourcesLoaded !== false;
    if (!marketplaceState.projectResourcesLoaded && marketplaceState.scope === "project") {
      marketplaceState.scope = "global";
    }
  } catch {
    // Marketplace browsing can still work when the installed-package request fails.
  }
}

async function loadMarketplacePage() {
  const requestId = ++marketplaceState.requestId;
  marketplaceState.loading = true;
  marketplaceState.error = null;
  marketplaceState.notice = null;
  renderMarketplace();

  try {
    const [payload] = await Promise.all([
      ipcRenderer.invoke("pi-desktop:get-marketplace-page", {
        query: marketplaceState.query,
        type: marketplaceState.type,
        sort: marketplaceState.sort,
        page: marketplaceState.page,
      }),
      refreshInstalledPlugins(),
    ]);
    if (requestId !== marketplaceState.requestId) return;
    marketplaceState.result = parseMarketplacePage(payload);
  } catch (error) {
    if (requestId !== marketplaceState.requestId) return;
    marketplaceState.error = error instanceof Error ? error.message : String(error);
  } finally {
    if (requestId === marketplaceState.requestId) {
      marketplaceState.loading = false;
      renderMarketplace();
    }
  }
}

function renderMarketplaceCards() {
  if (marketplaceState.loading && !marketplaceState.result) {
    return `
      <div class="pi-market-empty pi-market-loading">
        <span class="pi-market-spinner" aria-hidden="true"></span>
        <strong>正在读取 pi.dev 插件市场…</strong>
      </div>`;
  }

  if (marketplaceState.error) {
    return `
      <div class="pi-market-empty">
        <strong>暂时无法读取插件市场</strong>
        <span>${escapeHtml(marketplaceState.error)}</span>
        <div class="pi-market-empty-actions">
          <button type="button" class="pi-market-button" data-market-action="retry">重试</button>
          <button type="button" class="pi-market-button secondary" data-market-mode="manual">手动添加</button>
        </div>
      </div>`;
  }

  const result = marketplaceState.result;
  if (!result || result.packages.length === 0) {
    return `
      <div class="pi-market-empty">
        <strong>没有找到匹配的插件</strong>
        <span>可以换一个关键词，或使用“手动添加”安装市场外的插件。</span>
      </div>`;
  }

  return `
    <div class="pi-market-grid">
      ${result.packages
        .map((plugin) => {
          const installed = findInstalledPackage(plugin.name, marketplaceState.scope);
          const types = plugin.types.length ? plugin.types : ["package"];
          const meta = [plugin.author, plugin.downloads, plugin.updated].filter(Boolean);
          return `
            <article class="pi-market-card">
              <div class="pi-market-card-heading">
                <div class="pi-market-package-title">
                  <strong>${escapeHtml(plugin.name)}</strong>
                  <div class="pi-market-badges">
                    ${types.map((type) => `<span>${escapeHtml(type)}</span>`).join("")}
                  </div>
                </div>
                <a href="${escapeHtml(plugin.detailUrl)}" target="_blank" rel="noreferrer" title="在 pi.dev 查看详情">详情 ↗</a>
              </div>
              <p>${escapeHtml(plugin.description)}</p>
              <div class="pi-market-meta">${meta.map((item) => `<span>${escapeHtml(item)}</span>`).join("")}</div>
              ${
                installed?.installedPath
                  ? `<div class="pi-market-installed-path" title="${escapeHtml(installed.installedPath)}">${escapeHtml(installed.installedPath)}</div>`
                  : ""
              }
              <button
                type="button"
                class="pi-market-install"
                data-market-install="${escapeHtml(plugin.name)}"
                ${installed || marketplaceState.installing ? "disabled" : ""}
              >${
                installed
                  ? `已安装 · ${marketplaceState.scope === "global" ? "全局" : "项目"}`
                  : marketplaceState.installing === plugin.name
                    ? "安装中…"
                    : `安装到${marketplaceState.scope === "global" ? "全局" : "项目"}`
              }</button>
            </article>`;
        })
        .join("")}
    </div>`;
}

function renderMarketplace() {
  const root = document.querySelector("[data-pi-plugin-marketplace]");
  if (!(root instanceof HTMLElement)) return;

  const activeSearch = document.activeElement;
  const restoreSearchFocus =
    activeSearch instanceof HTMLInputElement &&
    activeSearch.matches("[data-market-search]");
  const selectionStart = restoreSearchFocus ? activeSearch.selectionStart : null;
  const selectionEnd = restoreSearchFocus ? activeSearch.selectionEnd : null;
  const manual = marketplaceState.mode === "manual";
  root.classList.toggle("is-manual", manual);
  root.innerHTML = `
    <div class="pi-market-topbar">
      <div class="pi-market-tabs" role="tablist" aria-label="插件添加方式">
        <button type="button" data-market-mode="market" class="${manual ? "" : "active"}" role="tab" aria-selected="${!manual}">插件市场</button>
        <button type="button" data-market-mode="manual" class="${manual ? "active" : ""}" role="tab" aria-selected="${manual}">手动添加</button>
      </div>
      <a href="https://pi.dev/packages" target="_blank" rel="noreferrer" class="pi-market-official">Pi 插件市场 ↗</a>
    </div>
    ${
      manual
        ? `<div class="pi-market-manual-note">支持 npm、Git 仓库或本地绝对路径；安装后仍会在左侧列表显示插件及安装路径。</div>`
        : `<div class="pi-market-content">
            <div class="pi-market-intro">
              <div>
                <h2>插件市场</h2>
                <p>浏览 pi.dev 收录的插件，并直接安装到全局或当前项目。</p>
              </div>
              <div class="pi-market-count">${
                marketplaceState.result?.total
                  ? `${marketplaceState.result.total.toLocaleString()} 个插件`
                  : "来自 pi.dev"
              }</div>
            </div>
            <div class="pi-market-controls">
              <label class="pi-market-search">
                <span aria-hidden="true">⌕</span>
                <input type="search" data-market-search placeholder="搜索插件名称或描述" value="${escapeHtml(marketplaceState.query)}" />
              </label>
              <select data-market-type aria-label="插件类型">
                ${MARKETPLACE_TYPES.map(([value, label]) => `<option value="${value}" ${marketplaceState.type === value ? "selected" : ""}>${label}</option>`).join("")}
              </select>
              <select data-market-sort aria-label="排序方式">
                ${MARKETPLACE_SORTS.map(([value, label]) => `<option value="${value}" ${marketplaceState.sort === value ? "selected" : ""}>${label}</option>`).join("")}
              </select>
            </div>
            <div class="pi-market-target">
              <div class="pi-market-scope" role="group" aria-label="安装范围">
                <button type="button" data-market-scope="global" class="${marketplaceState.scope === "global" ? "active" : ""}">全局</button>
                <button type="button" data-market-scope="project" class="${marketplaceState.scope === "project" ? "active" : ""}" ${marketplaceState.projectResourcesLoaded ? "" : "disabled"}>项目</button>
              </div>
              <div class="pi-market-path"><span>安装位置</span><code title="${escapeHtml(formatTargetPath())}">${escapeHtml(formatTargetPath())}</code></div>
            </div>
            ${
              marketplaceState.projectResourcesLoaded
                ? ""
                : `<div class="pi-market-warning">当前项目尚未被信任，暂时只能安装全局插件。信任项目后即可选择“项目”。</div>`
            }
            ${
              marketplaceState.notice
                ? `<div class="pi-market-notice">${escapeHtml(marketplaceState.notice)}</div>`
                : ""
            }
            <div class="pi-market-results ${marketplaceState.loading ? "is-refreshing" : ""}">
              ${renderMarketplaceCards()}
            </div>
            ${
              marketplaceState.result && !marketplaceState.error && marketplaceState.result.packages.length
                ? `<div class="pi-market-pagination">
                    <span>${marketplaceState.result.start.toLocaleString()}–${marketplaceState.result.end.toLocaleString()} / ${marketplaceState.result.total.toLocaleString()}</span>
                    <div>
                      <button type="button" data-market-page="previous" ${marketplaceState.result.hasPrevious && !marketplaceState.loading ? "" : "disabled"}>上一页</button>
                      <span>第 ${marketplaceState.page} 页</span>
                      <button type="button" data-market-page="next" ${marketplaceState.result.hasNext && !marketplaceState.loading ? "" : "disabled"}>下一页</button>
                    </div>
                  </div>`
                : ""
            }
          </div>`
            }`;

  if (restoreSearchFocus && !manual) {
    const nextSearch = root.querySelector("[data-market-search]");
    if (nextSearch instanceof HTMLInputElement) {
      nextSearch.focus({ preventScroll: true });
      if (selectionStart !== null && selectionEnd !== null) {
        nextSearch.setSelectionRange(selectionStart, selectionEnd);
      }
    }
  }

  const detail = root.parentElement;
  if (detail) {
    for (const child of detail.children) {
      if (child === root) continue;
      child.toggleAttribute("data-pi-market-hidden", !manual);
    }
  }
}

function findAddPluginButton(panel) {
  return [...panel.querySelectorAll("button.config-list-action-button")].find((button) =>
    ADD_PLUGIN_LABELS.has(button.textContent?.trim()),
  );
}

async function installMarketplacePackage(name) {
  const root = document.querySelector("[data-pi-plugin-marketplace]");
  if (!(root instanceof HTMLElement) || marketplaceState.installing) return;

  const cwd = getCurrentProjectDirectory() || marketplaceState.cwd;
  if (!cwd) {
    marketplaceState.notice = "无法确定当前项目目录，请重新打开设置后重试。";
    renderMarketplace();
    return;
  }

  if (marketplaceState.scope === "project" && !marketplaceState.projectResourcesLoaded) {
    marketplaceState.notice = "当前项目不可安装项目级插件，请先信任项目或改选全局。";
    renderMarketplace();
    return;
  }

  marketplaceState.installing = name;
  marketplaceState.notice = null;
  renderMarketplace();

  try {
    const source = `npm:${name}`;
    const response = await fetch("/api/plugins", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cwd,
        action: "install",
        source,
        scope: marketplaceState.scope,
      }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(
        typeof data?.error === "string" && data.error
          ? data.error
          : `安装请求失败（HTTP ${response.status}）`,
      );
    }

    marketplaceState.cwd = cwd;
    marketplaceState.installedPackages = Array.isArray(data?.packages) ? data.packages : [];
    marketplaceState.projectResourcesLoaded = data?.projectResourcesLoaded !== false;
    const installed = findInstalledPackage(name, marketplaceState.scope);
    marketplaceState.notice = installed?.installedPath
      ? `安装完成：${installed.installedPath}`
      : `安装完成：${source}`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    marketplaceState.notice = `安装失败：${message}`;
  } finally {
    marketplaceState.installing = null;
    renderMarketplace();
  }
}

function handleMarketplaceClick(event) {
  const target = event.target;
  if (!(target instanceof Element)) return;

  const modeButton = target.closest("[data-market-mode]");
  if (modeButton) {
    marketplaceState.mode = modeButton.getAttribute("data-market-mode") === "manual"
      ? "manual"
      : "market";
    renderMarketplace();
    if (marketplaceState.mode === "market" && !marketplaceState.result) {
      void loadMarketplacePage();
    }
    return;
  }

  const scopeButton = target.closest("[data-market-scope]");
  if (scopeButton && !scopeButton.hasAttribute("disabled")) {
    marketplaceState.scope = scopeButton.getAttribute("data-market-scope") === "project"
      ? "project"
      : "global";
    marketplaceState.notice = null;
    renderMarketplace();
    return;
  }

  const pageButton = target.closest("[data-market-page]");
  if (pageButton && !pageButton.hasAttribute("disabled")) {
    marketplaceState.page += pageButton.getAttribute("data-market-page") === "next" ? 1 : -1;
    marketplaceState.page = Math.max(1, marketplaceState.page);
    void loadMarketplacePage();
    document.querySelector("[data-pi-plugin-marketplace]")?.scrollIntoView({ block: "start" });
    return;
  }

  if (target.closest('[data-market-action="retry"]')) {
    void loadMarketplacePage();
    return;
  }

  const installButton = target.closest("[data-market-install]");
  if (installButton && !installButton.hasAttribute("disabled")) {
    const name = installButton.getAttribute("data-market-install");
    if (name) void installMarketplacePackage(name);
  }
}

function handleMarketplaceInput(event) {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !target.matches("[data-market-search]")) return;
  marketplaceState.query = target.value;
  marketplaceState.page = 1;
  if (event.isComposing || marketplaceState.searchComposing) return;
  clearTimeout(marketplaceSearchTimer);
  marketplaceSearchTimer = setTimeout(() => void loadMarketplacePage(), 700);
}

function handleMarketplaceCompositionStart(event) {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !target.matches("[data-market-search]")) return;
  marketplaceState.searchComposing = true;
  clearTimeout(marketplaceSearchTimer);
}

function handleMarketplaceCompositionEnd(event) {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !target.matches("[data-market-search]")) return;
  marketplaceState.searchComposing = false;
  marketplaceState.query = target.value;
  marketplaceState.page = 1;
  clearTimeout(marketplaceSearchTimer);
  marketplaceSearchTimer = setTimeout(() => void loadMarketplacePage(), 700);
}

function handleMarketplaceChange(event) {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement)) return;
  if (target.matches("[data-market-type]")) marketplaceState.type = target.value;
  else if (target.matches("[data-market-sort]")) marketplaceState.sort = target.value;
  else return;
  marketplaceState.page = 1;
  void loadMarketplacePage();
}

function ensureMarketplaceStyle() {
  if (document.querySelector("style[data-pi-plugin-marketplace-style]")) return;
  const style = document.createElement("style");
  style.dataset.piPluginMarketplaceStyle = "true";
  style.textContent = `
    [data-pi-market-hidden] { display: none !important; }
    [data-pi-plugin-marketplace] { min-width: 0; color: var(--text-primary); }
    [data-pi-plugin-marketplace].is-manual { border-bottom: 1px solid var(--border); }
    .pi-market-topbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 18px 24px 0; }
    .pi-market-tabs { display: inline-flex; padding: 3px; border: 1px solid var(--border); border-radius: 10px; background: var(--bg-secondary); }
    .pi-market-tabs button { border: 0; border-radius: 7px; padding: 7px 14px; background: transparent; color: var(--text-secondary); font: inherit; cursor: pointer; }
    .pi-market-tabs button.active { background: var(--bg-primary); color: var(--text-primary); box-shadow: 0 1px 3px rgba(0,0,0,.12); }
    .pi-market-official { color: var(--accent); font-size: 13px; text-decoration: none; white-space: nowrap; }
    .pi-market-content { padding: 22px 24px 28px; }
    .pi-market-intro { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; margin-bottom: 18px; }
    .pi-market-intro h2 { margin: 0 0 5px; font-size: 22px; }
    .pi-market-intro p { margin: 0; color: var(--text-muted); font-size: 13px; }
    .pi-market-count { padding: 5px 9px; border: 1px solid var(--border); border-radius: 999px; color: var(--text-muted); font-size: 11px; white-space: nowrap; }
    .pi-market-controls { display: grid; grid-template-columns: minmax(220px, 1fr) 130px 130px; gap: 10px; }
    .pi-market-search { display: flex; align-items: center; gap: 8px; height: 38px; padding: 0 11px; border: 1px solid var(--border); border-radius: 9px; background: var(--bg-primary); color: var(--text-muted); }
    .pi-market-search:focus-within { border-color: var(--accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 16%, transparent); }
    .pi-market-search input { width: 100%; border: 0; outline: 0; background: transparent; color: var(--text-primary); font: inherit; font-size: 13px; }
    .pi-market-controls select { height: 38px; border: 1px solid var(--border); border-radius: 9px; padding: 0 9px; background: var(--bg-primary); color: var(--text-primary); font: inherit; font-size: 13px; }
    .pi-market-target { display: flex; align-items: center; gap: 14px; margin-top: 12px; }
    .pi-market-scope { display: inline-flex; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; flex: 0 0 auto; }
    .pi-market-scope button { min-width: 62px; border: 0; border-right: 1px solid var(--border); padding: 7px 12px; background: var(--bg-primary); color: var(--text-secondary); font: inherit; cursor: pointer; }
    .pi-market-scope button:last-child { border-right: 0; }
    .pi-market-scope button.active { background: var(--accent); color: white; }
    .pi-market-scope button:disabled { cursor: not-allowed; opacity: .45; }
    .pi-market-path { display: flex; align-items: center; min-width: 0; gap: 8px; color: var(--text-muted); font-size: 11px; }
    .pi-market-path code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary); }
    .pi-market-warning, .pi-market-notice { margin-top: 10px; padding: 8px 10px; border-radius: 8px; font-size: 12px; }
    .pi-market-warning { background: color-mix(in srgb, #f59e0b 12%, transparent); color: #b87508; }
    .pi-market-notice { background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--text-secondary); }
    .pi-market-results { margin-top: 18px; transition: opacity .15s; }
    .pi-market-results.is-refreshing { opacity: .55; pointer-events: none; }
    .pi-market-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 11px; }
    .pi-market-card { display: flex; flex-direction: column; min-width: 0; min-height: 170px; padding: 15px; border: 1px solid var(--border); border-radius: 11px; background: var(--bg-primary); }
    .pi-market-card:hover { border-color: color-mix(in srgb, var(--accent) 50%, var(--border)); }
    .pi-market-card-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
    .pi-market-package-title { min-width: 0; }
    .pi-market-package-title > strong { display: block; overflow: hidden; color: var(--text-primary); font-family: var(--font-mono); font-size: 13px; text-overflow: ellipsis; white-space: nowrap; }
    .pi-market-card-heading > a { flex: 0 0 auto; color: var(--accent); font-size: 11px; text-decoration: none; }
    .pi-market-badges { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
    .pi-market-badges span { padding: 2px 5px; border-radius: 5px; background: var(--bg-hover); color: var(--text-muted); font-size: 9px; text-transform: uppercase; }
    .pi-market-card > p { display: -webkit-box; overflow: hidden; margin: 10px 0; color: var(--text-secondary); font-size: 12px; line-height: 1.5; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    .pi-market-meta { display: flex; flex-wrap: wrap; gap: 5px 10px; margin-top: auto; color: var(--text-muted); font-size: 10px; }
    .pi-market-installed-path { overflow: hidden; margin-top: 8px; color: var(--text-muted); font-family: var(--font-mono); font-size: 9px; text-overflow: ellipsis; white-space: nowrap; }
    .pi-market-install { width: 100%; margin-top: 11px; border: 0; border-radius: 8px; padding: 8px 10px; background: var(--accent); color: white; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
    .pi-market-install:disabled { background: var(--bg-hover); color: var(--text-muted); cursor: default; }
    .pi-market-empty { display: flex; min-height: 220px; flex-direction: column; align-items: center; justify-content: center; gap: 8px; border: 1px dashed var(--border); border-radius: 11px; color: var(--text-muted); text-align: center; }
    .pi-market-empty strong { color: var(--text-secondary); }
    .pi-market-empty span { max-width: 480px; font-size: 12px; }
    .pi-market-empty-actions { display: flex; gap: 8px; margin-top: 8px; }
    .pi-market-button { border: 0; border-radius: 7px; padding: 7px 12px; background: var(--accent); color: white; font: inherit; cursor: pointer; }
    .pi-market-button.secondary { border: 1px solid var(--border); background: var(--bg-primary); color: var(--text-primary); }
    .pi-market-spinner { width: 22px; height: 22px; border: 2px solid var(--border); border-top-color: var(--accent); border-radius: 50%; animation: pi-market-spin .8s linear infinite; }
    .pi-market-pagination { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 18px; color: var(--text-muted); font-size: 11px; }
    .pi-market-pagination > div { display: flex; align-items: center; gap: 8px; }
    .pi-market-pagination button { border: 1px solid var(--border); border-radius: 7px; padding: 6px 10px; background: var(--bg-primary); color: var(--text-primary); font: inherit; cursor: pointer; }
    .pi-market-pagination button:disabled { opacity: .4; cursor: default; }
    .pi-market-manual-note { margin: 14px 24px 0; padding: 9px 11px; border-radius: 8px; background: var(--bg-secondary); color: var(--text-muted); font-size: 12px; }
    @keyframes pi-market-spin { to { transform: rotate(360deg); } }
    @media (max-width: 900px) {
      .pi-market-controls { grid-template-columns: 1fr 1fr; }
      .pi-market-search { grid-column: 1 / -1; }
      .pi-market-target { align-items: flex-start; flex-direction: column; }
    }
  `;
  document.head.append(style);
}

function mountMarketplace(panel) {
  const addButton = findAddPluginButton(panel);
  if (!addButton) return;

  if (panel !== marketplacePanel) {
    marketplacePanel = panel;
    marketplaceState.mode = "market";
    marketplaceState.notice = null;
    if (addButton.getAttribute("aria-current") !== "page") addButton.click();
  }

  const detail = panel.querySelector(".config-detail");
  const sourceInput = detail?.querySelector("#plugin-source");
  const existingRoot = detail?.querySelector(":scope > [data-pi-plugin-marketplace]");
  if (!(detail instanceof HTMLElement) || !(sourceInput instanceof HTMLInputElement)) {
    existingRoot?.remove();
    detail?.querySelectorAll(":scope > [data-pi-market-hidden]").forEach((element) =>
      element.removeAttribute("data-pi-market-hidden"),
    );
    return;
  }

  let root = existingRoot;
  if (!(root instanceof HTMLElement)) {
    root = document.createElement("section");
    root.dataset.piPluginMarketplace = "true";
    root.addEventListener("click", handleMarketplaceClick);
    root.addEventListener("input", handleMarketplaceInput);
    root.addEventListener("change", handleMarketplaceChange);
    root.addEventListener("compositionstart", handleMarketplaceCompositionStart);
    root.addEventListener("compositionend", handleMarketplaceCompositionEnd);
    detail.prepend(root);
    renderMarketplace();
    if (!marketplaceState.result && !marketplaceState.loading) void loadMarketplacePage();
  }
}

function scanForPluginMarketplace() {
  marketplaceMutationScheduled = false;
  ensureMarketplaceStyle();
  const panels = [...document.querySelectorAll(".config-panel-root.is-embedded")];
  const panel = panels.find((candidate) => findAddPluginButton(candidate));
  if (panel) mountMarketplace(panel);
  else marketplacePanel = null;
}

function installPluginMarketplace() {
  const scheduleScan = () => {
    if (marketplaceMutationScheduled) return;
    marketplaceMutationScheduled = true;
    requestAnimationFrame(scanForPluginMarketplace);
  };

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const addButton = target.closest("button.config-list-action-button");
      if (!addButton || !ADD_PLUGIN_LABELS.has(addButton.textContent?.trim())) return;
      marketplaceState.mode = "market";
      marketplaceState.notice = null;
      scheduleScan();
    },
    true,
  );

  new MutationObserver(scheduleScan).observe(document.body, {
    childList: true,
    subtree: true,
  });
  scheduleScan();
}

function installClaudeStyle() {
  if (document.querySelector("style[data-pi-claude-style]")) return;
  const style = document.createElement("style");
  style.dataset.piClaudeStyle = "true";
  style.textContent = `
    :root {
      --bg: #f8f7f3 !important;
      --bg-panel: #f1efe8 !important;
      --bg-hover: #ebe7de !important;
      --bg-selected: #e3ded3 !important;
      --border: #d9d3c7 !important;
      --text: #2c2a26 !important;
      --text-muted: #6f6a60 !important;
      --text-dim: #999186 !important;
      --accent: #c96442 !important;
      --accent-hover: #ad5033 !important;
      --user-bg: #efe9dc !important;
      --assistant-bg: #f8f7f3 !important;
      --tool-bg: #f2eee6 !important;
      --bg-subtle: rgba(72, 60, 46, 0.035) !important;
      --bg-primary: #fbfaf7 !important;
      --bg-secondary: #f1efe8 !important;
      --text-primary: #2c2a26 !important;
      --text-secondary: #6f6a60 !important;
    }

    html.dark {
      --bg: #262624 !important;
      --bg-panel: #2f2e2b !important;
      --bg-hover: #393733 !important;
      --bg-selected: #433f39 !important;
      --border: #48443e !important;
      --text: #f3eee6 !important;
      --text-muted: #b7afa4 !important;
      --text-dim: #807970 !important;
      --accent: #e18b6b !important;
      --accent-hover: #efa184 !important;
      --user-bg: #3b3731 !important;
      --assistant-bg: #262624 !important;
      --tool-bg: #302f2c !important;
      --bg-subtle: rgba(255, 247, 235, 0.035) !important;
      --bg-primary: #2b2a27 !important;
      --bg-secondary: #2f2e2b !important;
      --text-primary: #f3eee6 !important;
      --text-secondary: #b7afa4 !important;
    }

    body {
      letter-spacing: -0.005em;
      -webkit-font-smoothing: antialiased;
    }

    ::selection {
      background: color-mix(in srgb, var(--accent) 25%, transparent);
    }

    button[data-pi-desktop-version] {
      font-family: Georgia, "Times New Roman", serif !important;
      letter-spacing: -0.035em !important;
    }

    button[data-pi-desktop-version]::after {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif !important;
      letter-spacing: 0 !important;
    }

    .settings-dialog-surface,
    .config-panel-root.is-modal > .config-panel-surface {
      border-radius: 14px !important;
      box-shadow: 0 22px 70px rgba(50, 43, 34, 0.22) !important;
    }

    .settings-general-title,
    .config-panel-title,
    .pi-market-intro h2 {
      font-family: Georgia, "Times New Roman", serif !important;
      letter-spacing: -0.025em;
    }

    .settings-section-tab::after {
      height: 3px !important;
      border-radius: 3px 3px 0 0 !important;
    }

    div:has(> .chat-input-textarea) {
      background: var(--bg-panel) !important;
      border-color: var(--border) !important;
      border-radius: 18px !important;
      box-shadow: 0 2px 4px rgba(50, 43, 34, 0.04), 0 12px 32px rgba(50, 43, 34, 0.08) !important;
    }

    .chat-input-textarea::placeholder {
      color: var(--text-dim);
    }

    .config-button,
    .config-sidebar-item,
    .config-list-action-button {
      border-radius: 8px !important;
    }

    .pi-market-card {
      border-radius: 14px !important;
      box-shadow: 0 1px 2px rgba(50, 43, 34, 0.025);
    }

    * {
      scrollbar-color: color-mix(in srgb, var(--text-dim) 48%, transparent) transparent;
    }

    .pi-system-file-scope {
      display: inline-flex;
      flex: 0 0 auto;
      padding: 2px;
      border: 1px solid var(--border);
      border-radius: 7px;
      background: var(--bg-panel);
    }

    .pi-system-file-scope button {
      border: 0;
      border-radius: 5px;
      padding: 3px 8px;
      background: transparent;
      color: var(--text-dim);
      font: inherit;
      font-size: 10px;
      cursor: pointer;
    }

    .pi-system-file-scope button.active {
      background: var(--bg);
      color: var(--accent);
      box-shadow: 0 1px 3px rgba(50, 43, 34, 0.11);
    }

    .pi-system-file-browse {
      display: inline-flex;
      flex: 0 0 auto;
      align-items: center;
      margin-left: 4px;
      padding: 4px 8px;
      border: 1px solid var(--border);
      border-radius: 7px;
      background: var(--bg-panel);
      color: var(--text-muted);
      font: inherit;
      font-size: 10px;
      cursor: pointer;
    }

    .pi-system-file-browse:hover {
      border-color: color-mix(in srgb, var(--accent) 42%, var(--border));
      color: var(--accent);
    }

    [data-pi-system-file-status] {
      min-width: 0;
      overflow: hidden;
      color: var(--text-dim);
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    [data-pi-file-search-popup] {
      max-height: min(42vh, 360px) !important;
    }

    [data-pi-system-file-results] {
      max-height: calc(min(42vh, 360px) - 44px);
      overflow-y: auto;
      padding: 4px;
    }

    .pi-system-file-result {
      display: flex;
      align-items: center;
      gap: 9px;
      width: 100%;
      min-width: 0;
      padding: 7px 8px;
      border: 0;
      border-radius: 7px;
      background: transparent;
      color: var(--text);
      font: inherit;
      text-align: left;
      cursor: pointer;
    }

    .pi-system-file-result:hover,
    .pi-system-file-result.is-selected {
      background: var(--bg-selected);
    }

    .pi-system-file-result-icon {
      display: grid;
      flex: 0 0 24px;
      place-items: center;
      width: 24px;
      height: 24px;
      border-radius: 7px;
      background: color-mix(in srgb, var(--accent) 12%, transparent);
      color: var(--accent);
      font-size: 12px;
      font-weight: 700;
    }

    .pi-system-file-result-copy {
      min-width: 0;
      flex: 1;
    }

    .pi-system-file-result-name,
    .pi-system-file-result-path {
      display: block;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .pi-system-file-result-name {
      color: var(--text);
      font-family: var(--font-mono);
      font-size: 12px;
    }

    .pi-system-file-result-path {
      margin-top: 2px;
      color: var(--text-dim);
      font-size: 10px;
    }

    .pi-system-file-empty {
      display: flex;
      min-height: 112px;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 5px;
      padding: 18px;
      color: var(--text-dim);
      font-size: 11px;
      text-align: center;
    }

    .pi-system-file-empty strong {
      color: var(--text-muted);
      font-size: 12px;
    }

    [data-pi-desktop-toast] {
      position: fixed;
      right: 22px;
      bottom: 22px;
      z-index: 4000;
      max-width: min(440px, calc(100vw - 44px));
      padding: 11px 14px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: color-mix(in srgb, var(--bg-panel) 94%, transparent);
      box-shadow: 0 12px 38px rgba(50, 43, 34, 0.18);
      color: var(--text);
      font-size: 12px;
      line-height: 1.5;
      white-space: pre-wrap;
      backdrop-filter: blur(16px);
    }
  `;
  document.head.append(style);
}

function getChatTextarea() {
  return document.querySelector("textarea.chat-input-textarea");
}

function getCurrentMention(textarea) {
  const cursor = textarea.selectionStart ?? textarea.value.length;
  const valueBeforeCursor = textarea.value.slice(0, cursor);
  const quoted = /(?:^|\s)@"([^"\n]*)$/.exec(valueBeforeCursor);
  if (quoted) {
    return {
      start: valueBeforeCursor.length - (quoted[1].length + 2),
      query: quoted[1],
      quoted: true,
      cursor,
    };
  }
  const plain = /(?:^|\s)@([^\s"]*)$/.exec(valueBeforeCursor);
  if (!plain) return null;
  return {
    start: valueBeforeCursor.length - (plain[1].length + 1),
    query: plain[1],
    quoted: false,
    cursor,
  };
}

function findMentionPopup(textarea) {
  const container = textarea.parentElement?.parentElement;
  if (!container) return null;
  return [...container.children].find((child) => {
    if (!(child instanceof HTMLElement) || child === textarea.parentElement) return false;
    const heading = child.firstElementChild?.textContent?.trim() || "";
    return /^(文件|檔案|Files?)\s*[·•]/i.test(heading);
  }) ?? null;
}

function updateSystemFileResults(systemResults, renderKey, markup) {
  if (systemResults.dataset.piRenderKey === renderKey) return;
  systemResults.dataset.piRenderKey = renderKey;
  systemResults.innerHTML = markup;
}

function renderSystemFileSearch(popup) {
  const originalHeaderLabel = popup.querySelector("[data-pi-project-file-status]");
  const systemHeaderLabel = popup.querySelector("[data-pi-system-file-status]");
  const originalResults = popup.querySelector("[data-pi-project-file-results]");
  const systemResults = popup.querySelector("[data-pi-system-file-results]");
  if (!(systemResults instanceof HTMLElement)) return;

  const isSystem = systemFileSearchState.scope === "system";
  originalHeaderLabel?.toggleAttribute("hidden", isSystem);
  systemHeaderLabel?.toggleAttribute("hidden", !isSystem);
  originalResults?.toggleAttribute("hidden", isSystem);
  systemResults.toggleAttribute("hidden", !isSystem);

  popup.querySelectorAll("[data-pi-file-scope]").forEach((button) => {
    button.classList.toggle(
      "active",
      button.getAttribute("data-pi-file-scope") === systemFileSearchState.scope,
    );
  });
  popup.querySelector("[data-pi-browse-system-files]")?.toggleAttribute("hidden", !isSystem);

  if (!isSystem) return;
  if (systemHeaderLabel) {
    const status = systemFileSearchState.loading
      ? "系统文件 · 搜索中…"
      : `系统文件 · ${systemFileSearchState.results.length} 个匹配项`;
    if (systemHeaderLabel.textContent !== status) systemHeaderLabel.textContent = status;
  }

  if (systemFileSearchState.query.trim().length < 2) {
    updateSystemFileResults(systemResults, "prompt", `
      <div class="pi-system-file-empty">
        <strong>浏览或搜索整个 Mac</strong>
        <span>输入至少 2 个字符模糊搜索，或点击上方“浏览…”按目录选择。</span>
      </div>`);
    return;
  }

  if (systemFileSearchState.loading) {
    updateSystemFileResults(systemResults, `loading:${systemFileSearchState.query}`, `
      <div class="pi-system-file-empty">
        <span class="pi-market-spinner" aria-hidden="true"></span>
        <strong>正在搜索系统文件…</strong>
      </div>`);
    return;
  }

  if (systemFileSearchState.error) {
    updateSystemFileResults(systemResults, `error:${systemFileSearchState.query}:${systemFileSearchState.error}`, `
      <div class="pi-system-file-empty">
        <strong>系统搜索失败</strong>
        <span>${escapeHtml(systemFileSearchState.error)}</span>
      </div>`);
    return;
  }

  if (systemFileSearchState.results.length === 0) {
    updateSystemFileResults(systemResults, `empty:${systemFileSearchState.query}`, `
      <div class="pi-system-file-empty">
        <strong>没有找到匹配文件</strong>
        <span>可以换个关键词，或点击上方“浏览…”直接按目录选择。</span>
      </div>`);
    return;
  }

  const resultsMarkup = systemFileSearchState.results
    .map(
      (result, index) => `
        <button type="button" class="pi-system-file-result ${index === systemFileSearchState.selectedIndex ? "is-selected" : ""}" data-pi-system-file-path="${escapeHtml(result.path)}" data-pi-system-file-index="${index}">
          <span class="pi-system-file-result-icon" aria-hidden="true">@</span>
          <span class="pi-system-file-result-copy">
            <span class="pi-system-file-result-name">${escapeHtml(result.name)}</span>
            <span class="pi-system-file-result-path">${escapeHtml(result.directory)}</span>
          </span>
        </button>`,
    )
    .join("");
  const resultsKey = JSON.stringify({
    query: systemFileSearchState.query,
    selectedIndex: systemFileSearchState.selectedIndex,
    paths: systemFileSearchState.results.map((result) => result.path),
  });
  updateSystemFileResults(systemResults, resultsKey, resultsMarkup);
}

function mountSystemFileSearch(textarea) {
  const popup = findMentionPopup(textarea);
  if (!popup) return;
  popup.dataset.piFileSearchPopup = "true";
  const mention = getCurrentMention(textarea);
  if (!mention) return;

  const header = popup.firstElementChild;
  const originalResults = popup.children[1];
  if (!(header instanceof HTMLElement) || !(originalResults instanceof HTMLElement)) return;

  let originalHeaderLabel = header.querySelector("[data-pi-project-file-status]");
  if (!originalHeaderLabel) {
    originalHeaderLabel = header.firstElementChild;
    if (originalHeaderLabel instanceof HTMLElement) {
      originalHeaderLabel.dataset.piProjectFileStatus = "true";
    }
  }

  if (!originalResults.hasAttribute("data-pi-project-file-results")) {
    originalResults.dataset.piProjectFileResults = "true";
  }

  let systemHeaderLabel = header.querySelector("[data-pi-system-file-status]");
  if (!systemHeaderLabel) {
    systemHeaderLabel = document.createElement("span");
    systemHeaderLabel.dataset.piSystemFileStatus = "true";
    header.insertBefore(systemHeaderLabel, header.lastElementChild);
  }

  if (!header.querySelector(".pi-system-file-scope")) {
    const scope = document.createElement("span");
    scope.className = "pi-system-file-scope";
    scope.innerHTML = `
      <button type="button" data-pi-file-scope="project">当前项目</button>
      <button type="button" data-pi-file-scope="system">系统全局</button>`;
    header.insertBefore(scope, header.lastElementChild);
  }

  if (!header.querySelector("[data-pi-browse-system-files]")) {
    const browseButton = document.createElement("button");
    browseButton.type = "button";
    browseButton.className = "pi-system-file-browse";
    browseButton.dataset.piBrowseSystemFiles = "true";
    browseButton.title = "打开 Finder，按目录浏览并选择一个或多个文件";
    browseButton.textContent = "浏览…";
    header.insertBefore(browseButton, header.lastElementChild);
  }

  let systemResults = popup.querySelector("[data-pi-system-file-results]");
  if (!systemResults) {
    systemResults = document.createElement("div");
    systemResults.dataset.piSystemFileResults = "true";
    popup.append(systemResults);
  }

  if (systemFileSearchState.scope === "system" && mention.query !== systemFileSearchState.query) {
    systemFileSearchState.query = mention.query;
    systemFileSearchState.selectedIndex = 0;
    scheduleSystemFileSearch(popup);
  }
  renderSystemFileSearch(popup);
}

function scheduleSystemFileSearch(popup) {
  clearTimeout(systemFileSearchState.timer);
  const query = systemFileSearchState.query.trim();
  if (query.length < 2) {
    systemFileSearchState.loading = false;
    systemFileSearchState.error = null;
    systemFileSearchState.results = [];
    renderSystemFileSearch(popup);
    return;
  }

  systemFileSearchState.loading = true;
  systemFileSearchState.error = null;
  renderSystemFileSearch(popup);
  systemFileSearchState.timer = setTimeout(async () => {
    const requestId = ++systemFileSearchState.requestId;
    try {
      const data = await ipcRenderer.invoke("pi-desktop:search-system-files", { query });
      if (requestId !== systemFileSearchState.requestId) return;
      systemFileSearchState.results = Array.isArray(data?.matches) ? data.matches : [];
      systemFileSearchState.selectedIndex = 0;
    } catch (error) {
      if (requestId !== systemFileSearchState.requestId) return;
      systemFileSearchState.results = [];
      systemFileSearchState.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (requestId === systemFileSearchState.requestId) {
        systemFileSearchState.loading = false;
        const currentTextarea = getChatTextarea();
        const currentPopup = currentTextarea ? findMentionPopup(currentTextarea) : null;
        if (currentPopup) renderSystemFileSearch(currentPopup);
      }
    }
  }, 220);
}

function getSystemMentionForInsertion(textarea) {
  const currentMention = getCurrentMention(textarea);
  if (currentMention) return currentMention;

  const query = systemFileSearchState.query;
  const quotedToken = `@"${query}`;
  const quotedStart = textarea.value.lastIndexOf(quotedToken);
  if (quotedStart >= 0) {
    return {
      start: quotedStart,
      query,
      quoted: true,
      cursor: quotedStart + quotedToken.length,
    };
  }

  const plainToken = `@${query}`;
  const plainStart = textarea.value.lastIndexOf(plainToken);
  if (plainStart < 0) return null;
  return {
    start: plainStart,
    query,
    quoted: false,
    cursor: plainStart + plainToken.length,
  };
}

function formatSystemFileReference(filePath) {
  const escapedPath = filePath.replaceAll('"', '\\"');
  return /\s/.test(filePath) ? `@"${escapedPath}"` : `@${filePath}`;
}

function insertSystemFileMentions(filePaths, mentionOverride = null) {
  const textarea = getChatTextarea();
  if (!(textarea instanceof HTMLTextAreaElement) || filePaths.length === 0) return false;

  const references = filePaths.map(formatSystemFileReference).join(" ");
  const mention = mentionOverride ?? getSystemMentionForInsertion(textarea);
  let nextValue;
  let nextCursor;
  if (mention) {
    let suffix = textarea.value.slice(mention.cursor);
    if (mention.quoted && suffix.startsWith('"')) suffix = suffix.slice(1);
    const replacement = `${references} `;
    nextValue = textarea.value.slice(0, mention.start) + replacement + suffix;
    nextCursor = mention.start + replacement.length;
  } else {
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? start;
    const before = textarea.value.slice(0, start);
    const after = textarea.value.slice(end);
    const leadingSpace = before && !/\s$/.test(before) ? " " : "";
    const trailingSpace = after && !/^\s/.test(after) ? " " : "";
    const replacement = `${leadingSpace}${references}${trailingSpace}`;
    nextValue = before + replacement + after;
    nextCursor = before.length + replacement.length;
  }

  updateReactInput(textarea, nextValue);
  systemFileSearchState.query = "";
  systemFileSearchState.results = [];
  systemFileSearchState.selectedIndex = 0;
  requestAnimationFrame(() => {
    textarea.focus();
    textarea.setSelectionRange(nextCursor, nextCursor);
  });
  return true;
}

function insertSystemFileMention(filePath, mentionOverride = null) {
  return insertSystemFileMentions([filePath], mentionOverride);
}

function enhancePdfAttachmentInput() {
  const textarea = getChatTextarea();
  if (!(textarea instanceof HTMLTextAreaElement)) return;
  const composer = textarea.closest("fieldset");
  const input =
    composer?.querySelector('input[type="file"]') ??
    document.querySelector('input[type="file"][accept^="image/"]');
  if (input instanceof HTMLInputElement) {
    const acceptedTypes = input.accept
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    if (acceptedTypes.length > 0 && !acceptedTypes.some((value) => /application\/pdf|\.pdf/i.test(value))) {
      input.accept = [...acceptedTypes, "application/pdf", ".pdf"].join(",");
    }
    input.dataset.piPdfAttachments = "true";
  }
  const attachmentTitles = new Set([
    "Attach image",
    "附加图片",
    "附加圖片",
    "Attach image or PDF",
    "附加图片或 PDF",
    "附加圖片或 PDF",
    "Attach files",
    "附加文件",
    "附加檔案",
  ]);
  for (const button of composer?.querySelectorAll("button") ?? []) {
    const label = button.getAttribute("aria-label") || button.title;
    if (!attachmentTitles.has(label)) continue;
    button.title = "附加文件（PDF 随会话保存并自动清理）";
    button.setAttribute("aria-label", "附加文件（支持 PDF）");
  }
  if (textarea && textarea.placeholder.includes("@")) {
    textarea.placeholder = "消息…输入 / 使用命令，输入 @ 查找项目或系统文件";
  }
}

function scanDesktopEnhancements() {
  desktopEnhancementScheduled = false;
  enhancePdfAttachmentInput();
  const textarea = getChatTextarea();
  if (textarea) mountSystemFileSearch(textarea);
}

function scheduleDesktopEnhancementScan() {
  if (desktopEnhancementScheduled) return;
  desktopEnhancementScheduled = true;
  requestAnimationFrame(scanDesktopEnhancements);
}

function installGlobalFileSearch() {
  try {
    if (localStorage.getItem("pi-desktop-file-search-scope") === "system") {
      systemFileSearchState.scope = "system";
    }
  } catch {
    // Local storage may be unavailable in hardened contexts.
  }

  document.addEventListener(
    "pointerdown",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (!target.closest("[data-pi-system-file-path], [data-pi-browse-system-files]")) return;
      const textarea = getChatTextarea();
      systemFileSearchState.pendingMention = textarea
        ? getSystemMentionForInsertion(textarea)
        : null;
    },
    true,
  );

  document.addEventListener(
    "click",
    async (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const scopeButton = target.closest("[data-pi-file-scope]");
      if (scopeButton) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const scope = scopeButton.getAttribute("data-pi-file-scope") === "system"
          ? "system"
          : "project";
        systemFileSearchState.scope = scope;
        systemFileSearchState.selectedIndex = 0;
        try {
          localStorage.setItem("pi-desktop-file-search-scope", scope);
        } catch {
          // Ignore local storage errors.
        }
        const textarea = getChatTextarea();
        const popup = textarea ? findMentionPopup(textarea) : null;
        const mention = textarea ? getCurrentMention(textarea) : null;
        if (popup && mention) {
          systemFileSearchState.query = mention.query;
          if (scope === "system") scheduleSystemFileSearch(popup);
          else renderSystemFileSearch(popup);
        }
        return;
      }

      const browseButton = target.closest("[data-pi-browse-system-files]");
      if (browseButton) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (systemFileSearchState.browsing) return;

        const textarea = getChatTextarea();
        const mention = systemFileSearchState.pendingMention
          ?? (textarea ? getSystemMentionForInsertion(textarea) : null);
        systemFileSearchState.pendingMention = null;
        systemFileSearchState.browsing = true;
        try {
          const paths = await ipcRenderer.invoke("pi-desktop:choose-system-files");
          if (Array.isArray(paths) && paths.length > 0) {
            insertSystemFileMentions(paths, mention);
          }
        } finally {
          systemFileSearchState.browsing = false;
        }
        return;
      }

      const resultButton = target.closest("[data-pi-system-file-path]");
      if (resultButton) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const filePath = resultButton.getAttribute("data-pi-system-file-path");
        const mention = systemFileSearchState.pendingMention;
        systemFileSearchState.pendingMention = null;
        if (filePath) insertSystemFileMention(filePath, mention);
      }
    },
    true,
  );

  document.addEventListener(
    "keydown",
    (event) => {
      if (
        systemFileSearchState.scope !== "system" ||
        event.target !== getChatTextarea() ||
        systemFileSearchState.results.length === 0
      ) {
        return;
      }

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const direction = event.key === "ArrowDown" ? 1 : -1;
        systemFileSearchState.selectedIndex = Math.max(
          0,
          Math.min(
            systemFileSearchState.results.length - 1,
            systemFileSearchState.selectedIndex + direction,
          ),
        );
        const textarea = getChatTextarea();
        const popup = textarea ? findMentionPopup(textarea) : null;
        if (popup) {
          renderSystemFileSearch(popup);
          popup.querySelector(".pi-system-file-result.is-selected")?.scrollIntoView({ block: "nearest" });
        }
        return;
      }

      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const selected = systemFileSearchState.results[systemFileSearchState.selectedIndex];
        const textarea = getChatTextarea();
        const mention = textarea ? getSystemMentionForInsertion(textarea) : null;
        if (selected) insertSystemFileMention(selected.path, mention);
      }
    },
    true,
  );

  document.addEventListener("input", scheduleDesktopEnhancementScan, true);
  new MutationObserver(scheduleDesktopEnhancementScan).observe(document.body, {
    childList: true,
    subtree: true,
  });
  scheduleDesktopEnhancementScan();
}

function insertUploadedPdfMentions(paths) {
  const textarea = getChatTextarea();
  if (!(textarea instanceof HTMLTextAreaElement) || paths.length === 0) return;
  const references = paths
    .map((filePath) => (/\s/.test(filePath) ? `@"${filePath.replaceAll('"', '\\"')}"` : `@${filePath}`))
    .join(" ");
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? start;
  const before = textarea.value.slice(0, start);
  const after = textarea.value.slice(end);
  const leadingSpace = before && !/\s$/.test(before) ? " " : "";
  const trailingSpace = after && !/^\s/.test(after) ? " " : "";
  const insertion = `${leadingSpace}${references}${trailingSpace}`;
  updateReactInput(textarea, before + insertion + after);
  const cursor = before.length + insertion.length;
  requestAnimationFrame(() => {
    textarea.focus();
    textarea.setSelectionRange(cursor, cursor);
  });
}

function latestLoadedSessionId() {
  const entries = performance.getEntriesByType("resource");
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    try {
      const pathname = new URL(entries[index].name).pathname;
      const match = pathname.match(/^\/api\/sessions\/([^/]+)\/?$/);
      if (match) return decodeURIComponent(match[1]);
    } catch {
      // Ignore malformed resource URLs.
    }
  }
  return null;
}

function isUnsavedSession() {
  const historyButton = [...document.querySelectorAll("button")].find(
    (button) => button.getAttribute("aria-label") === "完整历史" || button.getAttribute("aria-label") === "Full history",
  );
  return Boolean(
    historyButton?.disabled ||
    /会话保存后|once the session is saved/i.test(historyButton?.title ?? ""),
  );
}

function attachmentOwner() {
  if (!isUnsavedSession()) {
    const sessionId = latestLoadedSessionId() || currentSessionId;
    if (!sessionId) throw new Error("无法确定当前会话，请重新打开该会话后再添加 PDF。");
    currentSessionId = sessionId;
    return { ownerType: "session", ownerId: sessionId };
  }

  currentSessionId = null;
  if (!attachmentDraftId) attachmentDraftId = crypto.randomUUID();
  return { ownerType: "draft", ownerId: attachmentDraftId };
}

function showDesktopToast(message) {
  let toast = document.querySelector("[data-pi-desktop-toast]");
  if (!(toast instanceof HTMLElement)) {
    toast = document.createElement("div");
    toast.dataset.piDesktopToast = "true";
    document.body.append(toast);
  }
  toast.textContent = message;
  clearTimeout(desktopToastTimer);
  desktopToastTimer = setTimeout(() => toast?.remove(), 5200);
}

async function uploadPdfAttachments(pdfFiles) {
  if (pdfUploadInProgress || pdfFiles.length === 0) return;
  const oversized = pdfFiles.filter((file) => file.size > 25 * 1024 * 1024);
  if (oversized.length) {
    showDesktopToast(`以下 PDF 超过 25MB，未上传：\n${oversized.map((file) => file.name).join("\n")}`);
    pdfFiles = pdfFiles.filter((file) => file.size <= 25 * 1024 * 1024);
  }
  const totalSize = pdfFiles.reduce((total, file) => total + file.size, 0);
  if (totalSize > 100 * 1024 * 1024 || pdfFiles.length === 0) {
    if (totalSize > 100 * 1024 * 1024) showDesktopToast("一次上传的附件总大小不能超过 100MB。");
    return;
  }

  pdfUploadInProgress = true;
  showDesktopToast("正在保存 PDF 到会话附件区…");
  try {
    const owner = attachmentOwner();
    const files = await Promise.all(
      pdfFiles.map(async (file) => ({
        name: file.name,
        data: new Uint8Array(await file.arrayBuffer()),
      })),
    );
    const result = await ipcRenderer.invoke("pi-desktop:save-pdf-attachments", {
      ...owner,
      files,
    });
    const saved = Array.isArray(result?.files) ? result.files : [];
    if (!saved.length) throw new Error("PDF 未能写入会话附件区。");
    insertUploadedPdfMentions(saved.map((file) => file.path));
    const renamed = saved
      .filter((file) => file.renamed)
      .map((file) => `${file.originalName ?? "PDF"} → ${file.name}`);
    showDesktopToast(
      `PDF 已保存到会话附件区并加入对话：\n${saved.map((file) => file.name).join("\n")}` +
      `${renamed.length ? `\n\n同名文件已自动改名：\n${renamed.join("\n")}` : ""}` +
      "\n\n删除会话时会同步删除这些附件。",
    );
  } catch (error) {
    showDesktopToast(`PDF 上传失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    pdfUploadInProgress = false;
  }
}

function installPdfAttachments() {
  document.addEventListener(
    "click",
    (event) => {
      const button = event.target instanceof Element ? event.target.closest("button") : null;
      if (!(button instanceof HTMLButtonElement)) return;
      if (/中?新建会话|new session in/i.test(button.title)) {
        discardCurrentAttachmentDraft();
        currentSessionId = null;
      }
    },
    true,
  );

  document.addEventListener(
    "change",
    (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || !input.matches("[data-pi-pdf-attachments]")) {
        return;
      }
      const pdfFiles = [...(input.files ?? [])].filter(
        (file) => file.type === "application/pdf" || file.name.toLocaleLowerCase().endsWith(".pdf"),
      );
      if (pdfFiles.length) {
        const remainingFiles = [...(input.files ?? [])].filter((file) => !pdfFiles.includes(file));
        const transfer = new DataTransfer();
        for (const file of remainingFiles) transfer.items.add(file);
        input.files = transfer.files;
        void uploadPdfAttachments(pdfFiles);
      }
    },
    true,
  );
  scheduleDesktopEnhancementScan();
}

function waitForPathInput(timeoutMs = 2000) {
  const findInput = () => document.querySelector("input.directory-picker-path");
  const existingInput = findInput();
  if (existingInput) return Promise.resolve(existingInput);

  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      const input = findInput();
      if (input) {
        observer.disconnect();
        resolve(input);
      }
    });

    observer.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => {
      observer.disconnect();
      resolve(null);
    }, timeoutMs);
  });
}

function updateReactInput(input, value) {
  const prototype = input instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype;
  const valueSetter = Object.getOwnPropertyDescriptor(
    prototype,
    "value",
  )?.set;

  valueSetter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function normalizePath(value) {
  return value === "/" ? value : value.replace(/[\\/]+$/, "");
}

function waitForSelectedFolder(input, selectedPath, timeoutMs = 5000) {
  const expectedPath = normalizePath(selectedPath);
  const startedAt = Date.now();

  return new Promise((resolve) => {
    const check = () => {
      const selectButton = document.querySelector(
        ".directory-picker-footer button:last-child",
      );
      const pathMatches = normalizePath(input.value) === expectedPath;

      if (selectButton instanceof HTMLButtonElement && pathMatches && !selectButton.disabled) {
        resolve(selectButton);
        return;
      }

      if (Date.now() - startedAt >= timeoutMs) {
        resolve(null);
        return;
      }

      requestAnimationFrame(check);
    };

    check();
  });
}

document.addEventListener(
  "click",
  async (event) => {
    if (bypassNextClick || directoryDialogOpen) return;

    const target = event.target;
    if (!(target instanceof Element)) return;

    const button = target.closest("button");
    if (!button || !CUSTOM_PATH_LABELS.has(button.textContent?.trim())) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    directoryDialogOpen = true;
    try {
      const selectedPath = await ipcRenderer.invoke("pi-desktop:choose-directory");
      if (!selectedPath) return;

      bypassNextClick = true;
      button.click();
      bypassNextClick = false;

      const input = await waitForPathInput();
      if (!input) return;

      updateReactInput(input, selectedPath);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      input.closest("form")?.requestSubmit();

      const selectButton = await waitForSelectedFolder(input, selectedPath);
      selectButton?.click();
    } finally {
      bypassNextClick = false;
      directoryDialogOpen = false;
    }
  },
  true,
);
