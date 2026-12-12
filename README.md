# Binder

面向 BuckyOS 原生对象模型的自由页面笔记应用，采用“笔记本 → 分区 → 页面”的组织方式。

目前提供 **v0.1 开发预览**，支持笔记本 / 分区 / 页面、自由文字框、图片、富文本表格、自动本机保存、历史、回收站、搜索和备份。已生成 BuckyOS 静态应用包，普通应用会话的真实 Zone 验收仍待完成。远端中间对象尚不自动清理。

实际能力与验证边界见 [实施记录](doc/implementation-v0.1.md)，操作说明见 [使用与运行](doc/usage.md)，需求与设计见 [doc](doc/README.md)。

## 启动

需要 Node.js 24 或更高版本，以及支持 IndexedDB、Web Locks 和 Service Worker 的现代浏览器。使用 HTTPS 或 localhost。

```sh
npm ci
npm run dev
```

打开 `http://127.0.0.1:5173/`。开发模式使用独立的本机笔记，不连接真实 Zone。不同域名、端口的浏览器存储互相隔离，可用备份迁移内容。

```sh
npm run build
npm run preview
```

构建预览位于 `http://127.0.0.1:4173/`，可验证离线重载。开发服务器不提供 Service Worker 离线缓存。

## 检查核心逻辑

领域与同步测试使用 Node 标准库；类型检查和浏览器测试使用已锁定的开发依赖。

```sh
npm test
npm run check
npx playwright install chromium
npm run test:e2e
```

## 运行原生存储实验

实验会在临时目录启动独立的 BuckyOS `nfs_server`，使用临时测试身份和测试桶，不连接或更改现有 Zone。实验结束后停止进程并删除临时数据。

```sh
npm run test:native
```

默认使用本机安装的 SDK 和服务：

- SDK：`/opt/buckyos/libexec/buckyos-tool/dist/node.mjs`
- 服务：`/opt/buckyos/bin/nfs-server/nfs_server`

其他安装位置可通过环境变量指定：

```sh
BINDER_SDK_PATH=/path/to/sdk/node.mjs BINDER_NFS_BIN=/path/to/nfs_server npm run test:native
```

设置 `BINDER_KEEP_PROBE=1` 可保留实验目录供排查。隔离实验采用 owner 的系统会话，**不代表普通应用会话、完整 Zone 安装或浏览器登录已经通过验证**。

## 生成 BuckyOS 包

```sh
npm run package
```

使用本机 `/opt/buckyos/bin/buckyos`（可通过 `BUCKYOS_CLI` 修改）。交付副本为 `releases/binder-<版本号>.pikg`，旁边附 SHA-256 和工具校验报告；`dapp_dist` 保留给工具管理。当前为**未签名开发包**，本命令不安装、不发布，也不修改现有 Zone。

本机 OOD 首次安装或升级现有包：`node scripts/deploy-ood.mjs`；先从当前源码打包再部署：`node scripts/deploy-ood.mjs --build`。同版本内容不同时自动递增补丁版本并升级，保留应用数据。认证方式、具体行为与验证边界见 [OOD 部署说明](doc/deployment-ood.md)。

## 代码结构

| 目录 | 职责 |
| --- | --- |
| `src/domain` | 页面与目录命令、校验、历史、回收站、三方合并与恢复副本 |
| `src/storage` | 原生对象图、SDK 编码适配、Bucket 提交、IndexedDB、备份格式 |
| `src/sync` | 持久化待提交记录、CAS 重试、回执恢复、并发输入保护 |
| `src/app` | 编辑事务、保存状态、多窗口锁、SDK 登录及原生接口接入 |
| `src/editor` / `src/ui` | ProseMirror 富文本与自由页面界面 |
| `tests` | 核心行为测试 |
| `scripts/native-probe.mjs` | 使用真实原生服务的隔离集成实验 |

MIT License，见 [LICENSE](LICENSE)。

发行构建同时包含 `LICENSE.txt` 和 `THIRD-PARTY-NOTICES.txt`。依赖版本固定在 `package-lock.json`。
