# TODO — PDF Import

- [ ] Add PDF file picker UI state (loading/progress, error states)
- [ ] Validate file type/size before import
- [ ] Load PDF via pdfjs-dist (worker configured)
- [ ] Render each page to high-res background image
- [ ] Render thumbnail images for sidebar
- [ ] Cache rendered page images to IndexedDB
- [ ] Map PDF pages to stable Slide IDs (uuid)
- [ ] Store PDF metadata (filename, page count)
- [ ] Handle large PDFs (paged rendering + progress updates)
- [ ] Allow re-import to append to existing deck
- [ ] Handle import cancellation gracefully
- [ ] Show import success status + slide count
