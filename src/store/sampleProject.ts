import { normalizePath } from 'obsidian'
import type PMPlugin from '#main'
import { type Project, addDays, locale, makeTask, sanitizeFileName, t, today } from '@ganttra/core'
import { createTaskDocNote, fileToWikilink, findIgnoringCase } from '#store'

/**
 * Generates a ready-to-explore sample project localized to Chinese or English,
 * complete with a parent task + subtasks, dependencies, milestone, overdue item,
 * and linked project documents inside `_docs/`.
 */
export async function createSampleProject(plugin: PMPlugin): Promise<Project> {
  const isZh = locale().startsWith('zh')
  const baseTitle = isZh ? '星辰版本发布路线图' : 'Aurora Launch Roadmap'
  const rootFolder = plugin.settings.projectsFolder.trim() || ''

  let title = baseTitle
  let idx = 2
  while (
    findIgnoringCase(
      plugin.app,
      normalizePath(`${rootFolder ? `${rootFolder}/` : ''}${sanitizeFileName(title)}/${sanitizeFileName(title)}.md`)
    )
  ) {
    title = `${baseTitle} ${idx}`
    idx += 1
  }

  const anchor = today().toString()
  const project = await plugin.store.createProject(title, rootFolder, {
    icon: 'chart-gantt',
    color: '#6366f1',
    teamMembers: isZh ? ['林浅', '陈默', '苏晚'] : ['Alice Lin', 'Ben Chen', 'Cara Su']
  })

  const t1 = makeTask({
    title: isZh ? '核心架构与界面Tokens统一' : 'Design system & tokens unification',
    status: 'in-progress',
    priority: 'critical',
    start: addDays(anchor, -3),
    due: addDays(anchor, 5),
    progress: 70,
    assignees: isZh ? ['林浅', '苏晚'] : ['Alice Lin', 'Cara Su'],
    tags: isZh ? ['设计工程', '规范'] : ['design', 'tokens']
  })
  await plugin.store.insertTask(project, t1, null)

  const t1Sub1 = makeTask({
    title: isZh ? '暗黑与浅色对比度校验' : 'Light & dark contrast audit',
    type: 'subtask',
    status: 'done',
    priority: 'high',
    start: addDays(anchor, -3),
    due: addDays(anchor, 0),
    progress: 100,
    assignees: isZh ? ['苏晚'] : ['Cara Su']
  })
  await plugin.store.insertTask(project, t1Sub1, t1.id)

  const t1Sub2 = makeTask({
    title: isZh ? '自适应缩放与毛玻璃抽屉打磨' : 'Adaptive zoom & inspector drawer polish',
    type: 'subtask',
    status: 'in-progress',
    priority: 'high',
    start: addDays(anchor, 1),
    due: addDays(anchor, 5),
    progress: 55,
    assignees: isZh ? ['林浅'] : ['Alice Lin'],
    dependencies: [t1Sub1.id]
  })
  await plugin.store.insertTask(project, t1Sub2, t1.id)

  const t2 = makeTask({
    title: isZh ? '前后端数据同步边界修复' : 'Sync conflict & metadata atomicity fix',
    status: 'blocked',
    priority: 'high',
    start: addDays(anchor, -6),
    due: addDays(anchor, -1),
    progress: 35,
    assignees: isZh ? ['陈默'] : ['Ben Chen'],
    tags: isZh ? ['稳定性'] : ['reliability']
  })
  await plugin.store.insertTask(project, t2, null)

  const t3 = makeTask({
    title: isZh ? 'v1.0 正式版发布冻结' : 'v1.0 release freeze milestone',
    type: 'milestone',
    status: 'todo',
    priority: 'critical',
    start: addDays(anchor, 7),
    due: addDays(anchor, 7),
    progress: 0,
    assignees: isZh ? ['林浅'] : ['Alice Lin'],
    dependencies: [t1.id]
  })
  await plugin.store.insertTask(project, t3, null)

  const doc1 = await createTaskDocNote(
    plugin.app,
    project,
    t1,
    isZh ? '视觉层次与色彩Token规范' : 'Surface elevation & token spec',
    anchor
  )
  const doc2 = await createTaskDocNote(
    plugin.app,
    project,
    t2,
    isZh ? '并发写入复现与排查纪要' : 'Concurrency write race investigation',
    anchor
  )

  await plugin.store.updateTask(project, t1.id, {
    docs: [fileToWikilink(plugin.app, doc1, t1.filePath ?? project.filePath)]
  })
  await plugin.store.updateTask(project, t2.id, {
    docs: [fileToWikilink(plugin.app, doc2, t2.filePath ?? project.filePath)]
  })

  plugin.showNotice(t('studio.sampleCreated', { title: project.title }))
  return project
}
