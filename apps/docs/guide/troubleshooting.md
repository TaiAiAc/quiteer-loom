# 按症状排错

## 能看到 Loom 工具，调用却超时

先在同一目录运行 `shadow-check status --project . --json`，再试 `shadow-check bootstrap --project . --strict`。若严格启动失败，用 `shadow-check doctor --project . --json` 看工具链资源和可执行程序是否可达。独立 CLI 压缩包只包含 Rust 客户端；在没有桌面资源的机器上，需要另外提供 daemon。若终端可用而 MCP 超时，核对客户端实际启动的 command、参数和项目绝对路径。

## 桌面有待办，Agent 却说列表为空

1. 在桌面记下顶栏完整目录、记录标题和 T 编号。
2. 在该目录外也能使用 `shadow-check todo --project "<完整目录>" --strict` 读取。若列表一致，接着检查 MCP 配置的项目路径，并让客户端重载后再调用。
3. 记录本机用户、缓存根、是否在另一个 worktree。切新账号、换目录或改缓存根会改变可见数据。相同的 T 编号能出现在不同项目中。

## 刚改了类型，为什么没有新错误

在有问题的文件上运行 `--fresh --strict --json`。若见 `not_covered`，核对项目根、tsconfig 的 include/exclude 和项目引用；若见 `checker_unavailable` 或 `checker_exited`，查看项目诊断页的引擎错误，确认项目依赖与编译器可用。超时代表本轮证据不足，保留文件名、标准错误和状态后再重试。[诊断状态和退出码](./state-machines)

## 飞书已登录仍然拉不到表

先确认客户端当前项目的 `sources` 有对应别名，再运行 `feishu status`。用同一账号直接在飞书中打开表格，检查表格及目标数据表的权限。若原问题是「拿到旧需求」，记录远端一条已知修改，重新拉取后核对该字段和本轮版本。登录认证、文档授权和归档时间都可能单独影响结果。

## 构建失败，或 Dev 没有 URL

先确认当前应用在宿主项目原生环境可启动，再读取 `shadow-check dev logs --project .`。Linux 若出现 `bwrap`、namespace 或权限错误，请检查机器是否允许只读隔离；Electron 项目还需要可用显示环境。仅看到 renderer 监听端口时，继续核对窗口标记和探针。不要仅凭端口存在宣布就绪。

## 提交可复现的问题

写明安装包文件名、版本、系统与架构、选中的项目目录、实际命令及退出码。附脱敏后的 stderr、期望值和实际值，例如「修改了 A 文件，但 B 文件的这次检查仍返回上一轮 TS2322」。不要附登录凭据或业务表格原文。[GitHub Issues](https://github.com/TaiAiAc/quiteer-loom/issues)
