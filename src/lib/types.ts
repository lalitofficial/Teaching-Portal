export type Tool = "pen" | "highlighter" | "eraser" | "laser";

export type Stroke = {
  id: string;
  tool: Tool;
  color: string;
  size: number;
  points: number[];
  opacity: number;
};

export type Slide = {
  id: string;
  type: "pdfPage" | "blank";
  title: string;
  backgroundDataUrl?: string;
  thumbnailDataUrl?: string;
  baseWidth: number;
  baseHeight: number;
  annotations: Stroke[];
  undoStack: Stroke[][];
  redoStack: Stroke[][];
  createdAt: number;
};

export type Deck = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  slides: Slide[];
};

export type RecordingEntry = {
  id: string;
  createdAt: number;
  duration: number;
  filename: string;
  blob: Blob;
};

export type RecordingView = RecordingEntry & {
  url: string;
};
