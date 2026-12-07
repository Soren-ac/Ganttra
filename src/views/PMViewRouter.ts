import { TFile, type ViewState, type WorkspaceLeaf } from 'obsidian'
import type PMPlugin from '#main'
import type { ScopeSpec } from '#store'
import { PM_PROJECT_VIEW_TYPE } from './ProjectView'

export class PMViewRouter {
  constructor(private plugin: PMPlugin) {}

  /** Pass a leaf to navigate within it instead of opening a tab. */
  private async open(type: string, state: Record<string, unknown>, leaf?: WorkspaceLeaf): Promise<void> {
    const ws = this.plugin.app.workspace
    const target = leaf ?? ws.getLeaf('tab')
    await target.setViewState({ type, state })
    if (!leaf) await ws.revealLeaf(target)
  }

  /** Opens Gantt Studio directly on the first active project, or the whole vault if none. */
  async openStudio(leaf?: WorkspaceLeaf): Promise<void> {
    const refs = this.plugin.index.projectRefs()
    if (refs.length) {
      await this.openScope({ kind: 'project', path: refs[0].path }, leaf)
    } else {
      await this.openScope({ kind: 'vault' }, leaf)
    }
  }

  async openProject(file: TFile): Promise<void> {
    await this.openScope({ kind: 'project', path: file.path })
  }

  async openScope(scope: ScopeSpec, leaf?: WorkspaceLeaf): Promise<void> {
    await this.open(PM_PROJECT_VIEW_TYPE, { scope }, leaf)
  }

  /** Opens Gantt Studio focused on a specific task in the slide-over inspector drawer. */
  async openTaskInStudio(projectPath: string, taskId: string, leaf?: WorkspaceLeaf): Promise<void> {
    await this.open(PM_PROJECT_VIEW_TYPE, { scope: { kind: 'project', path: projectPath }, focusTaskId: taskId }, leaf)
  }

  /** Every project link lands straight in Gantt Studio. */
  projectLinkViewState(path: string): ViewState {
    return { type: PM_PROJECT_VIEW_TYPE, state: { scope: { kind: 'project', path } } }
  }

  async openProjectLink(path: string, leaf?: WorkspaceLeaf): Promise<void> {
    const { type, state } = this.projectLinkViewState(path)
    await this.open(type, state ?? {}, leaf)
  }

  async openProjectEdit(path: string, leaf?: WorkspaceLeaf): Promise<void> {
    await this.open(PM_PROJECT_VIEW_TYPE, { scope: { kind: 'project', path }, openProjectSettings: true }, leaf)
  }

  async openProjectByPath(path: string): Promise<void> {
    const file = this.plugin.app.vault.getAbstractFileByPath(path)
    if (file instanceof TFile) await this.openProject(file)
  }
}
