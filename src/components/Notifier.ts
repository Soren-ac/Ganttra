import { Notice } from 'obsidian'
import type PMPlugin from '#main'
import { Temporal, today, parsePlainDate, t, tn } from '@ganttra/core'

const CHECK_INTERVAL_MS = 60 * 60 * 1000

export class Notifier {
  private intervalId: number | null = null
  private notifiedIds = new Set<string>()

  constructor(private plugin: PMPlugin) {}

  /** The first sweep runs once the index is built; this only schedules the later ones. */
  start(): void {
    this.intervalId = window.setInterval(() => {
      this.check()
    }, CHECK_INTERVAL_MS)
    this.plugin.registerInterval(this.intervalId)
  }

  stop(): void {
    if (this.intervalId !== null) {
      window.clearInterval(this.intervalId)
      this.intervalId = null
    }
  }

  /** Reads due dates from the index, so an hourly sweep loads nothing and fires at most one summary notice. */
  check(): void {
    if (!this.plugin.settings.notificationsEnabled) return

    const leadDays = this.plugin.settings.notificationLeadDays
    const now = today()
    const threshold = now.add({ days: leadDays })

    let overdueCount = 0
    let dueSoonCount = 0

    for (const project of this.plugin.index.projectRefs()) {
      const complete = this.plugin.index.completeStatuses(project)
      for (const task of this.plugin.index.taskRefs(project.path)) {
        const due = parsePlainDate(task.due)
        if (!due) continue
        if (task.archived || complete.has(task.status)) continue

        const cmpToToday = Temporal.PlainDate.compare(due, now)
        const isOverdue = cmpToToday < 0
        const isDueSoon = cmpToToday >= 0 && Temporal.PlainDate.compare(due, threshold) <= 0
        const notifKey = `${task.id}-${task.due}`

        if (isOverdue && !this.notifiedIds.has(notifKey + '-overdue')) {
          this.notifiedIds.add(notifKey + '-overdue')
          overdueCount += 1
        } else if (isDueSoon && !this.notifiedIds.has(notifKey + '-soon')) {
          this.notifiedIds.add(notifKey + '-soon')
          dueSoonCount += 1
        }
      }
    }

    if (overdueCount === 0 && dueSoonCount === 0) return

    const msg =
      overdueCount > 0 && dueSoonCount > 0
        ? t('notify.summaryBoth', { overdue: overdueCount, dueSoon: dueSoonCount })
        : overdueCount > 0
          ? tn('notify.summaryOverdue', overdueCount)
          : tn('notify.summaryDueSoon', dueSoonCount)

    const frag = createFragment((f) => {
      const link = f.createSpan({ cls: 'pm-notify-link', text: msg })
      link.addEventListener('click', () => {
        void this.plugin.router.openStudio()
      })
    })
    new Notice(frag, 8000)
  }
}
