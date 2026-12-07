import type PMPlugin from '#main'
import type { Project, StatusConfig, FlatTask, Task } from '@ganttra/core'
import type { ProjectScope } from '#store'
import type { GanttCanvas, LabelSource } from '@ganttra/ui'
import type { DragState } from './GanttDragHandler'
import type { LinkState } from './GanttLinkHandler'

export { renderGridLines, renderTodayLine, renderTimelineHeader } from '@ganttra/ui'
export { renderTaskBar, renderMilestoneLabels, renderDependencyArrows } from './GanttTaskBarRenderer'

/** The drawing surfaces plus everything the interactive layer needs to edit through them. */
export interface RendererContext extends GanttCanvas {
  plugin: PMPlugin
  scope: ProjectScope
  /** Resolved once per render pass. */
  statuses: StatusConfig[]
  /** The timeline label fields past the title, in order. */
  labelFields: string[]
  labelSource: LabelSource
  flatTasks: FlatTask[]
  criticalIds: ReadonlySet<string>
  selectedTaskId: string | null
  drag: DragState
  link: LinkState
  onSelectTask: (project: Project, task: Task) => void
  onRefresh: () => Promise<void>
  cleanupFns: (() => void)[]
}
