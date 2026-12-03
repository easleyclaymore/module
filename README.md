# KernelSU Modules

这是一个个人自用的 KernelSU 模块仓库，用来整理和分享自己维护的模块。

目前包含以下模块：

- [Mihomo](./mihomo/)：基于 mihomo 内核的网络代理管理模块
- [Alin Notes](./alinotes/)：阿林笔记的 KernelSU C 后端模块

后续会陆续加入其他自用模块，因此仓库采用“一个模块一个目录”的结构，根目录只放仓库说明和公共文件。

## 目录结构

```text
.
├── README.md
├── NOTICE
├── mihomo/
│   ├── module.prop
│   ├── action.sh
│   ├── service.sh
│   ├── post-fs-data.sh
│   ├── uninstall.sh
│   ├── scripts/
│   ├── data/
│   └── webroot/
├── alinotes/
│   ├── module.prop
│   ├── bin/
│   ├── ui/
│   └── webroot/
└── .gitignore
```

## 当前模块

### Mihomo

- 模块 ID：`mihomo`
- 当前版本：`0.1`
- 模块类型：KernelSU 模块
- 主要功能：WebUI 面板、TProxy 分流、规则与广告过滤、订阅管理、内核更新

详见 [mihomo/README.md](./mihomo/README.md)。

### Alin Notes

- 模块 ID：`alinotes`
- 当前版本：`1.0.0`
- 模块类型：KernelSU 模块
- 主要功能：阿林笔记 C 后端、Web UI、默认端口 `8100`

详见 [alinotes/README.md](./alinotes/README.md)。

## 发布的版本

- [Mihomo 0.1](https://github.com/easleyclaymore/module/releases/tag/mihomo-v0.1)
- [Alin Notes 1.0.0](https://github.com/easleyclaymore/module/releases/tag/alinotes-v1.0.0)
- 本机其他已安装模块的备份版本见 [Releases](https://github.com/easleyclaymore/module/releases)

> 第三方模块的 Release 只是本机已安装版本的原样备份，版权归各原作者所有；请优先使用上游官方发布。

## 说明

- 本仓库内容主要供本人自用，按现状提供，不保证适用于所有设备和系统版本。
- 涉及网络代理、iptables/TProxy、内核和模块目录操作，安装前请自行做好备份。
- 第三方组件（AriaNg、js-yaml、mihomo 等）保留各自原始版权和许可证。
- 本仓库未附带任何订阅链接、账号、密钥或个人配置。

## 后续计划

后续新增的 KernelSU 模块会继续放在独立目录中，例如：

```text
mihomo/
alinotes/
other-module/
```

具体以实际目录为准。
