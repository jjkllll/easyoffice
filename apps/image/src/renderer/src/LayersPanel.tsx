/**
 * The layers panel: the document's stack, top row first, with the operations a
 * person expects from an image editor. Every action is a pure tree operation from
 * `layers.ts`; this component only draws the list and says what was asked for.
 */
import { useState } from 'react'
import { BLEND_MODES, type BlendMode, type LayerNode, type RasterLayer } from './layers'

export interface LayersPanelProps {
  layers: readonly LayerNode[]
  activeId: string | null
  /** the active layer's live picture, for its thumbnail */
  activeSource: CanvasImageSource | null
  onSelect(id: string): void
  onPatch(id: string, patch: Partial<RasterLayer>): void
  onAdd(): void
  onAddGroup(): void
  onDuplicate(): void
  onDelete(): void
  onMergeDown(): void
  onMergeVisible(): void
  onFlatten(): void
  onUp(): void
  onDown(): void
  onMoveIntoGroup(id: string): void
  onMoveOutOfGroup(id: string): void
  /** mask: add or drop on the active layer */
  onToggleMask(): void
  /** collapse/expand a group row */
  onToggleCollapsed(id: string): void
  /** rename a row */
  onRename(id: string, name: string): void
}

/** Display order is top-first; the model stores bottom-first. */
function displayRows(nodes: readonly LayerNode[], depth = 0): Array<{ node: LayerNode; depth: number }> {
  const rows: Array<{ node: LayerNode; depth: number }> = []
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!
    rows.push({ node, depth })
    if (node.kind === 'group' && !node.collapsed) rows.push(...displayRows(node.children, depth + 1))
  }
  return rows
}

function Thumb({
  node,
  liveSource,
}: {
  node: LayerNode
  liveSource: CanvasImageSource | null
}): React.JSX.Element {
  const source = node.kind === 'raster' ? (liveSource ?? node.source) : null
  return (
    <span className="image-layer-thumb" aria-hidden="true">
      {source ? <ThumbCanvas source={source} /> : <span className="image-layer-thumb-group" />}
    </span>
  )
}

/** A tiny redraw of one picture into a 40×40 box; cheap and keeps the panel honest. */
function ThumbCanvas({ source }: { source: CanvasImageSource }): React.JSX.Element {
  return (
    <canvas
      className="image-layer-thumb-canvas"
      ref={(element) => {
        if (!element) return
        const ctx = element.getContext('2d')
        if (!ctx) return
        const box = 40
        element.width = box
        element.height = box
        const width = (source as HTMLCanvasElement).width || box
        const height = (source as HTMLCanvasElement).height || box
        const scale = Math.min(box / width, box / height)
        const w = Math.max(1, Math.round(width * scale))
        const h = Math.max(1, Math.round(height * scale))
        ctx.clearRect(0, 0, box, box)
        ctx.drawImage(source, Math.round((box - w) / 2), Math.round((box - h) / 2), w, h)
      }}
    />
  )
}

export function LayersPanel({
  layers,
  activeId,
  activeSource,
  onSelect,
  onPatch,
  onAdd,
  onAddGroup,
  onDuplicate,
  onDelete,
  onMergeDown,
  onMergeVisible,
  onFlatten,
  onUp,
  onDown,
  onMoveIntoGroup,
  onMoveOutOfGroup,
  onToggleMask,
  onToggleCollapsed,
  onRename,
}: LayersPanelProps): React.JSX.Element {
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null)
  const rows = displayRows(layers)
  const active = rows.find((row) => row.node.id === activeId)?.node ?? null
  const locked = active?.locked !== undefined && active.locked !== 'none'
  return (
    <div className="image-layers">
      <div className="image-layers-head">
        <label>
          <span>不透明度</span>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round((active?.opacity ?? 1) * 100)}
            aria-label="图层不透明度"
            disabled={!active}
            onChange={(event) => active && onPatch(active.id, { opacity: Number(event.target.value) / 100 })}
          />
          <em>{Math.round((active?.opacity ?? 1) * 100)}%</em>
        </label>
        <label>
          <span>混合</span>
          <select
            value={active?.blend ?? 'normal'}
            aria-label="混合模式"
            disabled={!active}
            onChange={(event) => active && onPatch(active.id, { blend: event.target.value as BlendMode })}
          >
            {BLEND_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {BLEND_LABELS[mode]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ol className="image-layer-list">
        {rows.map(({ node, depth }) => {
          const isActive = node.id === activeId
          return (
            <li
              key={node.id}
              className={`image-layer-row${isActive ? ' on' : ''}${node.visible ? '' : ' off'}`}
              style={{ paddingLeft: 6 + depth * 14 }}
              onClick={() => onSelect(node.id)}
            >
              <button
                type="button"
                className="image-layer-eye"
                aria-label={node.visible ? '隐藏图层' : '显示图层'}
                onClick={(event) => {
                  event.stopPropagation()
                  onPatch(node.id, { visible: !node.visible })
                }}
              >
                {node.visible ? '👁' : '–'}
              </button>
              {node.kind === 'group' ? (
                <button
                  type="button"
                  className="image-layer-eye"
                  aria-label={node.collapsed ? '展开组' : '折叠组'}
                  onClick={(event) => {
                    event.stopPropagation()
                    onToggleCollapsed(node.id)
                  }}
                >
                  {node.collapsed ? '▸' : '▾'}
                </button>
              ) : null}
              <Thumb node={node} liveSource={isActive ? activeSource : null} />
              {isActive &&
                node.kind === 'raster' &&
                node.mask &&
                !node.mask.enabled && <span className="image-layer-tag">蒙版关</span>}
              {renaming?.id === node.id ? (
                <input
                  className="image-layer-rename"
                  autoFocus
                  value={renaming.value}
                  aria-label="图层名称"
                  onChange={(event) => setRenaming({ id: node.id, value: event.target.value })}
                  onBlur={() => {
                    onRename(node.id, renaming.value.trim() || node.name)
                    setRenaming(null)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      onRename(node.id, renaming.value.trim() || node.name)
                      setRenaming(null)
                    }
                    if (event.key === 'Escape') setRenaming(null)
                  }}
                />) : (
                <span
                  className="image-layer-name"
                  onDoubleClick={() => setRenaming({ id: node.id, value: node.name })}
                >
                  {node.name}
                </span>
              )}
              {node.kind === 'group' && <span className="image-layer-tag">组</span>}
              {isActive && node.kind === 'raster' && node.mask ? (
                <button
                  type="button"
                  className={`image-layer-eye${node.mask.enabled ? '' : ' off'}`}
                  title={node.mask.enabled ? '停用蒙版' : '启用蒙版'}
                  aria-label={node.mask.enabled ? '停用蒙版' : '启用蒙版'}
                  onClick={(event) => {
                    event.stopPropagation()
                    onPatch(node.id, { mask: { ...node.mask!, enabled: !node.mask!.enabled } })
                  }}
                >
                  蒙
                </button>
              ) : null}
              <button
                type="button"
                className={`image-layer-lock${locked && isActive ? ' on' : ''}`}
                aria-label={node.locked === 'none' ? '锁定图层' : '解锁图层'}
                onClick={(event) => {
                  event.stopPropagation()
                  onPatch(node.id, { locked: node.locked === 'none' ? 'all' : 'none' })
                }}
              >
                {node.locked === 'none' ? '🔓' : '🔒'}
              </button>
            </li>
          )
        })}
      </ol>
      <div className="image-layers-foot">
        <button type="button" onClick={onAdd} title="新建图层">
          ＋
        </button>
        <button type="button" onClick={onAddGroup} title="新建图层组">
          组
        </button>
        <button type="button" onClick={onDuplicate} title="复制图层" disabled={!active}>
          复制
        </button>
        <button type="button" onClick={onDelete} title="删除图层" disabled={!active}>
          删除
        </button>
        <button
          type="button"
          onClick={onToggleMask}
          title={active?.kind === 'raster' && active.mask ? '删除蒙版' : '添加蒙版'}
          disabled={!active || active.kind !== 'raster'}
        >
          蒙版
        </button>
        <button type="button" onClick={onMergeDown} title="向下合并" disabled={!active}>
          合并
        </button>
        <button type="button" onClick={onMergeVisible} title="合并可见图层">
          合理
        </button>
        <button type="button" onClick={onFlatten} title="拼合图像（含隐藏层）">
          拼合
        </button>
        <button type="button" onClick={onUp} title="上移" disabled={!active}>
          ↑
        </button>
        <button type="button" onClick={onDown} title="下移" disabled={!active}>
          ↓
        </button>
        <button
          type="button"
          onClick={() => active && onMoveIntoGroup(active.id)}
          title="移入组"
          disabled={!active || layers.every((node) => node.kind !== 'group')}
        >
          入组
        </button>
        <button
          type="button"
          onClick={() => active && onMoveOutOfGroup(active.id)}
          title="移出组"
          disabled={!active}
        >
          出组
        </button>
      </div>
    </div>
  )
}

const BLEND_LABELS: Record<BlendMode, string> = {
  normal: '正常',
  multiply: '正片叠底',
  screen: '滤色',
  overlay: '叠加',
  darken: '变暗',
  lighten: '变亮',
  add: '相加',
  difference: '差值',
}
