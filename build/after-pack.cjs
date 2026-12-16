"use strict";

const { readFile, writeFile } = require("node:fs/promises");
const path = require("node:path");

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== "darwin") return;

  const webDirectory = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`,
    "Contents", "Resources", "app.asar.unpacked",
    "node_modules", "@agegr", "pi-web",
  );

  // Next's custom server loads the on-disk config. Its routes also have a build
  // manifest fallback. Neither should write route caches into the signed bundle.
  const configPath = path.join(webDirectory, "next.config.ts");
  const config = await readFile(configPath, "utf8");
  const experimentalBlock = /^  experimental: \{$/gmu;
  if ([...config.matchAll(experimentalBlock)].length !== 1 || /\bisrFlushToDisk\s*:/u.test(config)) {
    throw new Error("Unsupported Pi Web Next configuration; cannot disable on-disk route caching");
  }
  const nextDir = path.join(webDirectory, ".next");
  const jsonPath = path.join(nextDir, "required-server-files.json");
  const jsPath = path.join(nextDir, "required-server-files.js");
  const manifest = JSON.parse(await readFile(jsonPath, "utf8"));
  const js = await readFile(jsPath, "utf8");
  const assignment = /^(self\.__SERVER_FILES_MANIFEST\s*=\s*)/u.exec(js)?.[1];
  if (typeof manifest.config?.experimental?.isrFlushToDisk !== "boolean" || !assignment) {
    throw new Error("Unsupported Pi Web build manifest; cannot disable on-disk route caching");
  }
  manifest.config.experimental.isrFlushToDisk = false;
  const content = JSON.stringify(manifest, null, 2);
  await Promise.all([
    writeFile(configPath, config.replace(experimentalBlock, "$&\n    isrFlushToDisk: false,")),
    writeFile(jsonPath, `${content}\n`),
    writeFile(jsPath, `${assignment}${content}\n`),
  ]);
};
