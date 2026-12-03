# Mihomo

自用的 mihomo 内核代理管理模块，提供本机 WebUI、TProxy 分流、规则/广告过滤、订阅管理和内核更新。

## 基本信息

- 模块 ID：`mihomo`
- 版本：`0.1`
- 作者：`easleyclaymore`
- 面板端口：`8080`
- 运行目录：`/data/adb/mihomo`
- 模块目录：`/data/adb/modules/mihomo`

## 功能

- WebUI 面板：默认打开原生“导航”页，提供“状态 / 代理 / 菜单 / 配置 / 工具”等页面
- 网络代理：mihomo 内核、TProxy 分流和代理组管理
- 规则与过滤：域名/地址规则、广告过滤和自定义补充规则
- 订阅管理：订阅更新、节点切换和延迟测试
- 内核管理：官方 Mihomo 内核下载、更新和导入
- 原生导航页：站点入口、时钟、搜索和服务入口

## 安装

1. 将 `mihomo/` 目录作为模块根目录打包成 KernelSU 模块 ZIP。
2. 在 KernelSU 管理器中安装该 ZIP。
3. 启动模块后访问 `http://127.0.0.1:8080/`。

> 打包时不要包含 `run/`、`data/cache.db`、`data/proxies/*.yaml` 等运行期文件；这些内容由模块在设备上自动生成。

## 目录说明

```text
mihomo/
├── module.prop          # 模块元数据
├── action.sh            # 管理器“运行”按钮
├── service.sh           # 开机启动
├── post-fs-data.sh      # 早期启动准备
├── uninstall.sh         # 卸载清理
├── scripts/
│   ├── mihomo.sh        # 主控制脚本
│   ├── purge.sh         # 清理脚本
│   └── app-info.dex     # 应用信息组件
├── data/
│   ├── config.yaml      # 默认配置
│   ├── rules/           # 规则集
│   └── proxies/         # 用户代理节点（运行时生成）
└── webroot/
    ├── index.html       # 管理器跳转页
    └── ui/              # WebUI 静态资源
```

## 说明

- 模块内置配置不包含订阅链接、账号或密钥。
- 使用前请确认设备环境、内核和网络条件兼容。
- 修改代理、TProxy、DNS 和防火墙规则前请先备份。
