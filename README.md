# Binder

面向 BuckyOS 原生对象模型的自由页面笔记应用，采用“笔记本 → 分区 → 页面”的组织方式。

目前处于 **v0.1 开发中**。已实现领域模型、文档对象树、同步与恢复基础；尚无可启动的编辑界面或安装包。实际能力和验证边界见 [实施记录](doc/implementation-v0.1.md)，需求与设计见 [doc](doc/README.md)。

## 检查核心逻辑

需要 Node.js 24 或更高版本。当前核心代码和测试只使用标准库，不需要安装 npm 依赖。

```sh
npm test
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

## 代码结构

| 目录 | 职责 |
| --- | --- |
| `src/domain` | 页面与目录命令、校验、历史、回收站、三方合并与恢复副本 |
| `src/storage` | 原生对象图、SDK 编码适配、Bucket 提交、IndexedDB、备份格式 |
| `src/sync` | 持久化待提交记录、CAS 重试、回执恢复、并发输入保护 |
| `tests` | 核心行为测试 |
| `scripts/native-probe.mjs` | 使用真实原生服务的隔离集成实验 |

MIT License，见 [LICENSE](LICENSE)。
