<p align="center">
  <img src="build/icon.png" width="112" alt="Pi Agent Desktop icon">
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
</p>

<h1 align="center">Pi Agent Desktop</h1>

<p align="center">
  面向 macOS 的非官方 Pi Web 桌面客户端。保留 Pi Web 的本地会话与配置能力，并补充原生桌面体验、插件市场、系统文件搜索和会话附件管理。
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-1.8.0-c96442">
  <img alt="Platform" src="https://img.shields.io/badge/macOS-Apple%20Silicon-2c2a26">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-6b685f"></a>
</p>

> [!IMPORTANT]
> 本项目是基于 [`agegr/pi-web`](https://github.com/agegr/pi-web)（MIT）的社区桌面封装与增强，并非 Pi Web 官方发行版。原项目版权与完整许可证见 [第三方声明](THIRD_PARTY_NOTICES.md)。

## 下载与安装

[下载 Pi Agent Desktop v1.8.0（macOS Apple Silicon DMG）](https://github.com/hooper-lee/pi-agent-desktop/releases/download/v1.8.0/Pi-Agent-1.8.0-arm64.dmg)

1. 下载并打开 DMG；
2. 将 **Pi Agent Desktop** 拖入“应用程序”；
3. 由于当前版本尚未使用 Apple Developer ID 签名，首次启动请在 Finder 中右键 App 并选择“打开”。

安装包已经包含 Electron、Pi Web 和运行时依赖。普通用户无需安装 Node.js 或 npm，只需准备好 Pi coding agent 的模型与凭据即可使用。

v1.8.0 内置 Pi Web 0.22.2 和 Pi 1.10.0，修复了桌面启动时内置 llama.cpp 和 MCP 找不到 Pi SDK 的问题，并改善了首屏加载及会话断线重连。

## 界面预览

![Pi Agent Desktop 主界面](docs/screenshots/app-home.png)

![内置 Pi 插件市场](docs/screenshots/plugin-marketplace.png)

截图使用独立的空白测试环境，不包含真实会话或凭据。

## 功能亮点

- **原生 macOS 客户端**：Electron 封装 Pi Web，本地启动内置服务，无需手动打开浏览器地址。
- **Claude 风格界面**：暖色背景、低对比度边框、圆角卡片与更适合长时间阅读的排版。
- **内置插件市场**：直接浏览 [`pi.dev/packages`](https://pi.dev/packages) 的插件，支持搜索、分类、排序和翻页。
- **两种安装范围**：市场插件可选择安装到全局或当前项目，并持续显示实际安装路径。
- **手动添加插件**：不在市场中的 npm、Git 或本地插件仍可通过来源地址安装。
- **系统级 `@` 文件搜索**：除了当前项目，还可以使用 macOS Spotlight 模糊查找本机文件，或通过“浏览…”打开 Finder 按目录选择，并插入绝对路径。
- **PDF 会话附件**：聊天附件同时支持图片和 PDF；PDF 保存在独立会话附件区，不写入项目目录。
- **附件生命周期管理**：草稿 PDF 会临时保存，创建会话后自动绑定；删除会话时同步删除对应附件。
- **原生目录选择器**：选择本地项目时可直接打开 Finder 目录选择窗口，无需手输路径。
- **安全导出与导航**：修复 Electron 内导出跳转、返回操作和 macOS 窗口按钮遮挡问题。
- **版本可见**：主界面左上角持续显示桌面客户端版本号。
- **多语言界面**：保留 Pi Web 的简体中文、繁体中文与英文切换能力。

## 与上游 Pi Web 的关系

Pi Agent Desktop 没有宣称取代或接管上游项目。它通过 npm 依赖使用 `@agegr/pi-web`，并在 Electron 主进程与隔离的 preload 层增加桌面能力：

```text
Pi Agent Desktop
├── @agegr/pi-web          # 上游 Web UI 与本地 API（MIT）
├── electron/main.cjs      # 窗口、本地服务、原生对话框与系统能力
├── electron/preload.cjs   # 界面增强、插件市场、全局搜索与附件入口
└── session-attachments    # 会话 PDF 的隔离存储与清理逻辑
```

上游 Pi Web 的修改、版权与许可证要求均予以保留。若问题也能在纯浏览器版 Pi Web 中复现，请优先向[上游仓库](https://github.com/agegr/pi-web/issues)反馈；仅在此桌面封装中出现的问题，可以提交到本仓库。

## 使用要求

- macOS 13 或更高版本
- Apple Silicon（arm64）
- 已配置的 [Pi coding agent](https://github.com/earendil-works/pi) 模型与凭据

当前构建未使用 Apple Developer ID 签名。首次打开打包后的 App 时，可能需要在 Finder 中右键选择“打开”。

## 本地开发

从源码运行或自行构建时，另需 Node.js 22.19.0 或更高版本及 npm。

```bash
git clone https://github.com/hooper-lee/pi-agent-desktop.git
cd pi-agent-desktop
npm install
npm run desktop
```

运行静态语法检查：

```bash
npm run check
```

## 构建 macOS 安装包

```bash
npm install
npm run dist:mac
```

构建结果会生成到 `dist/`。当前配置仅生成 Apple Silicon 版本；`dist/` 是可重复生成的构建产物，因此不会提交到 Git 仓库。

推送 `v*` 标签后，GitHub Actions 会在 macOS runner 上执行相同构建，并把 DMG 与 `SHA256SUMS.txt` 发布到对应的 GitHub Release；也可以从 Actions 页面手动指定已有标签重新发布。

## 会话附件存储

PDF 不会被复制到用户的项目目录。桌面客户端将其保存在：

```text
~/Library/Application Support/pi-agent-desktop/session-attachments/
├── files/       # 按草稿或 session ID 隔离的文件
└── bindings/    # session 与附件组的绑定清单
```

- 单个 PDF 最大 25 MB。
- 单次上传总大小最大 100 MB，最多 20 个 PDF。
- 未绑定草稿在用户开始新会话时立即清理，并会定期清理过期草稿。
- 删除 Pi Web 会话成功后，对应的绑定清单和附件目录会同步删除。
- 对话中插入的是附件绝对路径，包含空格时会自动使用带引号的 `@"路径"` 形式。

## 隐私与安全

- 内置 Web 服务仅监听 `127.0.0.1` 的随机本地端口。
- 本项目不会上传 Pi 会话、API Key 或本地附件到任何远程服务器。
- 插件市场内容来自 `pi.dev`；安装插件前请自行确认第三方包的来源与权限。
- “系统全局”支持 Spotlight 模糊搜索，也支持通过原生 Finder 按目录浏览文件；默认过滤搜索结果中的缓存、依赖目录和系统临时目录。
- 不要把 `.env`、证书、`~/.pi/agent` 或 `session-attachments` 提交到仓库。

## 项目结构

```text
build/                         App 图标资源
docs/screenshots/              README 界面截图（空白测试数据）
electron/main.cjs              Electron 主进程与本地服务
electron/preload.cjs           渲染层增强功能
electron/session-attachments.cjs  PDF 会话附件存储
README.en.md                   英文项目说明
package.json                   依赖、脚本和 electron-builder 配置
```

## 贡献与问题反馈

欢迎提交 Issue 描述问题或建议，也欢迎通过 Pull Request 贡献修复。提交前请说明：

1. macOS 与客户端版本；
2. 是否能在原版 Pi Web 中复现；
3. 复现步骤、期望行为和必要截图；
4. 日志中请先移除路径、密钥和其他隐私信息。

## License

本项目新增的桌面封装代码采用 [MIT License](LICENSE)。上游 Pi Web 及其他依赖保留各自许可证，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
