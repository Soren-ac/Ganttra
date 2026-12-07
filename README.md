<img src="assets/ganttra-logo.svg" alt="Ganttra logo" width="112">

# Ganttra

Gantt project planning for Obsidian. Ganttra stores projects and tasks as Markdown notes and brings them together in a timeline inside your vault.

[简体中文](README.zh-CN.md)

## What you can do

- Plan tasks, milestones, and dependencies on a Gantt timeline.
- Inspect the critical path, adjust dates on the timeline, and edit task details in place.
- Link existing vault notes to a task or create related documents from the task inspector.
- Organize work with subtasks, statuses, priorities, assignees, and custom fields.
- Export a project view as a standalone HTML file.

## Install

Ganttra requires Obsidian 1.13 or later. Download `main.js`, `manifest.json`, and `styles.css` from the [latest GitHub release](https://github.com/Soren-ac/Ganttra/releases/latest) and place the files in `<vault>/.obsidian/plugins/ganttra/`. Reload Obsidian, enable **Ganttra** under **Settings → Community plugins**, and open it from the crystal icon in the ribbon.

### Build from source

Building from source requires Node.js 24 or later and pnpm.

```sh
pnpm install --frozen-lockfile
pnpm build
```

Use the three generated plugin files for the same manual installation.

## Documentation

- [Local API and MCP](docs/api.md) for desktop integrations.
- [TaskNotes integration](docs/tasknotes.md) for importing and editing tasks.
- [Changelog](CHANGELOG.md) for version history.

Ganttra is distributed under the [MIT License](LICENSE).
