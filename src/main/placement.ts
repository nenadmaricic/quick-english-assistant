import type { Anchor } from '../shared'
type Rect = Pick<Anchor, 'x' | 'y' | 'width' | 'height'>

function fit(area: Rect, x: number, y: number, width: number, height: number) {
  return {
    x: Math.round(Math.max(area.x + 4, Math.min(x, area.x + area.width - width - 4))),
    y: Math.round(Math.max(area.y + 4, Math.min(y, area.y + area.height - height - 4))),
    width,
    height,
  }
}

// Both toolbar sizes grow up and left from the original window-only position.
export function toolbarPlacement(anchor: Anchor, area: Rect, width: number, height: number) {
  const corner = anchor.corner
  if (!corner || !Number.isFinite(corner.x) || !Number.isFinite(corner.y))
    return placement(anchor, area, width, height)
  return fit(area, corner.x - width - 14, corner.y - height - 56, width, height)
}

// Keep the selection readable and put the controls on the same display, even
// when the display is to the left of or above the primary one.
export function placement(anchor: Anchor, area: Rect, width: number, height: number) {
  const minY = area.y + 4,
    maxY = area.y + area.height - height - 4
  const right = anchor.x + anchor.width
  const bottom = anchor.y + anchor.height
  // Keep the editor and progress panel above the entire composer.
  // Leave room for the formatting row, which may sit outside the text field.
  const commands = 52
  let x = right - width,
    y = anchor.y - height - commands
  if (anchor.fallback || anchor.height > area.height / 2) {
    // An opaque WebView gives us only the window. Keep its bottom strip
    // free for the draft, attachments, formatting and send controls.
    x = right - width - 14
    y = Math.max(anchor.y + 8, bottom - height - 160)
  } else if (y < minY) {
    if (anchor.y - height - 6 >= minY) y = minY
    else if (bottom + commands <= maxY) y = bottom + commands
    else if (bottom + 6 <= maxY) y = maxY
    else {
      x = right + width + 6 <= area.x + area.width ? right + 6 : anchor.x - width - 6
      y = anchor.y
    }
  }
  return fit(area, x, y, width, height)
}
