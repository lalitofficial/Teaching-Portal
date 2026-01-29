export type Tool = "pen" | "highlighter" | "eraser" | "laser";

export type Stroke = {
  id: string;
  tool: Tool;
  color: string;
  size: number;
  points: number[];
  opacity: number;
  closed?: boolean;
  fill?: boolean;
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
  title?: string;
  filename: string;
  blob: Blob;
  notes?: string;
  mimeType?: string;
  profile?: "efficient" | "editing";
};

export type RecordingView = RecordingEntry & {
  url: string;
};
