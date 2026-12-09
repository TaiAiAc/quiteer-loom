# DBHub Schema 探针

DBHub 是插件协议 v1 的 L2 drawer 插件。插件目录识别 Prisma、Drizzle、TypeORM、SQLAlchemy、SQLite 文件及常见数据库配置。连接类型支持 PostgreSQL、MySQL、SQLite 和 SQL Server。

## 启用和配置

在宿主项目目录执行以下命令。也可以为每条命令传入 --project 指定工作区。

    loom plugin doctor dbhub --json
    loom plugin config set dbhub --key dbType --value postgres --json
    loom plugin config set dbhub --key dsn --stdin --json
    loom plugin enable dbhub --json
    loom plugin schema dbhub --object-type table --pattern 'app_%' --json

doctor 会给出固定版本 @bytebase/dbhub 的安装命令。运行安装命令后，再执行 doctor 检查；doctor 不会安装软件或连接数据库。需要 Node.js 22.5 或更新版本，以及 PATH 上的 npx。配置 DSN 时，把密码管理器或其他安全输入的输出传给标准输入，不要把 DSN 写在命令参数里。

每个工作区的 DBHub 设置保存在 ~/.config/quiteer-loom/secrets/<project-hash>/dbhub.json。CLI 的配置回读会遮蔽 DSN。SQLite 使用现有数据库的绝对路径，例如 sqlite:///C:/data/project.db 或 sqlite:///var/lib/project.db。

当前 main 的桌面插件页仅提供列表。DBHub 已声明 drawer 配置契约，现阶段可通过 CLI 配置，通过 CLI 或配置到同一工作区的 MCP 工具 dbhub_schema 探查。

## 只读和缓存

启动器始终带 --readonly。DBHub 2.x 的 TOML 仅启用 search_objects。探针只返回对象名称、Schema、表名和类型，设置 readonly 为 false 也不会开启执行 SQL 的工具。queryTimeoutMs 默认 10000；超时通过插件运行时记录，熔断可用 loom plugin recover dbhub --json 恢复。

DBHub 运行时和临时 TOML 文件位于外置插件缓存。TOML 只有 DSN 环境变量占位符。缓存清理会一并移除 DBHub 运行时，之后可按 doctor 的命令重新安装。

## 测试

    npx --no-install tsx --test modules/plugins/dbhub/test/dbhub.test.ts

将 LOOM_TEST_DBHUB_RUNTIME 设为临时安装目录（包含 node_modules/@bytebase/dbhub），可同时运行真实 SQLite 集成用例。
