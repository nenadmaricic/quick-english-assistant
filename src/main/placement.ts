import type { Anchor } from '../shared'
type Rect = Omit<Anchor, 'id' | 'fallback'>

// Keep the selection readable and put the controls on the same display, even
// when the display is to the left of or above the primary one.
export function placement(anchor: Anchor, area: Rect, width: number, height: number) {
  const minX = area.x + 4,
    minY = area.y + 4
  const maxX = area.x + area.width - width - 4,
    maxY = area.y + area.height - height - 4
  const right = anchor.x + anchor.width
  const bottom = anchor.y + anchor.height
  let x = right - width + 6,
    y = bottom + 5
  if (anchor.fallback || anchor.height > area.height / 2) {
    x = right - width - 14
    y = bottom - height - 56
  } else if (y > maxY && anchor.y - height - 5 >= minY) {
    y = anchor.y - height - 5
  } else if (y > maxY) {
    x = right + width + 6 <= area.x + area.width ? right + 6 : anchor.x - width - 6
    y = anchor.y
  }
  return {
    x: Math.round(Math.max(minX, Math.min(x, maxX))),
    y: Math.round(Math.max(minY, Math.min(y, maxY))),
    width,
    height,
  }
}
