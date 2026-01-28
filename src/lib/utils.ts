import type { Deck, Slide, Stroke, Tool } from "./types";

export const DEFAULT_SLIDE_SIZE = { width: 1600, height: 900 };
const HISTORY_LIMIT = 30;

export function createDeck(): Deck {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    title: "Untitled Deck",
    createdAt: now,
    updatedAt: now,
    slides: [],
  };
}

export function createBlankSlide(): Slide {
  return {
    id: crypto.randomUUID(),
    type: "blank",
    title: "Blank slide",
    baseWidth: DEFAULT_SLIDE_SIZE.width,
    baseHeight: DEFAULT_SLIDE_SIZE.height,
    annotations: [],
    undoStack: [],
    redoStack: [],
    createdAt: Date.now(),
  };
}

export function cloneSlide(slide: Slide): Slide {
  const clone = structuredClone(slide);
  return {
    ...clone,
    id: crypto.randomUUID(),
    title: `${slide.title} (copy)`,
    createdAt: Date.now(),
    undoStack: [],
    redoStack: [],
  };
}

export function pushHistory(slide: Slide) {
  const snapshot = structuredClone(slide.annotations);
  slide.undoStack = [...slide.undoStack, snapshot].slice(-HISTORY_LIMIT);
  slide.redoStack = [];
}

export function undoSlide(slide: Slide) {
  if (slide.undoStack.length === 0) return;
  const previous = slide.undoStack[slide.undoStack.length - 1];
  slide.undoStack = slide.undoStack.slice(0, -1);
  slide.redoStack = [...slide.redoStack, structuredClone(slide.annotations)];
  slide.annotations = structuredClone(previous);
}

export function redoSlide(slide: Slide) {
  if (slide.redoStack.length === 0) return;
  const next = slide.redoStack[slide.redoStack.length - 1];
  slide.redoStack = slide.redoStack.slice(0, -1);
  slide.undoStack = [...slide.undoStack, structuredClone(slide.annotations)].slice(
    -HISTORY_LIMIT
  );
  slide.annotations = structuredClone(next);
}

export function buildStroke(
  tool: Tool,
  color: string,
  size: number,
  points: number[]
): Stroke {
  const opacity = tool === "highlighter" ? 0.35 : 1;
  return {
    id: crypto.randomUUID(),
    tool,
    color,
    size,
    points,
    opacity,
  };
}
