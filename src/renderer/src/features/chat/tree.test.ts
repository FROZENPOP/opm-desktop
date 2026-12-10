import { describe, expect, it } from 'vitest'
import type { TreeNode } from './api'
import { treeRows } from './tree'

const node = (id: string, parentId: string | null, role: string, content: unknown, children: TreeNode[] = []): TreeNode => ({
  entry: { type: 'message', id, parentId, timestamp: '2026-12-09T10:00:00.000Z', message: { role, content } },
  children
})

describe('treeRows', () => {
  it('keeps a chain at one depth, indents each branch, skips tool results and tool-only turns, marks the leaf', () => {
    const tree = [
      node('u1', null, 'user', 'hello\nsecond line', [
        node('a1', 'u1', 'assistant', [{ type: 'toolCall' }], [
          node('t1', 'a1', 'toolResult', 'ok', [
            node('a2', 't1', 'assistant', [{ type: 'text', text: 'done' }], [
              node('u2', 'a2', 'user', 'left', [node('a3', 'u2', 'assistant', [{ type: 'text', text: 'L' }])]),
              node('u3', 'a2', 'user', 'right')
            ])
          ])
        ])
      ])
    ]
    const rows = treeRows(tree, 'a3')
    expect(rows.map((r) => [r.text, r.depth, r.onBranch, r.current])).toEqual([
      ['hello', 0, true, false],
      ['done', 0, true, false],
      ['left', 1, true, false],
      ['L', 1, true, true],
      ['right', 1, false, false]
    ])
  })

  it('the current point is the nearest shown entry above a hidden leaf', () => {
    const tree = [node('u1', null, 'user', 'q', [node('a1', 'u1', 'assistant', [{ type: 'toolCall' }])])]
    expect(treeRows(tree, 'a1').map((r) => r.current)).toEqual([true])
  })
})
