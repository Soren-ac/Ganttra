<div align="center">

<img src="assets/ganttra-logo.svg" alt="Ganttra" width="116" />

# Ganttra

**A Gantt-first project planning studio for Obsidian, backed by plain Markdown notes.**

English | [简体中文](README.zh-CN.md)

</div>

Ganttra turns your Obsidian vault into an interactive Gantt studio while keeping every project, task, dependency, and related document stored in human-readable Markdown notes.

## Highlights

- **Gantt-first Studio**: Direct bar dragging, edge resizing, on-bar progress scrubbing, dependency link dots, critical path highlighting, and full parent-subtree shifting.
- **Fluid Canvas Navigation**: Hold `Space` + drag (or middle-mouse drag) to pan smoothly; use `Ctrl/Cmd` + mouse wheel for flicker-free adaptive zooming across Day → Week → Month → Quarter scales; click **Fit** to frame the entire project.
- **Drag-to-Nest Subtasks**: Drag any task onto the middle of another task in the left rail to nest it directly as a subtask, or drop above/below or onto the header to reorder and promote.
- **Task-Linked Related Documents**: Create new notes inside `_docs/` or link existing vault notes directly from the slide-over inspector drawer — sorted newest first with native Obsidian hover preview and reverse active-note linking.
- **Embeddable `ganttra` Code Blocks**: Embed live, clickable project timelines inside any Markdown note (`project`, `scale`, `filter`, `height`).
- **Focused Filtering & Reporting**: 1-click overdue badge, multi-facet filter popover (priority, assignee, tag, milestones), PNG snapshot export, Markdown progress summary copy, and standalone HTML export.
- **Built for Bilingual Workflows**: Full English and Simplified Chinese UI (`en` / `zh`), plus a one-click localized sample project generator.

## Install

Requires **Obsidian 1.13** or newer.

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest GitHub release](https://github.com/Soren-ac/Ganttra/releases/latest) into `<vault>/.obsidian/plugins/ganttra/`.
2. Reload Obsidian and enable **Ganttra** under **Settings → Community plugins**.
3. Click the faceted crystal Gantt icon in the left ribbon (or run **Ganttra: Create sample project**).

### Build from source

Requires Node.js 24+ and pnpm:

```sh
pnpm install --frozen-lockfile
pnpm build
```

## Documentation

- [Local HTTP & MCP API](docs/api.md) for desktop agent integration.
- [TaskNotes Integration](docs/tasknotes.md) for importing and syncing notes.
- [Changelog](CHANGELOG.md) for version history.

Ganttra is distributed under the [MIT License](LICENSE).
