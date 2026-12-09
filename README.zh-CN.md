<div align="center">

<img src="assets/ganttra-logo.svg" alt="Ganttra" width="116" />

# Ganttra

**为 Obsidian 打造的甘特图优先项目规划工作台，所有数据原生存为纯 Markdown 笔记。**

[English](README.md) | 简体中文

</div>

Ganttra 将你的 Obsidian 仓库升级为流畅现代的甘特图工作台，同时保持项目、任务、前置依赖与关联文档全部以纯文本 Markdown 存储在本地库中。

## 核心亮点

- **甘特图优先交互**：直接拖拽任务条排期、拉伸首尾改工期、条内微调进度、圆点拉线建依赖、关键路径高亮，拖动父任务条时联动整棵子任务树同步平移。
- **丝滑画布导航**：按住 `Space + 拖拽`（或鼠标中键）自由拖动画布；`Ctrl/Cmd + 滚轮` 零闪烁连续自适应缩放（`日 ↔ 周 ↔ 月 ↔ 季`）；底栏一键 **适配全貌**。
- **拖拽直接变子任务**：在左侧任务栏将任意任务拖到另一个任务中间，松手即变为其子任务；拖到上下边缘或表头可调整顺序或移回顶层。
- **任务强关联文档**：在右侧毛玻璃抽屉中按最近修改时间倒序展示关联文档，支持悬浮预览、一键打开、回车在 `_docs/` 新建并关联、关联已有笔记，以及命令「将当前笔记关联到任务」。
- **笔记内嵌甘特图（` ```ganttra `）**：在任意日记、MOC 或周报笔记中用代码块实时嵌入并点击跳转任务。
- **多维筛选与多格式导出**：顶栏可点击逾期胶囊、多维筛选浮层（负责人 / 优先级 / 标签 / 仅看里程碑）、导出高清 **PNG** 图片、一键复制 **Markdown** 进度摘要及独立 HTML 导出。
- **原生中英双语 & 示例项目**：完整支持简体中文与英文界面，空工作区支持一键生成示例项目快速体验。

## 安装

需要 **Obsidian 1.13** 或更新版本。

1. 从 [GitHub Releases](https://github.com/Soren-ac/Ganttra/releases/latest) 下载 `main.js`、`manifest.json` 和 `styles.css`，放入 `<vault>/.obsidian/plugins/ganttra/`。
2. 重载 Obsidian，在 **设置 → 第三方插件** 中启用 **Ganttra**。
3. 点击左侧功能栏中的黑曜石晶体甘特图标，或运行命令 **Ganttra：创建示例项目**。

### 从源码构建

需要 Node.js 24+ 与 pnpm：

```sh
pnpm install --frozen-lockfile
pnpm build
```

## 文档

- [本地 HTTP 与 MCP 接口](docs/api.md)
- [TaskNotes 集成说明](docs/tasknotes.md)
- [更新日志](CHANGELOG.md)

Ganttra 采用 [MIT 许可证](LICENSE)。
