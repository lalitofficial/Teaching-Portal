# UI/UX Upgrade TODOs (Exhaustive)

## Visual System
- [x] Define a clearer spacing scale and use it consistently (8/12/16/24/32)
- [x] Normalize type scale (H1/H2/body/caption) and weights
- [x] Improve contrast for controls on dark board background
- [x] Unify border radius hierarchy (cards vs pills vs tool buttons)
- [x] Add focus/keyboard ring for all interactive elements

## Layout & Structure
- [ ] Standardize max-width containers for dashboard sections
- [ ] Improve header alignment and spacing on dashboard
- [ ] Balance board padding vs dock spacing (avoid overlaps)
- [ ] Ensure floating UI never blocks core interactions on small screens
- [ ] Make drawers/sidebars animation + overlay consistent

## Components
- [x] Button system: consistent padding, hover/active/disabled states
- [x] Tool dock icons: consistent icon size, stroke, hit area
- [x] Slide cards: add clearer selected state & hover
- [x] Menu panel: consistent spacing, shadow, alignment
- [x] Pre-join modal: clear hierarchy, full-bleed video preview
- [x] Webcam preview: clearer resize handle + drag affordance
- [x] Recording frame: add subtle label/indicator

## States & Feedback
- [ ] Loading state for PDF import (progress bar + disabled UI)
- [ ] Empty states for deck + dashboard recordings
- [ ] Error status area (camera/mic failures, PDF import errors)
- [ ] Recording status: show timer + mic/cam status clearly

## Accessibility
- [ ] Ensure color contrast AA for text/buttons
- [ ] Add aria-labels where missing
- [ ] Tab order for docks and overlays
- [ ] Prevent hidden panels from being focusable

## Responsive
- [ ] Mobile: collapse docks into a single bottom sheet
- [ ] Tablet: reposition slide drawer + AV panel to avoid overlap
- [ ] Dashboard grid: 1 column below 640px

## Performance
- [ ] Avoid unnecessary re-renders in drawing layer
- [ ] Defer heavy operations when recording inactive
- [ ] Lazy-load video previews on dashboard
