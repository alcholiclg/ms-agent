# MS-Agent Desktop

[English](README.md)

双击应用即可打开本地工作区。安装包内含 Electron、生产版 WebUI、CPython 和 SDK。启动应用无需预装 Python、Node 或 Docker。你选用的工具可能另需程序、数据或凭据。

## 安装和使用

选择匹配系统和处理器的可信构建。如有校验和，请先核对。从 GitHub Actions 下载的产物为 ZIP 文件，需先解压。

| 平台 | 安装方式 |
| --- | --- |
| macOS Apple Silicon | 打开 DMG，拖动 MS-Agent 到「应用程序」，推出镜像后启动。 |
| Windows x64 | 运行 NSIS 的 `.exe` 文件，选择安装目录。 |
| Linux x64 | Debian 或 Ubuntu 用户可在下载目录运行 `sudo apt install ./MS-Agent-*.deb`。使用 AppImage 时，先授予文件执行权限，在支持 FUSE 的系统上打开。 |

当前提供开发构建。Mac 版使用临时签名，未经 Apple 公证。Windows 版没有发布者证书。从网络下载后，操作系统可能提示无法验证发布者。请先核实来源，再决定是否单独允许此应用运行。保留系统安全保护和 Chromium 沙箱。

打开「文件 → 模型设置」（`Cmd/Ctrl+,`），配置供应商及聊天模型，用 `Cmd/Ctrl+N` 新建对话。授权前请核对工具请求。Mac 上关闭窗口会隐藏应用，用 `Cmd+Q` 退出并停止本地服务。升级前请先退出应用。

桌面端与 [WebUI](../webui/README_ZH.md) 共用 SDK 设置、受管凭据、项目和会话，默认数据目录为 `~/.ms_agent`。需要隔离时，在启动前设置 `MS_AGENT_HOME`。避免两个客户端同时编辑同一会话或修复项目。移除应用会保留数据目录及外部项目文件夹。

## 在目标平台构建

在干净的 Git 工作区根目录执行命令。使用 Node 24、pnpm 10.17.1 和 uv 0.13.7。请在目标操作系统和处理器架构上构建。Windows 用 hoisted 布局安装前端依赖，避免安装包中出现目录联接。macOS 使用系统自带的图标及磁盘镜像工具。首次构建需要联网。

```sh
pnpm --dir webui/frontend install --frozen-lockfile --config.node-linker=hoisted
pnpm --dir desktop install --frozen-lockfile
pnpm --dir desktop dist
```

安装包位于 `desktop/release/`。构建脚本会编译 WebUI 并验证按依赖追踪生成的 SSR 运行目录，安装独立的 CPython 3.12.16 和经过哈希校验的生产依赖，复制 Git 跟踪的 SDK 和后端源码，再由 electron-builder 打包。脚本不会自动发布版本。默认分支包含 **Desktop installers** 工作流后可直接手动运行。也可以在 **WebUI checks** 中选择分支并勾选桌面构建。CI 无需模型密钥，打包后的应用通过工作区测试才上传安装包。

## 开发与测试

完成上面两条 pnpm 依赖安装命令后，使用开发目录中的后端和生产版 WebUI 启动桌面应用。

```sh
uv sync --project webui/backend --locked --python 3.12
pnpm --dir webui/frontend build
pnpm --dir desktop dev
```

前端有改动时请重新构建。主进程在本机回环地址的随机端口启动 Python API 和 Node 子进程，核对 API、页面及样式表后打开沙箱窗口。两个服务各自使用每次启动重新生成的凭据。外部 HTTPS 链接交给系统浏览器打开。渲染进程限制远程资源加载，模型请求由 SDK 执行。

安装版不自动读取源码目录中的 `.env`，请使用已保存的供应商设置。可通过启动环境中的 `MS_AGENT_WEBUI_AUTH_ENABLED`、`MS_AGENT_WEBUI_USERNAME` 和 `MS_AGENT_WEBUI_PASSWORD` 开启 WebUI 登录。请勿把凭据放进构建输入或命令参数，也不要分发用户数据目录、开发虚拟环境或整个构建目录。

```sh
pnpm --dir desktop test
pnpm --dir desktop e2e
```

工作区测试使用临时用户目录。验证安装版时，将 `DESKTOP_EXECUTABLE` 设为可执行文件的绝对路径。如需发起可能计费的真实请求，将 `DESKTOP_LIVE_MODELS` 设为以逗号分隔的已保存 `供应商ID/模型名` 列表。测试通过开发后端将所选模型配置复制到临时 SDK 目录。首个模型需支持工具调用。真实测试覆盖随机算术题、事件流、历史记录、导出、分叉、文件授权写入和中断。CI 不需要密钥。

标准安装包不含可选本地向量嵌入组件、模型权重及第三方 MCP 可执行文件。图形应用的 PATH 可能与终端不同，必要时请为外部工具配置绝对路径。
