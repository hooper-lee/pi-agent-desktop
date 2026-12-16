"use strict";

const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require("electron");
const { execFile } = require("node:child_process");
const { readFileSync, realpathSync, statSync } = require("node:fs");
const { writeFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const path = require("node:path");
const { promisify } = require("node:util");
const { createSessionAttachmentStore } = require("./session-attachments.cjs");

const HOST = "127.0.0.1";
const MARKETPLACE_URL = "https://pi.dev/packages";
const MARKETPLACE_CACHE_TTL_MS = 2 * 60 * 1000;
const MARKETPLACE_TYPES = new Set(["", "extension", "skill", "theme", "prompt"]);
const MARKETPLACE_SORTS = new Set(["downloads", "recent", "name"]);
const execFileAsync = promisify(execFile);
const BRAND_ICON_DATA_URL = `data:image/png;base64,${readFileSync(
  path.join(__dirname, "assets/brand-icon.png"),
).toString("base64")}`;

let mainWindow = null;
let nextApp = null;
let webServer = null;
let localOrigin = null;
let exportInProgress = false;
let attachmentStore = null;
let pendingAttachmentDraftId = null;
const marketplaceCache = new Map();

function getAttachmentStore() {
  if (!attachmentStore) {
    attachmentStore = createSessionAttachmentStore(
      path.join(app.getPath("userData"), "session-attachments"),
    );
  }
  return attachmentStore;
}

function notifyRenderer(channel, value) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, value);
  }
}

function captureResponseBody(response, onComplete) {
  const chunks = [];
  let capturedBytes = 0;
  const capture = (chunk, encoding) => {
    if (chunk == null || capturedBytes >= 1024 * 1024) return;
    if (
      typeof chunk !== "string" &&
      !Buffer.isBuffer(chunk) &&
      !ArrayBuffer.isView(chunk) &&
      !(chunk instanceof ArrayBuffer)
    ) {
      return;
    }
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
    const remaining = 1024 * 1024 - capturedBytes;
    chunks.push(buffer.subarray(0, remaining));
    capturedBytes += Math.min(buffer.length, remaining);
  };
  const originalWrite = response.write;
  const originalEnd = response.end;
  response.write = function patchedWrite(chunk, encoding, callback) {
    capture(chunk, typeof encoding === "string" ? encoding : undefined);
    return originalWrite.call(this, chunk, encoding, callback);
  };
  response.end = function patchedEnd(chunk, encoding, callback) {
    capture(chunk, typeof encoding === "string" ? encoding : undefined);
    return originalEnd.call(this, chunk, encoding, callback);
  };
  response.once("finish", () => {
    onComplete(Buffer.concat(chunks).toString("utf8"));
  });
}

function observeSessionLifecycle(request, response) {
  let pathname;
  try {
    pathname = new URL(request.url ?? "/", `http://${HOST}`).pathname;
  } catch {
    return;
  }

  const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/?$/);
  if (request.method === "GET" && sessionMatch) {
    const sessionId = decodeURIComponent(sessionMatch[1]);
    response.once("finish", () => {
      if (response.statusCode >= 200 && response.statusCode < 300) {
        notifyRenderer("pi-desktop:session-active", { sessionId });
      }
    });
  }

  if (request.method === "DELETE" && sessionMatch) {
    const sessionId = decodeURIComponent(sessionMatch[1]);
    response.once("finish", () => {
      if (response.statusCode < 200 || response.statusCode >= 300) return;
      void getAttachmentStore()
        .deleteSession(sessionId)
        .then(() => notifyRenderer("pi-desktop:session-deleted", { sessionId }))
        .catch((error) => console.error("Session attachment cleanup failed:", error));
    });
  }

  if (request.method === "POST" && pathname === "/api/agent/new") {
    captureResponseBody(response, (body) => {
      if (response.statusCode < 200 || response.statusCode >= 300) return;
      try {
        const sessionId = JSON.parse(body)?.sessionId;
        if (typeof sessionId !== "string" || !sessionId) return;
        const draftId = pendingAttachmentDraftId;
        pendingAttachmentDraftId = null;
        const bind = draftId
          ? getAttachmentStore().bindDraft(draftId, sessionId)
          : Promise.resolve(false);
        void bind
          .then(() => notifyRenderer("pi-desktop:session-created", { sessionId, draftId }))
          .catch((error) => console.error("Draft attachment binding failed:", error));
      } catch (error) {
        console.error("Could not read the new session response:", error);
      }
    });
  }
}

function isLocalUrl(url) {
  return localOrigin && (url === localOrigin || url.startsWith(`${localOrigin}/`));
}

function isSessionExportUrl(url) {
  if (!localOrigin) return false;

  try {
    const parsedUrl = new URL(url);
    return (
      parsedUrl.origin === localOrigin &&
      /^\/api\/sessions\/[^/]+\/export\/?$/.test(parsedUrl.pathname)
    );
  } catch {
    return false;
  }
}

function getDownloadFilename(contentDisposition) {
  if (!contentDisposition) return "pi-session.html";

  const encodedName = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encodedName) {
    try {
      return path.basename(decodeURIComponent(encodedName));
    } catch {
      // Fall through to the ASCII filename.
    }
  }

  const plainName = contentDisposition.match(/filename="([^"]+)"/i)?.[1];
  return path.basename(plainName || "pi-session.html");
}

function getResponseError(responseText) {
  try {
    const parsed = JSON.parse(responseText);
    if (typeof parsed?.error === "string") return parsed.error;
  } catch {
    // The response was plain text.
  }
  return responseText || "导出请求失败。";
}

function normalizeMarketplaceOptions(options) {
  const input = options && typeof options === "object" ? options : {};
  const query = typeof input.query === "string" ? input.query.trim().slice(0, 120) : "";
  const type = MARKETPLACE_TYPES.has(input.type) ? input.type : "";
  const sort = MARKETPLACE_SORTS.has(input.sort) ? input.sort : "downloads";
  const requestedPage = Number.parseInt(input.page, 10);
  const page = Number.isFinite(requestedPage)
    ? Math.min(200, Math.max(1, requestedPage))
    : 1;

  return { query, type, sort, page };
}

async function getMarketplacePage(options) {
  const normalized = normalizeMarketplaceOptions(options);
  const cacheKey = JSON.stringify(normalized);
  const cached = marketplaceCache.get(cacheKey);
  if (cached && Date.now() - cached.createdAt < MARKETPLACE_CACHE_TTL_MS) {
    return cached.value;
  }

  const url = new URL(MARKETPLACE_URL);
  if (normalized.query) url.searchParams.set("name", normalized.query);
  if (normalized.type) url.searchParams.set("type", normalized.type);
  if (normalized.sort !== "downloads") url.searchParams.set("sort", normalized.sort);
  if (normalized.page > 1) url.searchParams.set("page", String(normalized.page));

  const response = await fetch(url, {
    headers: {
      Accept: "text/html,application/xhtml+xml",
      "User-Agent": `Pi-Agent-Desktop/${app.getVersion()}`,
    },
    redirect: "follow",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`插件市场请求失败（HTTP ${response.status}）`);
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/html")) {
    throw new Error("插件市场返回了无法识别的内容。");
  }

  const html = await response.text();
  if (html.length > 2_000_000) {
    throw new Error("插件市场返回内容过大。");
  }

  const value = { html, url: response.url || url.toString(), options: normalized };
  marketplaceCache.set(cacheKey, { createdAt: Date.now(), value });
  while (marketplaceCache.size > 20) {
    marketplaceCache.delete(marketplaceCache.keys().next().value);
  }
  return value;
}

function escapeMetadataQuery(value) {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("*", "\\*")
    .replaceAll("?", "\\?");
}

function fileSearchScore(filePath, query) {
  const normalizedQuery = query.toLocaleLowerCase();
  const filename = path.basename(filePath).toLocaleLowerCase();
  if (filename === normalizedQuery) return 0;
  if (filename.startsWith(normalizedQuery)) return 1;
  if (filename.includes(normalizedQuery)) return 2;
  return 3;
}

async function searchSystemFiles(options) {
  if (process.platform !== "darwin") {
    throw new Error("系统全局搜索目前仅支持 macOS。");
  }

  const query = typeof options?.query === "string" ? options.query.trim().slice(0, 160) : "";
  if (query.length < 2) return { matches: [], query, needsMoreInput: true };

  const filenameQuery = path.basename(query);
  const spotlightQuery = `(kMDItemFSName == "*${escapeMetadataQuery(filenameQuery)}*"cd) && (kMDItemContentTypeTree == "public.data")`;
  const { stdout } = await execFileAsync("/usr/bin/mdfind", ["-0", spotlightQuery], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: 8_000,
  });

  const blockedSegments = [
    "/.git/",
    "/node_modules/",
    "/Library/Caches/",
    "/System/Library/",
    "/private/var/folders/",
  ];
  const homeDirectory = app.getPath("home");
  const matches = [];
  for (const filePath of stdout.split("\0")) {
    if (!path.isAbsolute(filePath) || blockedSegments.some((segment) => filePath.includes(segment))) {
      continue;
    }
    try {
      if (!statSync(filePath).isFile()) continue;
    } catch {
      continue;
    }
    matches.push({
      path: filePath,
      name: path.basename(filePath),
      directory: path.dirname(filePath),
      score: fileSearchScore(filePath, filenameQuery),
      locationScore: filePath.startsWith(`${homeDirectory}/`)
        ? filePath.startsWith(`${homeDirectory}/Library/`) ? 2 : 0
        : filePath.startsWith("/Applications/") ? 1 : 3,
    });
    if (matches.length >= 2_500) break;
  }

  matches.sort(
    (left, right) =>
      left.score - right.score ||
      left.locationScore - right.locationScore ||
      left.name.localeCompare(right.name, undefined, { numeric: true }) ||
      left.path.length - right.path.length,
  );
  return {
    matches: matches
      .slice(0, 60)
      .map(({ score: _score, locationScore: _locationScore, ...match }) => match),
    query,
    needsMoreInput: false,
  };
}

async function downloadSessionExport(targetUrl) {
  if (!mainWindow || exportInProgress || !isSessionExportUrl(targetUrl)) return;

  exportInProgress = true;
  const ownerWindow = mainWindow;
  const previousRunAsNode = process.env.ELECTRON_RUN_AS_NODE;

  try {
    // pi-web invokes its CLI through process.execPath while generating HTML.
    // In Electron that executable is the app binary, so its child must run in
    // Node mode. Keep this scoped to the export request.
    let response;
    try {
      process.env.ELECTRON_RUN_AS_NODE = "1";
      response = await fetch(targetUrl, {
        headers: { Accept: "text/html" },
      });
    } finally {
      if (previousRunAsNode === undefined) {
        delete process.env.ELECTRON_RUN_AS_NODE;
      } else {
        process.env.ELECTRON_RUN_AS_NODE = previousRunAsNode;
      }
    }

    if (!response.ok) {
      throw new Error(getResponseError(await response.text()));
    }

    const fileContents = Buffer.from(await response.arrayBuffer());
    const filename = getDownloadFilename(response.headers.get("content-disposition"));
    const saveResult = await dialog.showSaveDialog(ownerWindow, {
      title: "导出会话",
      buttonLabel: "保存",
      defaultPath: path.join(app.getPath("downloads"), filename),
      filters: [{ name: "HTML 文档", extensions: ["html"] }],
    });

    if (saveResult.canceled || !saveResult.filePath) return;

    await writeFile(saveResult.filePath, fileContents);
    const result = await dialog.showMessageBox(ownerWindow, {
      type: "info",
      title: "Pi Agent",
      message: "会话导出完成",
      detail: saveResult.filePath,
      buttons: ["完成", "在访达中显示"],
      defaultId: 0,
      cancelId: 0,
    });

    if (result.response === 1) shell.showItemInFolder(saveResult.filePath);
  } catch (error) {
    console.error("Session export failed:", error);
    await dialog.showMessageBox(ownerWindow, {
      type: "error",
      title: "Pi Agent",
      message: "会话导出失败",
      detail: error instanceof Error ? error.message : String(error),
      buttons: ["好的"],
    });
  } finally {
    exportInProgress = false;
  }
}

function goBack() {
  const history = mainWindow?.webContents.navigationHistory;
  if (history?.canGoBack()) history.goBack();
}

function goForward() {
  const history = mainWindow?.webContents.navigationHistory;
  if (history?.canGoForward()) history.goForward();
}

function installApplicationMenu() {
  const template = [
    { role: "appMenu" },
    { role: "editMenu" },
    {
      label: "导航",
      submenu: [
        { label: "返回", accelerator: "CommandOrControl+[", click: goBack },
        { label: "前进", accelerator: "CommandOrControl+]", click: goForward },
        { type: "separator" },
        {
          label: "重新加载",
          accelerator: "CommandOrControl+R",
          click: () => mainWindow?.webContents.reload(),
        },
      ],
    },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function startWebServer() {
  const webPackage = require.resolve("@agegr/pi-web/package.json");
  const packagedRoot = realpathSync(app.getAppPath());
  // Pi Web resolves its built-in providers from the server's working directory.
  // Use the real dependency tree: the OS cannot chdir into the app.asar archive.
  const webDirectory = app.isPackaged
    ? path.join(`${packagedRoot}.unpacked`, path.dirname(path.relative(packagedRoot, webPackage)))
    : path.dirname(webPackage);
  process.chdir(webDirectory);
  const nextModule = require.resolve("next", { paths: [webDirectory] });
  const createNextApp = require(nextModule);

  nextApp = createNextApp({
    dev: false,
    dir: webDirectory,
    hostname: HOST,
  });

  await nextApp.prepare();
  const requestHandler = nextApp.getRequestHandler();

  webServer = createServer((request, response) => {
    observeSessionLifecycle(request, response);
    requestHandler(request, response).catch((error) => {
      console.error("Request failed:", error);
      if (!response.headersSent) {
        response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      }
      response.end("Pi Agent failed to handle this request.");
    });
  });

  await new Promise((resolve, reject) => {
    webServer.once("error", reject);
    webServer.listen(0, HOST, () => {
      webServer.off("error", reject);
      resolve();
    });
  });

  const address = webServer.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not determine the local server address.");
  }

  localOrigin = `http://${HOST}:${address.port}`;
  return localOrigin;
}

function createMainWindow(url) {
  mainWindow = new BrowserWindow({
    title: "Pi Agent",
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: "#090b12",
    // Keep macOS window controls in a native title bar so they never cover
    // pi-web's sidebar toggle and top toolbar.
    titleBarStyle: "default",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "preload.cjs"),
      sandbox: true,
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (isSessionExportUrl(targetUrl)) {
      void downloadSessionExport(targetUrl);
      return { action: "deny" };
    }

    if (isLocalUrl(targetUrl)) {
      return { action: "allow" };
    }
    void shell.openExternal(targetUrl);
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, targetUrl) => {
    if (isSessionExportUrl(targetUrl)) {
      event.preventDefault();
      void downloadSessionExport(targetUrl);
      return;
    }

    if (!isLocalUrl(targetUrl)) {
      event.preventDefault();
      void shell.openExternal(targetUrl);
    }
  });

  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;

    const key = input.key.toLowerCase();
    const wantsBack = (input.meta && key === "[") || (input.alt && key === "arrowleft");
    const wantsForward =
      (input.meta && key === "]") || (input.alt && key === "arrowright");

    if (wantsBack) {
      event.preventDefault();
      goBack();
    } else if (wantsForward) {
      event.preventDefault();
      goForward();
    }
  });

  mainWindow.on("app-command", (_event, command) => {
    if (command === "browser-backward") goBack();
    if (command === "browser-forward") goForward();
  });

  void mainWindow.loadURL(url);
}

async function launch() {
  try {
    const url = await startWebServer();
    createMainWindow(url);
  } catch (error) {
    console.error("Pi Agent failed to start:", error);
    dialog.showErrorBox(
      "Pi Agent 无法启动",
      error instanceof Error ? error.message : String(error),
    );
    app.quit();
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  ipcMain.handle("pi-desktop:get-app-version", (event) => {
    if (!isLocalUrl(event.senderFrame?.url ?? "")) return null;
    return app.getVersion();
  });

  ipcMain.handle("pi-desktop:get-brand-icon", (event) => {
    if (!isLocalUrl(event.senderFrame?.url ?? "")) return null;
    return BRAND_ICON_DATA_URL;
  });

  ipcMain.handle("pi-desktop:get-marketplace-page", (event, options) => {
    if (!isLocalUrl(event.senderFrame?.url ?? "")) {
      throw new Error("不允许从当前页面访问插件市场。");
    }
    return getMarketplacePage(options);
  });

  ipcMain.handle("pi-desktop:search-system-files", (event, options) => {
    if (!isLocalUrl(event.senderFrame?.url ?? "")) {
      throw new Error("不允许从当前页面搜索系统文件。");
    }
    return searchSystemFiles(options);
  });

  ipcMain.handle("pi-desktop:choose-system-files", async (event) => {
    if (!isLocalUrl(event.senderFrame?.url ?? "") || !mainWindow) return [];

    const result = await dialog.showOpenDialog(mainWindow, {
      title: "浏览系统文件",
      defaultPath: app.getPath("home"),
      buttonLabel: "插入",
      properties: ["openFile", "multiSelections", "showHiddenFiles"],
    });

    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle("pi-desktop:save-pdf-attachments", async (event, options) => {
    if (!isLocalUrl(event.senderFrame?.url ?? "")) {
      throw new Error("不允许从当前页面保存会话附件。");
    }
    const result = await getAttachmentStore().savePdfs(options ?? {});
    if (options?.ownerType === "draft") pendingAttachmentDraftId = options.ownerId;
    return result;
  });

  ipcMain.handle("pi-desktop:discard-attachment-draft", async (event, draftId) => {
    if (!isLocalUrl(event.senderFrame?.url ?? "")) {
      throw new Error("不允许从当前页面清理会话附件。");
    }
    const discarded = await getAttachmentStore().discardDraft(draftId);
    if (pendingAttachmentDraftId === draftId) pendingAttachmentDraftId = null;
    return discarded;
  });

  ipcMain.handle("pi-desktop:choose-directory", async (event) => {
    if (!isLocalUrl(event.senderFrame?.url ?? "") || !mainWindow) return null;

    const result = await dialog.showOpenDialog(mainWindow, {
      title: "选择项目文件夹",
      buttonLabel: "打开",
      properties: ["openDirectory", "createDirectory"],
    });

    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    if (process.platform === "darwin" && !app.isPackaged) {
      app.dock.setIcon(path.join(__dirname, "../build/icon.png"));
    }

    installApplicationMenu();
    void getAttachmentStore().cleanupDrafts().catch((error) => {
      console.error("Stale draft attachment cleanup failed:", error);
    });
    return launch();
  });

  app.on("activate", () => {
    if (!mainWindow && localOrigin) createMainWindow(localOrigin);
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", () => {
    webServer?.close();
    void nextApp?.close?.();
  });
}
