# Alin Notes

阿林笔记的 KernelSU C 后端模块，配合现有的 Web UI 使用。

## 基本信息

- 模块 ID：`alinotes`
- 版本：`1.0.0`
- 作者：`Alin`
- 默认端口：`8100`
- 数据目录：`/storage/emulated/0/htdocs/阿林笔记`
- 运行目录：`/data/adb/alinotes`

## 功能

- 提供阿林笔记的 C 后端服务
- 保持现有 Web UI 与登录页
- 默认监听 `:8100`
- 支持模块管理器中的启动、停止和状态查看

## 安装

将 `alinotes/` 目录作为模块根目录打包为 KernelSU 模块 ZIP，通过 KernelSU 管理器安装即可。

> 需要设备已经准备好阿林笔记的数据目录，或在使用前创建该目录。
