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
  // Keep the sparkle, menu and progress panel above the entire composer.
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
  return {
    x: Math.round(Math.max(minX, Math.min(x, maxX))),
    y: Math.round(Math.max(minY, Math.min(y, maxY))),
    width,
    height,
  }
}
