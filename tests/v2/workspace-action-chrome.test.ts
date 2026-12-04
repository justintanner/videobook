import { describe, expect, it } from 'vitest'
import type { ActionGroup, ActionTarget, WorkspaceAction } from '../../server/src/workspace-action-contract'
import { workspaceActionAddress, workspaceActionTag, workspaceActionTone } from '../../src/videobook/workspace-action-chrome'
import type { WorkspaceActionContext } from '../../src/videobook/workspace-actions'

function action(group: ActionGroup, tool: string, target: ActionTarget = { kind: 'none' }): WorkspaceAction {
  return {
    id: `tool.${tool}`,
    title: tool,
    description: '',
    group,
    command: `/${tool}`,
    aliases: [],
    keywords: [],
    scope: 'book',
    target,
    handler: { kind: 'tool', tool },
    inputSchema: { type: 'object', properties: { asset_id: { type: 'string' }, asset_ids: { type: 'array', items: { type: 'string' } } } },
    surfaces: ['launcher'],
    focus: 'composer',
    confirmation: 'none',
    interaction: 'preview',
  }
}

const context: WorkspaceActionContext = {
  bookId: 'book-1',
  notebookId: 'notebook-1',
  choices: {
    asset_id: [
      { value: 'image-1', label: '@a2 · Still', detail: 'image', address: '@a2' },
      { value: 'video-1', label: 'Unplaced clip', detail: 'video' },
    ],
  },
}

describe('workspace action sheet chrome', () => {
  it('tints the badge by the medium the action works on', () => {
    expect(workspaceActionTone(action('Video', 'trim_video'))).toBe('video')
    expect(workspaceActionTone(action('Images', 'invert_image'))).toBe('image')
    expect(workspaceActionTone(action('Audio', 'isolate_vocals'))).toBe('audio')
    expect(workspaceActionTone(action('Publishing', 'list_posts'))).toBe('post')
    expect(workspaceActionTone(action('Generation', 'generate_image'))).toBe('image')
    expect(workspaceActionTone({ ...action('Generation', 'rewrite_prompt'), generation: { provider: 'fal', operation: 'generate', mediaType: 'video' } })).toBe('video')
    expect(workspaceActionTone(action('Media', 'crop_asset'))).toBe('neutral')
    expect(workspaceActionTone(null)).toBe('neutral')
  })

  it('names the group as the kind and never says CHAT', () => {
    expect(workspaceActionTag(action('Media', 'crop_asset'))).toBe('ACTION · MEDIA')
    expect(workspaceActionTag(null)).toBe('ACTION')
  })

  it('shows the grid address of the one chosen target', () => {
    const asset = { kind: 'asset', argument: 'asset_id' } as const
    expect(workspaceActionAddress(action('Media', 'crop_asset', asset), context, { asset_id: 'image-1' })).toBe('@a2')
    expect(workspaceActionAddress(action('Media', 'crop_asset', asset), context, { asset_id: 'video-1' })).toBeNull()
    expect(workspaceActionAddress(action('Media', 'crop_asset', asset), context, {})).toBeNull()
    expect(workspaceActionAddress(action('Media', 'crop_asset', asset), context, null)).toBeNull()
    expect(workspaceActionAddress(action('Media', 'list_assets'), context, { asset_id: 'image-1' })).toBeNull()
    const many = { kind: 'asset', argument: 'asset_ids', multiple: true } as const
    expect(workspaceActionAddress(action('Video', 'video_graphics', many), context, { asset_ids: ['image-1'] })).toBeNull()
  })
})
