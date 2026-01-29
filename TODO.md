# Teaching Portal MVP TODO

## PDF Import
- [ ] Add PDF file picker UI state (loading/progress, error states)
- [ ] Validate file type/size before import
- [ ] Load PDF via pdfjs-dist (worker configured)
- [ ] Render each page to high-res background image
- [ ] Render thumbnail images for sidebar
- [ ] Cache rendered page images to IndexedDB
- [ ] Map PDF pages to stable Slide IDs (uuid)
- [ ] Store pdf metadata (filename, page count)
- [ ] Handle large PDFs (paged rendering + progress updates)
- [ ] Allow re-import to append to existing deck
- [ ] Handle import cancellation gracefully
- [ ] Show import success status + slide count

## Icons + Annotations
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

## Recording
- [ ] Capture board canvas stream (slides + annotations)
- [ ] Request microphone audio stream
- [ ] Merge audio track into canvas capture stream
- [ ] Handle mic permission denied (video-only fallback)
- [ ] Start/stop recording button + state
- [ ] Recording timer + indicator
- [ ] Save recording to IndexedDB
- [ ] Create recordings list UI (playback + download)
- [ ] Generate filename with timestamp
- [ ] Clean up streams and tracks on stop
- [ ] Handle unsupported codecs gracefully
