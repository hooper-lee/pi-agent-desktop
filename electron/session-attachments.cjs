"use strict";

const path = require("node:path");
const {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} = require("node:fs/promises");

const MAX_PDF_SIZE = 25 * 1024 * 1024;
const MAX_UPLOAD_SIZE = 100 * 1024 * 1024;
const MAX_FILES_PER_UPLOAD = 20;

function safeIdentifier(value, label) {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 160 ||
    value === "." ||
    value === ".." ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  ) {
    throw new Error(`${label} 无效。`);
  }
  return value;
}

function safePdfName(value) {
  const original = typeof value === "string" ? path.basename(value) : "";
  const withoutControls = original.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!withoutControls || !withoutControls.toLocaleLowerCase().endsWith(".pdf")) {
    throw new Error("附件必须是 PDF 文件。");
  }

  const extension = ".pdf";
  const stem = withoutControls.slice(0, -extension.length).trim().slice(0, 180) || "document";
  return `${stem}${extension}`;
}

function toBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  throw new Error("PDF 数据无效。");
}

function numberedName(name, number) {
  if (number === 1) return name;
  return `${name.slice(0, -4)}-${number}.pdf`;
}

function createSessionAttachmentStore(rootDirectory) {
  const root = path.resolve(rootDirectory);
  const filesRoot = path.join(root, "files");
  const bindingsRoot = path.join(root, "bindings");

  async function ensureRoots() {
    await Promise.all([
      mkdir(filesRoot, { recursive: true, mode: 0o700 }),
      mkdir(bindingsRoot, { recursive: true, mode: 0o700 }),
    ]);
  }

  function groupName(ownerType, ownerId) {
    if (ownerType !== "draft" && ownerType !== "session") {
      throw new Error("附件归属类型无效。");
    }
    return `${ownerType}-${safeIdentifier(ownerId, "会话标识")}`;
  }

  function bindingPath(sessionId) {
    return path.join(bindingsRoot, `${safeIdentifier(sessionId, "会话标识")}.json`);
  }

  async function readBinding(sessionId) {
    try {
      const value = JSON.parse(await readFile(bindingPath(sessionId), "utf8"));
      return Array.isArray(value?.groups)
        ? value.groups.filter((group) => typeof group === "string" && /^(draft|session)-[A-Za-z0-9_-]+$/.test(group))
        : [];
    } catch (error) {
      if (error?.code === "ENOENT" || error instanceof SyntaxError) return [];
      throw error;
    }
  }

  async function bindGroup(sessionId, group) {
    await ensureRoots();
    const groups = new Set(await readBinding(sessionId));
    groups.add(group);
    const target = bindingPath(sessionId);
    const temporary = `${target}.${process.pid}-${Date.now()}.tmp`;
    await writeFile(
      temporary,
      `${JSON.stringify({ sessionId, groups: [...groups], updatedAt: new Date().toISOString() }, null, 2)}\n`,
      { mode: 0o600 },
    );
    await rename(temporary, target);
  }

  async function savePdfs({ ownerType, ownerId, files }) {
    if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES_PER_UPLOAD) {
      throw new Error(`每次最多上传 ${MAX_FILES_PER_UPLOAD} 个 PDF。`);
    }

    const group = groupName(ownerType, ownerId);
    const prepared = files.map((file) => {
      const name = safePdfName(file?.name);
      const data = toBuffer(file?.data);
      if (data.length === 0 || data.length > MAX_PDF_SIZE) {
        throw new Error(`${name} 超过 25MB 或文件为空。`);
      }
      if (data.subarray(0, 5).toString("ascii") !== "%PDF-") {
        throw new Error(`${name} 不是有效的 PDF 文件。`);
      }
      return { name, data };
    });

    if (prepared.reduce((total, file) => total + file.data.length, 0) > MAX_UPLOAD_SIZE) {
      throw new Error("一次上传的附件总大小不能超过 100MB。");
    }

    await ensureRoots();
    const directory = path.join(filesRoot, group);
    await mkdir(directory, { recursive: true, mode: 0o700 });

    const saved = [];
    for (const file of prepared) {
      let number = 1;
      let savedFile = null;
      while (number <= 10_000) {
        const name = numberedName(file.name, number);
        const filePath = path.join(directory, name);
        try {
          await writeFile(filePath, file.data, { flag: "wx", mode: 0o600 });
          savedFile = {
            originalName: file.name,
            name,
            path: filePath,
            renamed: name !== file.name,
          };
          break;
        } catch (error) {
          if (error?.code !== "EEXIST") throw error;
          number += 1;
        }
      }
      if (!savedFile) throw new Error(`${file.name} 无法生成可用的附件名。`);
      saved.push(savedFile);
    }

    if (ownerType === "session") await bindGroup(ownerId, group);
    return { files: saved, group };
  }

  async function bindDraft(draftId, sessionId) {
    const group = groupName("draft", draftId);
    try {
      if (!(await stat(path.join(filesRoot, group))).isDirectory()) return false;
    } catch (error) {
      if (error?.code === "ENOENT") return false;
      throw error;
    }
    await bindGroup(safeIdentifier(sessionId, "会话标识"), group);
    return true;
  }

  async function referencedDraftGroups() {
    const referenced = new Set();
    let names = [];
    try {
      names = await readdir(bindingsRoot);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    for (const name of names.filter((entry) => entry.endsWith(".json"))) {
      try {
        const value = JSON.parse(await readFile(path.join(bindingsRoot, name), "utf8"));
        for (const group of value?.groups ?? []) {
          if (typeof group === "string" && group.startsWith("draft-")) referenced.add(group);
        }
      } catch {
        // A damaged binding is ignored; session cleanup still removes its direct group.
      }
    }
    return referenced;
  }

  async function discardDraft(draftId) {
    const group = groupName("draft", draftId);
    if ((await referencedDraftGroups()).has(group)) return false;
    await rm(path.join(filesRoot, group), { recursive: true, force: true });
    return true;
  }

  async function deleteSession(sessionId) {
    const id = safeIdentifier(sessionId, "会话标识");
    const groups = new Set(await readBinding(id));
    groups.add(groupName("session", id));
    await Promise.all(
      [...groups].map((group) => rm(path.join(filesRoot, group), { recursive: true, force: true })),
    );
    await rm(bindingPath(id), { force: true });
  }

  async function cleanupDrafts(maxAgeMs = 24 * 60 * 60 * 1000) {
    await ensureRoots();
    const referenced = await referencedDraftGroups();
    const now = Date.now();
    for (const name of await readdir(filesRoot)) {
      if (!name.startsWith("draft-") || referenced.has(name)) continue;
      const directory = path.join(filesRoot, name);
      try {
        const details = await stat(directory);
        if (now - details.mtimeMs >= maxAgeMs) {
          await rm(directory, { recursive: true, force: true });
        }
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
  }

  return {
    root,
    savePdfs,
    bindDraft,
    discardDraft,
    deleteSession,
    cleanupDrafts,
  };
}

module.exports = { createSessionAttachmentStore };
