# 本机 OOD 部署与验收

日期：2026-12-11。界面调整已提交为 `4833476`。以下是实际 OOD 的部署入口，不替代已有的隔离原生实验。

**部署结果：用户已执行 Control Panel sudo 会话部署脚本，确认在 BuckyOS 中成功打开 Binder，并确认升级脚本更新后可用。** 这是安装、打开及升级流程的用户确认，完整的原生读写、独立浏览器读回和离线同步自动验收仍未完成。

## 当前检查结果

- 本机 `ood1` 的 Zone 为 `did:bns:lurenpluto`，公开域名为 `lurenpluto.web3.buckyos.ai`，CLI 版本为 `0.7.223`。
- `https://sys.lurenpluto.web3.buckyos.ai/login` 经本机 443 端口返回 200，证书校验通过。
- 部署前本机路由检查未发现 Binder；现已由用户确认安装并打开。应用入口以 `app get` / 系统应用列表返回值为准，不把完整 AppId 拼成域名。
- 已核对平台源码：安装配置接收 `service_config_tips.buckets`，网关转发 `/ndm/*` 和 `/bucket/*` 到 nfs-server，注册接口验证当前会话和上传授权。
- 初次使用 `sudo` 完成包检查和首次安装预检：目标为 `ood1`，安装所有者为 `lurenpluto`，所有 readiness 检查通过且 blockers 为空。但该次提交被 `[install:session_not_allowed]` 拒绝；后来通过下述 Control Panel sudo 流程完成部署。
- 已定位身份差异：未显式指定连接参数时，CLI 自动使用 OOD 设备身份；Linux `sudo` 只使 CLI 能读取设备身份材料，不会把它转换成 Zone 管理员用户会话。安装接口要求管理员的 Control Panel / CLI 会话或符合条件的 Agent 会话。
- 用户随后尝试显式 Zone 的 `--cli` 入口，在输入登录信息后遇到 Deno `Requires net access`。已定位 CLI `0.7.223` 启动器没有为交互模式授予网络权限；显示登录提示本身不足以证明认证请求能够发出。
- 已用已安装 CLI 的权限生成函数复现：`--cli` 的 `network` 为 `false`，`auth whoami` 和 `app fetch/install/status/get` 普通命令均为 `true`。按这些权限运行无认证 GET 探测时，交互模式复现网络拒绝，普通命令模式能收到本机网关的 HTTP 响应；这项探测只验证网络可达，认证及安装由用户后续执行确认。
- 用户使用普通命令后收到 `AppAccessDenied`。CLI 的密码登录目标固定为应用实例 `buckycli@lurenpluto`；verify-hub 对它进行应用可用性检查。平台源码文档 `design/sdk/app-dev-quickstart.md` §4 已记录该登录目标会被拒绝，并给出 Control Panel sudo 会话的部署流程。下面改用这个官方流程。

## 终端安装与升级

在 OOD 的交互终端以普通 `bucky` 用户执行：

```sh
cd /home/bucky/work/binder
node scripts/deploy-ood.mjs
```

这条命令部署 `package.json` 当前版本对应的现有包，自动区分首次安装、升级和已经安装相同内容。本轮开发包为 `releases/binder-0.1.12.pikg`，新增表格数据视图、CSV / TSV 文件交换和 BuckyOS 类型化表格复制。此版沿用 0.1.11 的表格存储格式。0.1.8 之前的版本无法读取含表格的笔记库，0.1.8 至 0.1.10 编辑后可能丢失新增的单元格样式。建议先备份并更新同一笔记库的各端。

以后修改源码后，可以一次完成打包和部署：

```sh
node scripts/deploy-ood.mjs --build
```

`--build` 在询问密码之前执行 `npm run package`。不加该参数时不会主动把尚未打包的源码改动带入现有包。

脚本固定使用本机网关 `http://127.0.0.1:3180` 和用户 `lurenpluto`，只询问一次 **BuckyOS 登录密码**，输入不回显。它通过 SDK 的 `sudoByPassword` 请求 `target: { kind: 'system', service_id: 'control-panel' }`、有效期 600 秒的管理员会话；管理员资格仍由平台检查。密码只在进程中处理，不放入命令参数、文件或聊天。

会话保存在 `.local/` 下随机创建的私有临时目录中，文件权限为 `0600`；CLI 通过 `--session-token-file` 读取，脚本退出时删除。脚本校验包身份、版本和对象 ID，核对会话用户与 Control Panel 目标，再执行官方 `app install --dry-run`。提交由 CLI 检查阻塞项并等待任务，超时为 8 分钟，完成后读取 `app status` / `app get`，输出任务与应用信息。

- **未安装**：仅在 CLI 明确返回 `PLAN_REQUIRED` 时执行 `app fetch --owner lurenpluto --plan ...`，将新计划写入本次临时目录，再携带计划预检并安装。不复用以前的首次安装计划。
- **已有应用、新版本**：直接用新包预检并升级，不传 `--plan`，保持 AppId `binder.lurenpluto.bns.did` 与已有实例、应用数据。
- **相同版本和内容**：预检为 `SATISFIED` 时只查询状态，不提交重复安装任务。
- **相同版本、不同内容**：当前 Control Panel 会话不能实现原版本号覆盖。只有 CLI 明确返回 `VERSION_REJECTED`，且原因为当前包的 `same_version_different_content`，脚本才把本地补丁版本递增一次（如 `0.1.1 → 0.1.2`），同步更新 `package.json`、`package-lock.json`、`dapp_meta/app.json`、`dapp_meta/pikg.json`，从当前源码重建新版本包，再重新预检并升级。这是保留数据的覆盖更新，不是绕过平台版本规则。新版本号会保留在工作区；打包失败则恢复四份文件原有内容。
- **权限、网络、降级、其他阻塞或任务超时**：立即停止，不改用首次安装、不自动卸载、不反复递增版本。一次运行最多自动递增一次；递增后仍被拒绝则保留错误供检查。

任务创建不代表安装成功；若等待超时，保留错误与任务 ID，先查询已有任务。此次脚本不会卸载应用或清除笔记桶，也不会自动授予新增权限。自动补丁递增支持 `x.y.z` 稳定版本；预发布版本需手动调整四份版本元数据后打包。

不传 `--policy local-developer`：Control Panel 会话使用平台按包安全等级选择的默认策略。源码只允许真正的 CLI 用户会话覆盖策略；因此这里采用正常版本升级实现覆盖更新，不修改平台认证或安装配置。

本地验证命令：

```sh
node scripts/deploy-ood.mjs --check
node scripts/deploy-ood.mjs --build --check
node --test tests/deploy-ood.test.mjs
```

`--check` 仅检查现有包，`--build --check` 先打包再检查，均不登录、不安装。14 项部署脚本测试通过，覆盖认证散列、首次安装与升级分流、相同包跳过、预检目标检查、同版本重建、降级与超时停止、重建失败恢复版本文件；测试使用模拟 CLI / 认证响应和临时项目目录。实际 CLI 已完成 0.1.1 打包及离线完整性检查，用户随后确认升级脚本可用；尚无独立浏览器读回的升级数据验收证据。部署会话与后续浏览器 Binder 应用会话是两回事。

## 本轮发现的平台反馈

CLI 的设备身份路径能够完成 `app fetch` 和安装 `--dry-run`，其预检结果显示安装就绪且没有 blockers；随后实际安装却在会话检查处失败。预检就绪目前不能证明调用者有安装权限。建议 BuckyOS 将实际提交所需的 actor / 会话检查纳入预检，或在 CLI 中明确提示“当前是设备会话，请使用管理员用户登录”。本轮只记录现象与建议，未修改平台认证规则。

另一个问题位于已安装工具的 `cli/runtime/host.ts`：`buildDistributionPolicy` 只有在解析出 `module` 时才允许网络，而 `--cli` 没有模块名，导致 `cli/system_bootstrap.ts` 启动子进程时省略 Deno `--allow-net`。交互模式认证需要网络，但启动权限未覆盖这一需求。建议平台补充交互入口权限及登录网络回归测试；本轮通过普通命令模式继续部署，未修改 `/opt/buckyos` 的工具文件，也未升级 Deno。Deno 的新版本提示与本次网络权限错误无关。

密码登录的 `AppAccessDenied` 是另一层问题：`cli/core/auth.ts` 将用户目标固定为 `buckycli@<user>`，而 verify-hub 的 `resolve_user_auth_target` 通过 `AppAvailabilityResolver::check_user` 检查应用安装记录和可用性；应用缺失或不可用都会被归并成这个错误。安装接口同时承诺接受 `app:buckycli@<user>` 管理员会话，两侧的默认接入路径未闭合。平台开发文档已记录这一现象。当前未取得受保护的实例配置和服务端拒绝日志，不能仅凭该错误进一步断定本机具体是缺少安装记录还是可用性设置问题。建议平台统一 CLI 登录目标与安装授权约定，并补充真实管理员密码登录到安装的集成测试。

### 最新源码复查与上游反馈

2026-12-11 核对用户更新后的 BuckyOS checkout：`2da9d484c045b793d28c092a3cf739a33cc501b0`，与当时远端 `main` 相同。CLI 实现在独立的 WebSDK 仓库，另核对远端 `main`：`fd66e342e99ce7a254428412a5a40fb94860b0e1`。三项问题的相关实现仍存在；对该 WebSDK 提交的原始权限函数执行无凭据验证，结果仍是 `--cli → network: false`、普通远程命令为 `true`。未重建或部署最新整套系统，不将源码复查算作新版端到端运行测试。

| 问题 | 上游记录 | 本轮处理 |
| --- | --- | --- |
| 交互入口没有 Deno 网络权限 | [buckyos/buckyos#831](https://github.com/buckyos/buckyos/issues/831) | 新建，包含最新源码定位和无凭据复现。 |
| 设备会话预检没有报告提交权限限制 | [buckyos/buckyos#832](https://github.com/buckyos/buckyos/issues/832) | 新建，区分包就绪与调用者可提交，保留现有授权边界。 |
| 密码登录目标导致 AppAccessDenied | [buckyos/buckyos#813 的补充记录](https://github.com/buckyos/buckyos/issues/813#issuecomment-7617581408) | 已有开放 issue；补充 Linux OOD 复现、最新源码核对和 Control Panel sudo 部署成功。 |

#813 已有维护者提出的待实施方案：密码登录使用 Control Panel 目标，用户私钥登录使用系统 CLI 目标，安装提交按对应会话执行 sudo 检查。该讨论是修复方案，尚不能当作上述提交已实现的行为。

## 应用会话验收

从系统应用列表打开 Binder，正常登录；右上分区栏应显示 `BUCKYOS`。先创建名为“Binder OOD 验证”的笔记本，再记录文字、图片、布局，等待“已同步”。使用另一个独立浏览器档案登录并读回，是区分真实原生存储与浏览器本机缓存的关键一步。

自动化入口为 `npm run test:zone`。它要求已安装应用的实际 HTTPS 地址，以及测试账号通过正常登录取得的 Playwright storage state 文件。状态文件不能含 IndexedDB；测试不扫描现有浏览器档案、不读取设备私钥、不采用系统会话代替应用会话。

在有图形界面的测试机器上，可先用 Playwright 的 `codegen --save-storage` 登录实际应用并关闭浏览器，保存登录状态；状态文件应保存在仅自己可读的位置。随后执行：

```sh
BINDER_ZONE_URL='https://实际的Binder应用入口/' \
BINDER_ZONE_AUTH_FILE='/绝对路径/binder-test-login.json' \
npm run test:zone
```

用例会验证应用会话的 AppId、用户主体与非 sudo 状态，新建带唯一时间标记的测试笔记本，保存富文本、图片和布局，再在无笔记缓存的浏览器环境中读写，并验证已打开页面的离线编辑及重连。测试笔记本保留供人工检查，现有笔记不作为测试编辑目标。默认关闭 trace、截图、视频，避免认证材料和已有内容进入测试附件。

此用例尚未在真实 Zone 执行；测试文件存在和用例可列出均不算通过。首次离线冷启动、非管理员账号隔离、同页冲突、系统窗口关闭、升级及卸载保留仍需后续单独验收。

## HomeStation 发布验收

当前源码与开发包增加 `share-drafts` 临时桶，笔记格式无需迁移。执行 `node scripts/deploy-ood.mjs` 升级后，关闭旧 Binder 窗口并重新从系统桌面打开；工具栏应出现“发布”。

1. 建立独立测试页，包含中文、列表、多段文字和图片，等待“已同步”。点击“发布”，检查预览完整、文字高度正确、没有编辑手柄；长页检查每张分片。
2. 点击“准备发布到 HomeStation”，验证普通 Binder 应用会话能够上传自己的临时桶，并通过 `object.register { objId }` 登记。若失败，保留界面错误、请求名称和错误码，不提供登录令牌。
3. 点击“打开 HomeStation 编辑器”，验证图片与说明正确预填；分别检查桌面内嵌入口和独立浏览器入口。浏览器拦截时按提示允许新窗口或改从桌面打开。
4. 用户在 HomeStation 选择受众并确认发布，再从自己的主页打开帖子；以对应访客身份验证图片读取和受众限制。仅打开编辑器不能算发布成功。
5. 在 Binder 打开“页面历史 → 查看发布记录”。检查初始记录为“待核对”，展开原页和快照 ID。点击“核对主页帖子”，确认普通应用会话可以调用 `published.list`。核对内容后点击“关联此帖”，检查显示的 `cyfeed` ID 和地址。
6. 修改原页并刷新窗口，确认原页版本 ID 和已关联帖子 ID 保持发布时的值。在另一独立浏览器登录读回。撤回测试帖子后，原有受众应无法再读取，Binder 中的历史关联应保留。

自动化 `npm run test:homestation` 仅运行隔离服务实验，使用临时测试身份，已证明发布后删除临时绑定不影响图片读取。它没有替代以上真实会话验收，也不会在用户主页创建帖子。普通 Binder 应用身份跨服务登记的失败若确由平台权限／接口造成，应先记录平台缺口，再讨论适配，不改用管理员会话代替应用会话。
