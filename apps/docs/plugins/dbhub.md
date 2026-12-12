---
description: 配置 DBHub 只读访问，查询数据库对象名称和类型，不执行任意 SQL。
---

# DBHub 数据库结构

## 场景

核对订单表或字段名时，`dbhub` 只调用 `search_objects` 查询对象元数据。返回字段限于 `name`、`schema`、`table`、`type`，不读取业务行，也不提供任意 SQL 执行入口。

## 依赖

1. 在「插件 → 研发诊断与工具 → DBHub」打开「环境体检」。需要 Node.js 22.5 或更高版本和 `npx`。按体检给出的命令，将 `@bytebase/dbhub@2.1.0` 安装到外置缓存。体检本身不会下载依赖或连接数据库。
2. 打开「配置」，设置 `dbType` 为 `postgres`、`mysql`、`sqlite` 或 `sqlserver`，填写匹配的 `dsn` 并保存。远程库使用只读账号，SQLite 填已有文件的绝对路径，例如 `sqlite:///var/lib/example.db`。
3. 启用插件。用 CLI 保存连接串时，把安全输入通过标准输入传给 `shadow-check plugin config set dbhub --key dsn --stdin --json`，避免连接串进入命令历史。

## 一步验证

在项目根目录查询表名。远程库会连接配置的服务，本地 SQLite 无需联网。

```sh
shadow-check plugin dbhub schema --object-type table --json
```

检查 `results` 中是否有已知表。单次最多返回 100 项，`truncated` 为 `true` 时可加 `--pattern "order%"` 缩小范围。MCP 工具 `dbhub_schema` 使用 `objectType` 和 `pattern` 两个参数。

## 常见报错

- **`PLUGIN_CONFIG_INVALID`**　检查数据库类型与连接串协议是否匹配，SQLite 文件是否存在。探查始终以只读模式启动。
- **`PLUGIN_RUNTIME_UNAVAILABLE`**　清理缓存会一并移除 DBHub 运行时。重新体检并按提示安装。
- **`PLUGIN_TIMEOUT`**　检查目标服务与网络，再调整 `queryTimeoutMs`。默认 10000 毫秒，可设为 1 至 120000 的整数。
