# FrameLoom

FrameLoom 是一个可自托管的多租户漫剧创作平台。它把项目与素材管理、节点式创作画布、AI Agent 和媒体生成流程放进同一套工作区，支持从剧本策划、分镜与素材生成，一直到镜头编排和成片整理。

平台面向两类使用者：管理员配置账号、模型服务与平台策略；创作者在独立工作区中管理项目，并使用管理员开放的创作能力。模型凭据由部署者在运行环境中配置，仓库不包含生产账号、模型密钥或用户数据。

## 功能概览

### 创作工作区

- 管理多个项目与各自的工作目录，集中浏览图片、音频、视频、文本和其他创作素材。
- 使用节点画布组合文本、图片、音频、视频、帧分析和 3D 场景等创作步骤。
- 在工作区中编辑文档、查看生成任务，并将画布与项目素材共同用于创作流程。
- 通过素材库工具检索和整理可复用的角色、场景与道具素材。

### 剧本、分镜与视频流程

- **自动生集**：从单集剧本规划分镜，生成参考图和镜头视频，合成粗剪，并可将结果交接到制作工作区继续精修。
- **视频复刻**：围绕参考视频组织镜头拆解与新版本策划；支持指定人物替换等镜头处理流程。
- **制作工作区**：编排镜头、管理任务与媒体产物，并使用 FFmpeg 相关能力进行媒体处理和成片整理。
- **画面分析**：通过视频帧分析节点提取镜头与画面信息，为后续策划和制作提供输入。

实际生成能力取决于管理员配置的模型供应商、模型路由、运行环境和可用额度。

### Agent 与扩展

- 内置创作 Agent，可通过对话使用已启用的工具和技能。
- 工具涵盖工作区文件、画布、素材、网页浏览、联网搜索、网页读取、用户确认和 FFmpeg 媒体处理等场景。
- 节点、工具、扩展、团队与技能按独立包组织，便于单独开发和维护。
- 提供 MCP 集成，让支持 MCP 的客户端连接正在运行的平台并使用其工具。

### 多租户与平台管理

- 支持平台管理员与普通创作者账号，以及相应的权限边界。
- 管理员可维护模型供应商、模型路由、价格和用户额度；创作者使用平台开放的模型服务。
- 包含账号余额、账目及在线充值相关模块。充值与邮件等外部服务需要部署者自行配置。
- 本地部署默认使用 SQLite；多租户数据层也提供 MySQL 适配。

## 技术栈

| 层 | 主要技术 | 用途 |
| --- | --- | --- |
| 运行时与包管理 | Bun 1.4.3、Bun Workspaces | 运行 TypeScript 服务，管理多应用与共享包 |
| 语言 | TypeScript、少量 JavaScript 与平台脚本 | 应用、服务端及插件开发 |
| Web 前端 | Vue 3、Vite、Vue Router、Pinia | 页面、状态管理与开发构建 |
| UI 与编辑器 | Element Plus、Vue Flow、Tiptap | 管理界面、节点画布与文档编辑 |
| 服务端 | Bun、Express 5、Zod | HTTP 应用、API 与请求数据校验 |
| 数据层 | Drizzle ORM、SQLite、MySQL | 结构化多租户数据存储 |
| 桌面端 | Electrobun | 桌面应用构建与原生宿主集成 |
| 媒体处理 | FFmpeg、ffprobe | 音视频探测、转换与合成 |
| 模型与 Agent | 内置供应商适配器、MCP、插件工具与技能 | 接入模型服务并组合 Agent 能力 |

## 项目结构

```text
apps/
  web/             Vue Web 应用
  server/          Express API 与 Agent 运行时
  desktop/         Electrobun 桌面宿主
  mobile/          移动端服务适配
  updateServer/    独立更新服务
packages/
  multiTenant/     账号、认证、模型、网关、账务与管理/创作端界面
  nodes/           内置画布节点
  tools/           Agent 工具
  providers/       模型供应商与路由适配
  teams/           Agent 团队
  skills/          创作流程技能与参考资料
  ext/             文本、Markdown、图片、媒体和画布扩展
  payment/         在线充值与支付能力
  file/            文件操作基础包
  nodeShared/      节点间共享能力
compat/            平台兼容层
patches/           第三方依赖补丁
```

## 快速开始

### 环境准备

- Bun **1.4.3**（版本见根目录 `package.json`）
- Docker Engine 与 Docker Compose（仅容器部署需要）
- 按需安装桌面平台的构建工具；桌面打包要求见 `apps/desktop/`

### 本地开发

在仓库根目录安装依赖并构建内置节点、工具和扩展：

```powershell
bun install --frozen-lockfile
bun run dev:plugins
```

分别在两个终端启动服务端和 Web 前端：

```powershell
bun run dev:server
```

```powershell
bun run dev:web
```

启动后访问：

- 创作平台：<http://127.0.0.1:10888/>
- Vite 开发服务器：<http://127.0.0.1:5173/>

也可以按需使用根目录 `package.json` 中的 `dev:desktop`、`dev:updateServer` 等命令。首次使用前建议阅读代码和各功能包中的 README，了解它们的构建与配置方式。

### Docker

在仓库根目录构建并启动默认服务：

```sh
docker compose up -d --build
```

默认 Compose 配置将应用端口绑定到本机回环地址，并使用名为 `toonflowData` 的 Docker 数据卷保存运行数据。公网部署时，应在应用前配置 HTTPS 反向代理，并按需启用邮件、模型或支付服务。生产凭据应通过部署平台的密钥管理或受保护的环境文件传入，不要写入镜像或提交到 Git。

## 数据与安全

- 本地运行数据保存在仓库根目录的 `data/`；Docker 部署使用持久化数据卷。
- `.gitignore` 默认忽略 `data/`、`.env` 文件、依赖目录和构建产物。
- 用户数据库、工作区素材、访问令牌、模型 API Key、SMTP 凭据和支付密钥都属于运行时数据，不应提交到源码仓库。
- 请在自己的环境中配置网络访问、HTTPS、账号策略、数据库备份和第三方服务凭据。

## GitHub Actions

仓库当前提供手动触发的 **Debug build** 工作流，可选择 Windows、macOS、Linux 或 Android ARM64 构建目标，并下载对应构建产物。桌面 macOS 签名与公证、Android Release 签名需要自行配置 GitHub Actions Secrets；不配置这些凭据时可运行不需要签名 Secrets 的普通构建。仓库目前没有自动创建 GitHub Release 的工作流。

## 许可证与来源

本项目采用 [MIT License](LICENSE)。本仓库以 Toonflow-app 开源代码为基础修改，并保留相关许可证与必要归属；具体授权范围请以仓库中的许可证文件为准。
