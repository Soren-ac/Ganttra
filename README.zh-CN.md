<img src="assets/ganttra-logo.svg" alt="Ganttra 徽标" width="112">

# Ganttra

Ganttra 是 Obsidian 的甘特图项目规划插件。项目和任务以 Markdown 笔记保存在你的库中，并集中显示在甘特时间线上。

[English](README.md)

## 功能

- 在甘特时间线上规划任务、里程碑和依赖关系。
- 查看关键路径，直接调整任务日期，并在时间线旁编辑任务详情。
- 在任务详情中关联已有的库内笔记，或直接创建相关文档。
- 使用子任务、状态、优先级、负责人和自定义字段组织工作。
- 将项目视图导出为独立的 HTML 文件。

## 安装

Ganttra 需要 Obsidian 1.13 或更新版本。从 [GitHub 最新版本](https://github.com/Soren-ac/Ganttra/releases/latest)下载 `main.js`、`manifest.json` 和 `styles.css`，放入 `<vault>/.obsidian/plugins/ganttra/`。重新加载 Obsidian，在 **设置 → 第三方插件** 中启用 **Ganttra**，然后点击左侧栏的晶体图标。

### 从源码构建

从源码构建需要 Node.js 24 或更新版本以及 pnpm。

```sh
pnpm install --frozen-lockfile
pnpm build
```

构建完成后，用上面的步骤安装生成的三个插件文件。

## 文档

- [本地 API 和 MCP](docs/api.md)用于桌面端集成。
- [TaskNotes 集成](docs/tasknotes.md)介绍如何导入和编辑任务。
- [更新日志](CHANGELOG.md)列出各版本的变化。

Ganttra 采用 [MIT 许可证](LICENSE)。
