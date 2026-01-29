# TODO — Icons + Annotations

- [ ] Define annotation tool palette (pen/highlighter/eraser/laser)
- [ ] Add icon buttons for tools (active + hover states)
- [ ] Implement color picker + thickness slider
- [ ] Implement highlighter (semi-transparent strokes)
- [ ] Implement eraser (destination-out)
- [ ] Implement laser pointer (temporary cursor effect)
- [ ] Add undo/redo per slide (bounded history)
- [ ] Add clear-annotations confirm
- [ ] Keep annotations per slide with stable IDs
- [ ] Serialize annotations for persistence (Konva JSON or custom)
- [ ] Restore annotations when switching slides
- [ ] Optimize stroke rendering (throttle pointer events)
- [ ] Keyboard shortcuts: B/E/H, Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z
- [ ] Ensure annotations export in PDF render
- [ ] Ensure annotations included in JSON export

## Pen / Ink (Comprehensive)
- [x] Add pen presets (3 slots) with color + size saved per tool
- [x] Add recent colors row (last 6 colors)
- [ ] Add pressure-aware pen size if pointerType === "pen" (optional toggle)
- [ ] Add straight-line mode (Shift to lock angle) for pen/highlighter
- [ ] Add arrow mode (line end arrow, double arrow)
- [ ] Add snap-to-angle (0/15/30/45/90) for lines
- [ ] Add smoothing/tapering options (off/low/medium/high)
- [ ] Add line caps + joins settings (round/square)
- [ ] Add dotted/dashed stroke styles
- [ ] Add pen ghost preview (cursor with size)
- [ ] Add ink stabilization (slow movement smoothing)

## Highlighter
- [x] Highlighter presets (3 slots)
- [ ] Opacity slider for highlighter
- [ ] Blend mode options (multiply/overlay/normal)
- [ ] Highlight behind ink toggle (layer ordering)
- [ ] “Underline mode” (straight line, low thickness)

## Eraser
- [x] Eraser size slider (small/medium/large presets)
- [ ] Stroke eraser (remove whole stroke by hit-test)
- [ ] Pixel eraser (freeform destination-out, current)
- [ ] Lasso erase (draw lasso to remove contained strokes)
- [ ] Erase by selection (delete selected strokes)
- [ ] Eraser cursor preview

## Selection & Editing
- [ ] Lasso select strokes (move/delete/duplicate)
- [ ] Multi-select strokes
- [ ] Resize/scale selected strokes
- [ ] Rotate selected strokes
- [ ] Copy/paste selected strokes
- [ ] Align selected strokes (left/center/right/top/middle/bottom)
- [ ] Bring forward/send backward for strokes

## Shapes (Ink-to-Shape)
- [ ] Smart shape detection (line/rect/circle/triangle)
- [ ] Convert strokes to shapes (toggle)
- [ ] Shape fill toggle + color
- [ ] Shape stroke thickness + style

## Ruler / Guides
- [ ] On-canvas ruler tool (rotate with wheel)
- [ ] Grid overlay toggle
- [ ] Snap ink to grid toggle

## Tool UX
- [ ] Tooltips + shortcuts overlay
- [ ] Hold-to-temporary tool (e.g., hold E for eraser)
- [ ] Double-click tool to open advanced settings
- [ ] Per-tool settings memory (restore last used)

## Performance
- [ ] Pointer event throttling (RAF batching)
- [ ] Offscreen canvas for ink caching
- [ ] Chunked stroke rendering for long strokes

## Accessibility
- [ ] Keyboard-only tool switching
- [ ] Aria labels for all tool controls
- [ ] High-contrast color preset pack

## Testing / QA
- [ ] Verify undo/redo across tools with mixed strokes
- [ ] Verify export PDF burns in all strokes correctly
- [ ] Verify JSON export/import matches strokes
