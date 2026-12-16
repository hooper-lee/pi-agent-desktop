<p align="center">
  <img src="build/icon.png" width="112" alt="Pi Agent Desktop icon">
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
</p>

<h1 align="center">Pi Agent Desktop</h1>

<p align="center">
  An unofficial Pi Web desktop client for macOS, combining Pi Web's local sessions and configuration with native desktop integration, a plugin marketplace, system-wide file search, and session attachment management.
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-1.8.0-c96442">
  <img alt="Platform" src="https://img.shields.io/badge/macOS-Apple%20Silicon-2c2a26">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-6b685f"></a>
</p>

> [!IMPORTANT]
> This is an unofficial community desktop wrapper and enhancement built on [`agegr/pi-web`](https://github.com/agegr/pi-web), which is distributed under the MIT License. It is not an official Pi Web release. See [Third-Party Notices](THIRD_PARTY_NOTICES.md) for upstream copyright and license details.

## Download and install

[Download Pi Agent Desktop v1.8.0 for macOS Apple Silicon (DMG)](https://github.com/hooper-lee/pi-agent-desktop/releases/download/v1.8.0/Pi-Agent-1.8.0-arm64.dmg)

1. Download and open the DMG.
2. Drag **Pi Agent Desktop** into Applications.
3. This build is not signed with an Apple Developer ID. On first launch, right-click the app in Finder and choose **Open**.

The DMG includes Electron, Pi Web, and all runtime dependencies. End users do not need Node.js or npm; a configured Pi coding agent model and credentials are still required.

v1.8.0 bundles Pi Web 0.22.2 and Pi 1.10.0. It fixes desktop startup errors when the built-in llama.cpp and MCP integrations could not locate the Pi SDK, and includes upstream improvements to initial loading and session reconnects.

## Screenshots

![Pi Agent Desktop home screen](docs/screenshots/app-home.png)

![Built-in Pi plugin marketplace](docs/screenshots/plugin-marketplace.png)

The screenshots were captured in an isolated blank test environment and contain no real sessions or credentials.

## Highlights

- **Native macOS app:** runs the bundled Pi Web service locally without requiring a browser URL.
- **Claude-inspired interface:** warm colors, low-contrast borders, rounded cards, and comfortable long-form reading.
- **Built-in plugin marketplace:** browse and search packages from [`pi.dev/packages`](https://pi.dev/packages), including categories, sorting, and pagination.
- **Global or project installs:** choose the installation scope while retaining the resolved plugin path.
- **Manual plugin sources:** install npm, Git, or local plugins that are not listed in the marketplace.
- **System-wide `@` file search:** use macOS Spotlight to find files outside the current project, or use “Browse…” to navigate folders in Finder and insert absolute paths.
- **PDF session attachments:** attach images or PDFs while keeping uploaded PDFs outside the project directory.
- **Attachment lifecycle management:** draft PDFs are bound to a session and removed when that session is deleted.
- **Native folder picker:** choose a local project through Finder instead of typing a path.
- **Safe export and navigation:** fixes Electron export navigation, back behavior, and macOS traffic-light button overlap.
- **Visible app version:** the desktop version remains visible in the upper-left corner.
- **Multilingual UI:** retains Pi Web's Simplified Chinese, Traditional Chinese, and English interface options.

## Relationship to Pi Web

Pi Agent Desktop does not replace or claim ownership of the upstream project. It consumes `@agegr/pi-web` as an npm dependency and adds desktop capabilities through Electron's main process and an isolated preload layer:

```text
Pi Agent Desktop
├── @agegr/pi-web          # Upstream web UI and local API (MIT)
├── electron/main.cjs      # Window, local service, dialogs, and native capabilities
├── electron/preload.cjs   # UI enhancements, marketplace, search, and attachments
└── session-attachments    # Isolated storage and cleanup for session PDFs
```

Upstream copyright and license terms are preserved. If an issue also occurs in the browser version of Pi Web, please report it to the [upstream repository](https://github.com/agegr/pi-web/issues). Issues specific to this desktop wrapper belong in this repository.

## Requirements

- macOS 13 or newer
- Apple Silicon (arm64)
- A configured [Pi coding agent](https://github.com/earendil-works/pi) model and credentials

## Local development

Building or running from source additionally requires Node.js 22.19.0 or newer and npm.

```bash
git clone https://github.com/hooper-lee/pi-agent-desktop.git
cd pi-agent-desktop
npm install
npm run desktop
```

Run static syntax checks with:

```bash
npm run check
```

## Build the macOS installer

```bash
npm install
npm run dist:mac
```

The generated installer is written to `dist/`. The current configuration targets Apple Silicon only. Since `dist/` can be reproduced from source, it is excluded from Git; ready-to-use installers are published as GitHub Release assets instead.

Pushing a `v*` tag runs the same build on a GitHub-hosted macOS runner and publishes both the DMG and `SHA256SUMS.txt` to that GitHub Release. An existing tag can also be rebuilt manually from the Actions page.

## Session attachment storage

PDFs are not copied into user projects. The desktop app stores them under:

```text
~/Library/Application Support/pi-agent-desktop/session-attachments/
├── files/       # Files isolated by draft or session ID
└── bindings/    # Session-to-attachment binding manifests
```

- Maximum size per PDF: 25 MB.
- Maximum total upload size: 100 MB, up to 20 PDFs.
- Unbound drafts are removed when a new session begins and periodically cleaned after expiration.
- Deleting a Pi Web session also removes its attachment manifest and directory.
- Inserted paths are absolute; paths containing spaces use the quoted `@"path"` form.

## Privacy and security

- The bundled web service listens only on a random `127.0.0.1` port.
- The project does not upload Pi sessions, API keys, or local attachments to a remote server.
- Marketplace data comes from `pi.dev`; review the source and permissions of third-party packages before installation.
- System-wide file search supports both macOS Spotlight queries and native Finder folder browsing, while Spotlight results filter common caches, dependency folders, and temporary directories by default.
- Never commit `.env`, certificates, `~/.pi/agent`, or `session-attachments`.

## Project structure

```text
build/                         App icon assets
docs/screenshots/              README screenshots using blank test data
electron/main.cjs              Electron main process and local service
electron/preload.cjs           Renderer enhancements
electron/session-attachments.cjs  PDF session attachment storage
README.md                      Simplified Chinese documentation
package.json                   Dependencies, scripts, and electron-builder configuration
```

## Contributing and issues

Issues and pull requests are welcome. Please include:

1. Your macOS and app versions.
2. Whether the issue also occurs in upstream Pi Web.
3. Reproduction steps, expected behavior, and relevant screenshots.
4. Logs with paths, keys, and other private data removed.

## License

The desktop wrapper code added by this project is available under the [MIT License](LICENSE). Pi Web and other dependencies retain their respective licenses; see [Third-Party Notices](THIRD_PARTY_NOTICES.md).
