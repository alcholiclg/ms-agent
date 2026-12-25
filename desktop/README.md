# MS-Agent Desktop

[简体中文](README_ZH.md)

Open a local MS-Agent workspace without starting a separate WebUI server. The installer bundles Electron, the production WebUI, CPython and the SDK. You don't need Python, Node or Docker to open the app. Tools you choose to run can require their own programs, data or credentials.

## Install and use

Choose a build for your operating system and CPU. Use an installer from a trusted build and verify its checksum when available. GitHub Actions artifacts are ZIP files. Extract them first.

| Platform | Install |
| --- | --- |
| macOS on Apple Silicon | Open the DMG, drag MS-Agent into Applications, eject the image and launch the app. |
| Windows x64 | Run the NSIS `.exe` and choose the installation folder. |
| Linux x64 | On Debian or Ubuntu, run `sudo apt install ./MS-Agent-*.deb` from the download directory. For an AppImage, grant execute permission and open it on a system with FUSE support. |

These are development builds. The Mac build has an ad hoc signature and no Apple notarization. Windows builds have no publisher certificate. A downloaded installer may trigger an OS trust warning. Verify its source before granting any app-specific exception. Leave system-wide protections and Chromium sandboxing enabled.

Open **File → Model settings** (`Cmd/Ctrl+,`), configure a provider and a chat model, then start a chat with `Cmd/Ctrl+N`. Review tool approval prompts before granting access. On Mac, closing the window hides it. Quit with `Cmd+Q` to stop the local services. Quit before replacing an installation.

Desktop uses the same SDK settings, managed credentials, projects and sessions as [WebUI](../webui/README.md). The default home is `~/.ms_agent`. Set `MS_AGENT_HOME` before launching to isolate a workspace. Avoid editing the same session or repairing a project in two clients at once. Removing the app leaves your data and external project folders in place.

## Build on the target platform

Start in the root of a clean Git checkout. Use Node 24, pnpm 10.17.1 and uv 0.13.7. Build on the target OS and CPU. Windows uses a hoisted frontend dependency tree to avoid junctions in the installer. macOS uses the system icon and disk image tools. Network access is required for the first build.

```sh
pnpm --dir webui/frontend install --frozen-lockfile --config.node-linker=hoisted
pnpm --dir desktop install --frozen-lockfile
pnpm --dir desktop dist
```

Installers are in `desktop/release/`. The distribution script builds and verifies the traced SSR tree, installs a private CPython 3.12.16 and hash-checked production dependencies, copies tracked SDK and backend sources and packages the result with electron-builder. It does not publish a release. Use the **Desktop installers** workflow when present on the default branch, or select the branch in **WebUI checks** and enable the desktop option. The jobs run without model credentials and upload installers only after the packaged app passes the workspace test.

## Develop and test

After installing the two pnpm dependency trees above, use the editable backend and a production WebUI build.

```sh
uv sync --project webui/backend --locked --python 3.12
pnpm --dir webui/frontend build
pnpm --dir desktop dev
```

Rebuild the frontend after changing it. The main process starts a Python API and a Node utility process on ephemeral loopback ports, checks the API, rendered page and stylesheet, and opens a sandboxed window. The two services use separate per-launch credentials. External HTTPS links open in the system browser. The renderer blocks remote subresources. Model calls run in the SDK.

The installed app does not discover checkout `.env` files. Use saved provider settings. Optional WebUI authentication can be enabled with `MS_AGENT_WEBUI_AUTH_ENABLED`, `MS_AGENT_WEBUI_USERNAME` and `MS_AGENT_WEBUI_PASSWORD` in the launch environment. Keep credentials out of build inputs and command arguments. Never distribute a data directory, an editable virtual environment or a complete build directory.

```sh
pnpm --dir desktop test
pnpm --dir desktop e2e
```

The workspace test uses a disposable profile. To test an installed build, set `DESKTOP_EXECUTABLE` to its absolute executable path. For real, billable calls set `DESKTOP_LIVE_MODELS` to a comma-separated list of saved `provider/model` pairs. This uses the development backend to copy only those model settings into temporary SDK storage. The first model must support tools. Live checks include a fresh calculation, event streaming, history, export, forking, a file operation requiring approval and interruption. No keys are needed in CI.

Optional local vector embeddings, model weights and third-party MCP executables are separate from the standard package. GUI launchers may have a different PATH from your terminal. Configure absolute paths for external tools when necessary.
