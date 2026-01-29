"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
// Konva keeps background + annotations in layered canvases with solid pointer support.
import {
  Stage,
  Layer,
  Line,
  Rect,
  Image as KonvaImage,
  Circle,
} from "react-konva";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  arrayMove,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { PDFDocument } from "pdf-lib";
import type { Deck, RecordingView, Slide, Stroke, Tool } from "@/lib/types";
import {
  buildStroke,
  cloneSlide,
  createBlankSlide,
  createDeck,
  pushHistory,
  redoSlide,
  undoSlide,
} from "@/lib/utils";
import { loadDeck, listRecordings, saveDeck, saveRecording } from "@/lib/db";
import { loadPdfDocument, renderPdfPage } from "@/lib/pdf";

const TARGET_RENDER_WIDTH = 1600;
const THUMB_WIDTH = 240;
const RECORDING_WIDTH = 1920;
const RECORDING_HEIGHT = 1080;
const TEMPLATE_DEFAULT_URL = "/templates/default.png";
const TEMPLATE_STORAGE_KEY = "wielearn-slide-template";
const CHROMA_KEY = { r: 0, g: 255, b: 0 };
const CHROMA_THRESHOLD = 90;
const CHROMA_SOFTNESS = 30;
const CHROMA_DIFF_THRESHOLD = 35;
const CHROMA_DIFF_SOFTNESS = 25;

type BoardMetrics = {
  scale: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
};

type SlideTemplate = {
  name: string;
  dataUrl: string;
  thumbnailDataUrl: string;
  width: number;
  height: number;
};

const PEN_COLOR_GRID = [
  "#000000",
  "#ffffff",
  "#f44336",
  "#ff9800",
  "#ffd600",
  "#4caf50",
  "#00c853",
  "#00bcd4",
  "#2196f3",
  "#3f57ff",
  "#9c27b0",
  "#ff4081",
];

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function hexToRgba(hex: string, alpha: number) {
  const cleaned = hex.replace("#", "");
  const isShort = cleaned.length === 3;
  const full = isShort
    ? cleaned
        .split("")
        .map((c) => c + c)
        .join("")
    : cleaned;
  if (full.length !== 6) return hex;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function computeFit(
  containerWidth: number,
  containerHeight: number,
  slideWidth: number,
  slideHeight: number,
): BoardMetrics {
  const scale = Math.min(
    containerWidth / slideWidth,
    containerHeight / slideHeight,
  );
  const width = slideWidth * scale;
  const height = slideHeight * scale;
  const offsetX = (containerWidth - width) / 2;
  const offsetY = (containerHeight - height) / 2;
  return { scale, offsetX, offsetY, width, height };
}

function computeCover(
  containerWidth: number,
  containerHeight: number,
  slideWidth: number,
  slideHeight: number,
): BoardMetrics {
  const scale = Math.max(
    containerWidth / slideWidth,
    containerHeight / slideHeight,
  );
  const width = slideWidth * scale;
  const height = slideHeight * scale;
  const offsetX = (containerWidth - width) / 2;
  const offsetY = (containerHeight - height) / 2;
  return { scale, offsetX, offsetY, width, height };
}

function mapPointsToStage(points: number[], metrics: BoardMetrics): number[] {
  const mapped: number[] = [];
  for (let i = 0; i < points.length; i += 2) {
    mapped.push(points[i] * metrics.scale + metrics.offsetX);
    mapped.push(points[i + 1] * metrics.scale + metrics.offsetY);
  }
  return mapped;
}

function useResizeObserver(ref: React.RefObject<HTMLElement>) {
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const node = ref.current;
    if (!node) return;

    const observer = new ResizeObserver((entries) => {
      if (!entries.length) return;
      const { width, height } = entries[0].contentRect;
      setSize({ width, height });
    });

    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);

  return size;
}

function useImage(src?: string) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);

  useEffect(() => {
    if (!src) {
      setImage(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => setImage(img);
    img.src = src;
  }, [src]);

  return image;
}

function formatDuration(durationMs: number) {
  const totalSeconds = Math.floor(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes.toString().padStart(2, "0")}:${seconds
    .toString()
    .padStart(2, "0")}`;
}

function dataUrlToBytes(dataUrl: string) {
  const base64 = dataUrl.split(",")[1];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to load image"));
    img.src = src;
  });
}

function buildTemplateFromImage(
  img: HTMLImageElement,
  name: string,
  dataUrl?: string,
): SlideTemplate {
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  let baseDataUrl = dataUrl;
  if (!baseDataUrl) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx?.drawImage(img, 0, 0, width, height);
    baseDataUrl = canvas.toDataURL("image/png");
  }

  const thumbWidth = Math.min(THUMB_WIDTH, width);
  const thumbHeight = Math.round((height / width) * thumbWidth);
  const thumbCanvas = document.createElement("canvas");
  thumbCanvas.width = thumbWidth;
  thumbCanvas.height = thumbHeight;
  const thumbCtx = thumbCanvas.getContext("2d");
  thumbCtx?.drawImage(img, 0, 0, thumbWidth, thumbHeight);

  return {
    name,
    dataUrl: baseDataUrl,
    thumbnailDataUrl: thumbCanvas.toDataURL("image/png"),
    width,
    height,
  };
}

async function loadTemplateFromUrl(
  url: string,
  name: string,
): Promise<SlideTemplate> {
  const img = await loadImage(url);
  return buildTemplateFromImage(img, name);
}

async function loadTemplateFromFile(file: File): Promise<SlideTemplate> {
  const dataUrl = await readFileAsDataUrl(file);
  const img = await loadImage(dataUrl);
  return buildTemplateFromImage(img, file.name, dataUrl);
}

const SortableSlideCard = React.memo(
  function SortableSlideCard({
    slide,
    index,
    active,
    onSelect,
    onDelete,
    selected,
    onToggleSelect,
  }: {
    slide: Slide;
    index: number;
    active: boolean;
    onSelect: () => void;
    onDelete?: () => void;
    selected: boolean;
    onToggleSelect: (checked: boolean) => void;
  }) {
    const {
      attributes,
      listeners,
      setNodeRef,
      transform,
      transition,
      isDragging,
    } = useSortable({ id: slide.id });

    const style: React.CSSProperties = {
      transform: CSS.Transform.toString(transform),
      transition,
      opacity: isDragging ? 0.6 : 1,
    };

    const thumbnailSrc = useMemo(
      () => slide.thumbnailDataUrl ?? slide.backgroundDataUrl ?? "",
      [slide.thumbnailDataUrl, slide.backgroundDataUrl],
    );

    return (
      <div
        ref={setNodeRef}
        style={style}
        className={`slide-card ${active ? "active" : ""} ${
          selected ? "selected" : ""
        }`}
        onClick={onSelect}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelect();
          }
        }}
        {...attributes}
        {...listeners}
      >
        <label
          className="slide-select"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <input
            type="checkbox"
            checked={selected}
            onChange={(event) => onToggleSelect(event.target.checked)}
            aria-label={`Select slide ${index + 1}`}
          />
        </label>
        <div className="slide-thumbnail">
          {thumbnailSrc ? (
            <img src={thumbnailSrc} alt={slide.title} />
          ) : (
            <span>{slide.type === "blank" ? "Blank" : "Slide"}</span>
          )}
        </div>
        <div className="slide-meta">
          <span>Slide {index + 1}</span>
          <span>{slide.type === "blank" ? "Blank" : "PDF"}</span>
        </div>
        {onDelete && (
          <button
            type="button"
            className="slide-delete"
            onClick={(event) => {
              event.stopPropagation();
              onDelete();
            }}
            aria-label="Delete slide"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
              <path
                d="M6 6l12 12M18 6l-12 12"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        )}
      </div>
    );
  },
  (prev, next) => {
    return (
      prev.slide.id === next.slide.id &&
      prev.slide.thumbnailDataUrl === next.slide.thumbnailDataUrl &&
      prev.slide.backgroundDataUrl === next.slide.backgroundDataUrl &&
      prev.slide.type === next.slide.type &&
      prev.slide.title === next.slide.title &&
      prev.index === next.index &&
      prev.active === next.active &&
      prev.selected === next.selected
    );
  },
);

export default function TeachingPortalPage() {
  const [deck, setDeck] = useState<Deck | null>(null);
  const [currentSlideId, setCurrentSlideId] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState("#ffffff");
  const [toolColors, setToolColors] = useState({
    pen: "#ffffff",
    highlighter: "#f6ae2d",
    eraser: "#ffffff",
    laser: "#00ffcc",
  });
  const [size, setSize] = useState(6);
  const [toolSizes, setToolSizes] = useState({
    pen: 3,
    highlighter: 14,
    eraser: 20,
    laser: 6,
  });
  const [statusMessage, setStatusMessage] = useState("Ready");
  const [isImporting, setIsImporting] = useState(false);
  const [draftStroke, setDraftStroke] = useState<Stroke | null>(null);
  const [laserPoint, setLaserPoint] = useState<{ x: number; y: number } | null>(
    null,
  );
  const [recordings, setRecordings] = useState<RecordingView[]>([]);
  const [recordingActive, setRecordingActive] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [recordingPaused, setRecordingPaused] = useState(false);
  const [recordingProfile, setRecordingProfile] = useState<
    "efficient" | "editing"
  >("efficient");
  const [penVariant, setPenVariant] = useState<"pencil" | "brush" | "marker">(
    "pencil",
  );
  const [eraserMode, setEraserMode] = useState<"free" | "element" | "lasso">(
    "free",
  );
  const [penPresets, setPenPresets] = useState([
    { color: "#ffffff", size: 3 },
    { color: "#3f57ff", size: 3 },
    { color: "#f04d3a", size: 3 },
  ]);
  const [highlighterPresets, setHighlighterPresets] = useState([
    { color: "#f6ae2d", size: 14 },
    { color: "#22a2b0", size: 12 },
    { color: "#7f6bff", size: 10 },
  ]);
  const [eraserPresets, setEraserPresets] = useState([
    { size: 10 },
    { size: 30 },
    { size: 50 },
  ]);
  const [recentColors, setRecentColors] = useState<string[]>(() => [
    "#ffffff",
    "#3f57ff",
    "#f04d3a",
  ]);
  const [cursorPoint, setCursorPoint] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [laserActive, setLaserActive] = useState(false);
  const [laserTrail, setLaserTrail] = useState<
    { x: number; y: number; t: number; break?: boolean }[]
  >([]);
  const [laserTick, setLaserTick] = useState(0);
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [penPanelOpen, setPenPanelOpen] = useState(true);
  const [eraserPanelOpen, setEraserPanelOpen] = useState(true);
  const [toolPanelOpen, setToolPanelOpen] = useState(false);
  const [docksMinimized, setDocksMinimized] = useState(false);
  const [webcamEnabled, setWebcamEnabled] = useState(false);
  const [webcamPosition, setWebcamPosition] = useState({ x: 24, y: 24 });
  const [webcamSize, setWebcamSize] = useState({ width: 490, height: 275 });
  const [webcamAspect, setWebcamAspect] = useState(16 / 9);
  const [webcamMirrored, setWebcamMirrored] = useState(false);
  const [cameraDevices, setCameraDevices] = useState<MediaDeviceInfo[]>([]);
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [outputDevices, setOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState("");
  const [selectedMicId, setSelectedMicId] = useState("");
  const [selectedOutputId, setSelectedOutputId] = useState("");
  const [micEnabled, setMicEnabled] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [camMuted, setCamMuted] = useState(false);
  const [sessionJoined, setSessionJoined] = useState(false);
  const [prejoinOpen, setPrejoinOpen] = useState(true);
  const [slideTemplate, setSlideTemplate] = useState<SlideTemplate | null>(
    null,
  );
  const [selectedSlideIds, setSelectedSlideIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [lassoPoints, setLassoPoints] = useState<number[]>([]);
  const [lassoActive, setLassoActive] = useState(false);

  const stageRef = useRef<any>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const templateInputRef = useRef<HTMLInputElement>(null);
  const penColorInputRef = useRef<HTMLInputElement>(null);
  const recordTimerRef = useRef<number | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const webcamStreamRef = useRef<MediaStream | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const draftStrokeRef = useRef<Stroke | null>(null);
  const recordingDurationRef = useRef(0);
  const compositeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const recordRafRef = useRef<number | null>(null);
  const drawCompositeRef = useRef<(() => void) | null>(null);
  const recordingCacheCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const recordingCacheDirtyRef = useRef(true);
  const webcamVideoRef = useRef<HTMLVideoElement | null>(null);
  const prejoinVideoRef = useRef<HTMLVideoElement | null>(null);
  const webcamPositionRef = useRef(webcamPosition);
  const webcamSizeRef = useRef(webcamSize);
  const webcamEnabledRef = useRef(webcamEnabled);
  const camMutedRef = useRef(camMuted);
  const webcamMirroredRef = useRef(webcamMirrored);
  const currentSlideRef = useRef<Slide | null>(null);
  const backgroundImageRef = useRef<HTMLImageElement | null>(null);
  const chromaCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const chromaDisplayRef = useRef<HTMLCanvasElement | null>(null);
  const chromaRafRef = useRef<number | null>(null);
  const webcamAutoPositionRef = useRef(false);
  const recordingFrameRef = useRef<BoardMetrics | null>(null);
  const webcamDragRef = useRef<{
    offsetX: number;
    offsetY: number;
    pointerId: number;
    boardLeft: number;
    boardTop: number;
  } | null>(null);
  const webcamResizeRef = useRef<{
    startX: number;
    startY: number;
    startWidth: number;
    startHeight: number;
  } | null>(null);
  const pointerMoveRafRef = useRef<number | null>(null);
  const pendingPointerRef = useRef<{ x: number; y: number } | null>(null);
  const lassoPointsRef = useRef<number[]>([]);
  const lassoRafRef = useRef<number | null>(null);
  const smoothingRef = useRef<{ x: number; y: number } | null>(null);

  const boardSize = useResizeObserver(boardRef);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    }),
  );

  const currentSlideIndex = useMemo(() => {
    if (!deck || !currentSlideId) return -1;
    return deck.slides.findIndex((slide) => slide.id === currentSlideId);
  }, [deck, currentSlideId]);

  const currentSlide = useMemo(() => {
    if (!deck || currentSlideIndex < 0) return null;
    return deck.slides[currentSlideIndex];
  }, [deck, currentSlideIndex]);

  const boardMetrics = useMemo(() => {
    if (!currentSlide || boardSize.width === 0 || boardSize.height === 0) {
      return null;
    }
    return computeFit(
      boardSize.width,
      boardSize.height,
      currentSlide.baseWidth,
      currentSlide.baseHeight,
    );
  }, [currentSlide, boardSize]);

  const recordingFrame = useMemo(() => {
    if (boardSize.width === 0 || boardSize.height === 0) return null;
    return computeFit(boardSize.width, boardSize.height, 16, 9);
  }, [boardSize]);

  const backgroundImage = useImage(currentSlide?.backgroundDataUrl);

  const canUndo = Boolean(currentSlide?.undoStack.length);
  const canRedo = Boolean(currentSlide?.redoStack.length);
  const canGoPrev = currentSlideIndex > 0;
  const canGoNext = deck
    ? currentSlideIndex >= 0 && currentSlideIndex < deck.slides.length - 1
    : false;
  const selectedCount = selectedSlideIds.size;
  const eraserTitle =
    eraserMode === "free"
      ? "Free Erase"
      : eraserMode === "element"
        ? "Element Erase"
        : "Lasso Erase";
  const outputSupported =
    typeof HTMLMediaElement !== "undefined" &&
    "setSinkId" in HTMLMediaElement.prototype;

  useEffect(() => {
    webcamPositionRef.current = webcamPosition;
  }, [webcamPosition]);

  useEffect(() => {
    recordingFrameRef.current = recordingFrame;
  }, [recordingFrame]);

  useEffect(() => {
    setSize((prev) => {
      const next = toolSizes[tool] ?? prev;
      return next === prev ? prev : next;
    });
  }, [tool, toolSizes]);

  useEffect(() => {
    setColor((prev) => {
      const next = toolColors[tool] ?? prev;
      return next === prev ? prev : next;
    });
  }, [tool, toolColors]);

  useEffect(() => {
    if (tool !== "laser" && laserTrail.length === 0) return;
    const duration = 1500;
    const interval = window.setInterval(() => {
      const now = Date.now();
      setLaserTrail((prev) =>
        prev.filter((point) => now - point.t <= duration),
      );
      setLaserTick((prev) => prev + 1);
    }, 50);
    return () => window.clearInterval(interval);
  }, [tool, laserTrail.length]);

  useEffect(() => {
    if (tool === "eraser") {
      return;
    }
    setLassoPoints([]);
    setLassoActive(false);
  }, [tool]);

  useEffect(() => {
    webcamSizeRef.current = webcamSize;
  }, [webcamSize]);

  useEffect(() => {
    webcamEnabledRef.current = webcamEnabled;
  }, [webcamEnabled]);

  useEffect(() => {
    camMutedRef.current = camMuted;
  }, [camMuted]);

  useEffect(() => {
    webcamMirroredRef.current = webcamMirrored;
  }, [webcamMirrored]);

  useEffect(() => {
    currentSlideRef.current = currentSlide;
  }, [currentSlide]);

  useEffect(() => {
    backgroundImageRef.current = backgroundImage;
  }, [backgroundImage]);

  useEffect(() => {
    if (!Number.isFinite(webcamAspect) || webcamAspect <= 0) return;
    setWebcamSize((prev) => {
      const nextHeight = Math.max(100, Math.round(prev.width / webcamAspect));
      return nextHeight === prev.height
        ? prev
        : { ...prev, height: nextHeight };
    });
  }, [webcamAspect]);

  useEffect(() => {
    const display = chromaDisplayRef.current;
    if (!display) return;
    display.width = webcamSize.width;
    display.height = webcamSize.height;
  }, [webcamSize.width, webcamSize.height]);

  useEffect(() => {
    if (boardSize.width === 0 || boardSize.height === 0) return;
    setWebcamPosition((prev) =>
      clampToBoard(prev.x, prev.y, webcamSize.width, webcamSize.height, {
        allowXOverflow: true,
        visibleMargin: 80,
      }),
    );
  }, [boardSize.width, boardSize.height, webcamSize.width, webcamSize.height]);

  useEffect(() => {
    if (!webcamEnabled) return;
    if (!webcamAutoPositionRef.current) return;
    if (boardSize.width === 0 || boardSize.height === 0) return;
    const margin = 24;
    const defaultX = boardSize.width - webcamSize.width - margin;
    const defaultY = boardSize.height - webcamSize.height - margin;
    setWebcamPosition(
      clampToBoard(defaultX, defaultY, webcamSize.width, webcamSize.height, {
        allowXOverflow: true,
        visibleMargin: 80,
      }),
    );
    webcamAutoPositionRef.current = false;
  }, [
    webcamEnabled,
    boardSize.width,
    boardSize.height,
    webcamSize.width,
    webcamSize.height,
  ]);

  useEffect(() => {
    if (!webcamEnabled) return;
    const video = webcamVideoRef.current;
    if (!video) return;
    const outputCanvas =
      chromaCanvasRef.current ?? document.createElement("canvas");
    chromaCanvasRef.current = outputCanvas;
    const outputCtx = outputCanvas.getContext("2d", {
      willReadFrequently: true,
    });
    if (!outputCtx) return;
    const displayCanvas = chromaDisplayRef.current;
    const displayCtx = displayCanvas?.getContext("2d");

    let active = true;
    const renderFrame = () => {
      if (!active) return;
      if (video.readyState >= 2) {
        const vw = video.videoWidth || 0;
        const vh = video.videoHeight || 0;
        if (vw && vh) {
          if (outputCanvas.width !== vw || outputCanvas.height !== vh) {
            outputCanvas.width = vw;
            outputCanvas.height = vh;
          }
          outputCtx.clearRect(0, 0, vw, vh);
          outputCtx.globalCompositeOperation = "source-over";
          outputCtx.drawImage(video, 0, 0, vw, vh);
          const frame = outputCtx.getImageData(0, 0, vw, vh);
          const data = frame.data;
          const keyR = CHROMA_KEY.r;
          const keyG = CHROMA_KEY.g;
          const keyB = CHROMA_KEY.b;
          const threshold = CHROMA_THRESHOLD;
          const softness = CHROMA_SOFTNESS;
          const low = Math.max(0, threshold - softness);
          const lowSq = low * low;
          const highSq = threshold * threshold;
          const diffThreshold = CHROMA_DIFF_THRESHOLD;
          const diffSoftness = CHROMA_DIFF_SOFTNESS;

          for (let i = 0; i < data.length; i += 4) {
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            const maxRB = r > b ? r : b;
            const diff = g - maxRB;
            if (diff > diffThreshold) {
              data[i + 3] = 0;
              continue;
            }
            if (diff > diffThreshold - diffSoftness) {
              const t = (diffThreshold - diff) / diffSoftness;
              data[i + 3] = Math.round(255 * t);
              continue;
            }
            const dr = r - keyR;
            const dg = g - keyG;
            const db = b - keyB;
            const distSq = dr * dr + dg * dg + db * db;
            if (distSq < lowSq) {
              data[i + 3] = 0;
            } else if (distSq < highSq) {
              const dist = Math.sqrt(distSq);
              const t = (dist - low) / softness;
              data[i + 3] = Math.round(255 * t);
            }
          }

          outputCtx.putImageData(frame, 0, 0);
          if (displayCanvas && displayCtx) {
            const targetWidth = webcamSizeRef.current.width;
            const targetHeight = webcamSizeRef.current.height;
            if (
              displayCanvas.width !== targetWidth ||
              displayCanvas.height !== targetHeight
            ) {
              displayCanvas.width = targetWidth;
              displayCanvas.height = targetHeight;
            }
            displayCtx.imageSmoothingEnabled = true;
            displayCtx.imageSmoothingQuality = "high";
            displayCtx.clearRect(
              0,
              0,
              displayCanvas.width,
              displayCanvas.height,
            );
            const scale = Math.min(
              displayCanvas.width / outputCanvas.width,
              displayCanvas.height / outputCanvas.height,
            );
            const drawWidth = outputCanvas.width * scale;
            const drawHeight = outputCanvas.height * scale;
            const drawX = (displayCanvas.width - drawWidth) / 2;
            const drawY = (displayCanvas.height - drawHeight) / 2;
            displayCtx.save();
            if (webcamMirroredRef.current) {
              displayCtx.translate(displayCanvas.width, 0);
              displayCtx.scale(-1, 1);
            }
            displayCtx.drawImage(
              outputCanvas,
              drawX,
              drawY,
              drawWidth,
              drawHeight,
            );
            displayCtx.restore();
          }
        }
      }
      chromaRafRef.current = requestAnimationFrame(renderFrame);
    };

    chromaRafRef.current = requestAnimationFrame(renderFrame);
    return () => {
      active = false;
      if (chromaRafRef.current) {
        cancelAnimationFrame(chromaRafRef.current);
        chromaRafRef.current = null;
      }
    };
  }, [webcamEnabled]);

  useEffect(() => {
    if (!deck) return;
    setSelectedSlideIds((prev) => {
      const next = new Set(
        deck.slides
          .filter((slide) => prev.has(slide.id))
          .map((slide) => slide.id),
      );
      return next;
    });
  }, [deck]);

  useEffect(() => {
    const refreshDevices = async () => {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      const devices = await navigator.mediaDevices.enumerateDevices();
      setCameraDevices(
        devices.filter((device) => device.kind === "videoinput"),
      );
      setMicDevices(devices.filter((device) => device.kind === "audioinput"));
      setOutputDevices(
        devices.filter((device) => device.kind === "audiooutput"),
      );
    };

    refreshDevices();
    navigator.mediaDevices?.addEventListener("devicechange", refreshDevices);
    return () => {
      navigator.mediaDevices?.removeEventListener(
        "devicechange",
        refreshDevices,
      );
    };
  }, []);

  useEffect(() => {
    if (cameraDevices.length && !selectedCameraId) {
      setSelectedCameraId(cameraDevices[0].deviceId);
    }
  }, [cameraDevices, selectedCameraId]);

  useEffect(() => {
    if (micDevices.length && !selectedMicId) {
      setSelectedMicId(micDevices[0].deviceId);
    }
  }, [micDevices, selectedMicId]);

  useEffect(() => {
    if (outputDevices.length && !selectedOutputId) {
      setSelectedOutputId(outputDevices[0].deviceId);
    }
  }, [outputDevices, selectedOutputId]);

  useEffect(() => {
    if (!webcamEnabled || !selectedCameraId) return;
    stopWebcam();
    startWebcam();
  }, [selectedCameraId]);

  useEffect(() => {
    if (!micEnabled || !selectedMicId) return;
    stopMic();
    startMic();
  }, [selectedMicId]);

  useEffect(() => {
    if (!webcamEnabled || !webcamStreamRef.current) return;
    const stream = webcamStreamRef.current;
    if (webcamVideoRef.current) {
      webcamVideoRef.current.srcObject = stream;
      webcamVideoRef.current.play().catch(() => undefined);
      webcamVideoRef.current.onloadedmetadata = () => {
        if (
          webcamVideoRef.current?.videoWidth &&
          webcamVideoRef.current.videoHeight
        ) {
          setWebcamAspect(
            webcamVideoRef.current.videoWidth /
              webcamVideoRef.current.videoHeight,
          );
        }
      };
    }
    if (prejoinVideoRef.current) {
      prejoinVideoRef.current.srcObject = stream;
      prejoinVideoRef.current.play().catch(() => undefined);
    }
  }, [webcamEnabled, prejoinOpen]);

  useEffect(() => {
    if (!selectedOutputId) return;
    const videos =
      document.querySelectorAll<HTMLVideoElement>(".recording-video");
    videos.forEach((video) => {
      const setSink = (video as any).setSinkId;
      if (typeof setSink === "function") {
        setSink.call(video, selectedOutputId).catch(() => undefined);
      }
    });
  }, [selectedOutputId]);

  useEffect(() => {
    let mounted = true;
    loadDeck().then((stored) => {
      if (!mounted) return;
      if (stored) {
        setDeck(stored);
        setCurrentSlideId(stored.slides[0]?.id ?? null);
      } else {
        setDeck(createDeck());
      }
    });
    listRecordings().then((stored) => {
      if (!mounted) return;
      const withUrls = stored.map((entry) => ({
        ...entry,
        notes: entry.notes ?? "",
        url: URL.createObjectURL(entry.blob),
      }));
      setRecordings(withUrls);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const persistTemplate = useCallback((template: SlideTemplate) => {
    try {
      window.localStorage.setItem(
        TEMPLATE_STORAGE_KEY,
        JSON.stringify(template),
      );
    } catch (error) {
      console.warn("Failed to persist slide template", error);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    const restoreTemplate = async () => {
      if (typeof window === "undefined") return;
      const stored = window.localStorage.getItem(TEMPLATE_STORAGE_KEY);
      if (stored) {
        try {
          const parsed = JSON.parse(stored) as SlideTemplate;
          if (parsed?.dataUrl && parsed?.width && parsed?.height) {
            setSlideTemplate(parsed);
            return;
          }
        } catch (error) {
          console.warn("Failed to parse stored template", error);
        }
      }

      try {
        const template = await loadTemplateFromUrl(
          TEMPLATE_DEFAULT_URL,
          "Default template",
        );
        if (!mounted) return;
        setSlideTemplate(template);
        persistTemplate(template);
      } catch (error) {
        console.error("Failed to load default template", error);
      }
    };

    restoreTemplate();
    return () => {
      mounted = false;
    };
  }, [persistTemplate]);

  useEffect(() => {
    return () => {
      webcamStreamRef.current?.getTracks().forEach((track) => track.stop());
      webcamStreamRef.current = null;
      micStreamRef.current?.getTracks().forEach((track) => track.stop());
      micStreamRef.current = null;
      if (pointerMoveRafRef.current) {
        cancelAnimationFrame(pointerMoveRafRef.current);
        pointerMoveRafRef.current = null;
      }
      if (lassoRafRef.current) {
        cancelAnimationFrame(lassoRafRef.current);
        lassoRafRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!deck) return;
    const timeout = window.setTimeout(() => {
      saveDeck(deck);
    }, 400);
    return () => window.clearTimeout(timeout);
  }, [deck]);

  useEffect(() => {
    if (!deck) return;
    if (!currentSlideId && deck.slides.length > 0) {
      setCurrentSlideId(deck.slides[0].id);
      return;
    }
    if (currentSlideId && !deck.slides.some((s) => s.id === currentSlideId)) {
      setCurrentSlideId(deck.slides[0]?.id ?? null);
    }
  }, [deck, currentSlideId]);

  const markRecordingCacheDirty = useCallback(() => {
    recordingCacheDirtyRef.current = true;
  }, []);

  useEffect(() => {
    markRecordingCacheDirty();
  }, [currentSlideId, backgroundImage, markRecordingCacheDirty]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isEditable =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;
      if (isEditable) return;
      if (!deck) return;
      const key = event.key.toLowerCase();
      const code = event.code;
      const isAlt = event.altKey;
      if ((event.metaKey || event.ctrlKey) && key === "z") {
        event.preventDefault();
        if (event.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        goToSlide(currentSlideIndex + 1);
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        goToSlide(currentSlideIndex - 1);
      }
      if (key === "b") setTool("pen");
      if (key === "h") setTool("highlighter");
      if (key === "e") setTool("eraser");

      if (!isAlt) return;
      if (code === "KeyP") {
        event.preventDefault();
        setTool("pen");
        setPenPanelOpen(true);
        setToolPanelOpen(true);
      }
      if (code === "KeyH") {
        event.preventDefault();
        setTool("highlighter");
        setToolPanelOpen(true);
      }
      if (code === "KeyE") {
        event.preventDefault();
        setTool("eraser");
        setEraserPanelOpen(true);
        setToolPanelOpen(true);
      }
      if (code === "KeyL") {
        event.preventDefault();
        setTool("laser");
        setToolPanelOpen(true);
      }
      if (code === "KeyZ") {
        event.preventDefault();
        if (event.shiftKey) handleRedo();
        else handleUndo();
      }
      if (code === "ArrowRight") {
        event.preventDefault();
        goToSlide(currentSlideIndex + 1);
      }
      if (code === "ArrowLeft") {
        event.preventDefault();
        goToSlide(currentSlideIndex - 1);
      }
      if (code === "KeyS") {
        event.preventDefault();
        setDrawerOpen((prev) => !prev);
      }
      if (code === "KeyI") {
        event.preventDefault();
        fileInputRef.current?.click();
      }
      if (code === "KeyO") {
        event.preventDefault();
        handleExportPdf();
      }
      if (code === "KeyA") {
        event.preventDefault();
        handleAddBlank();
      }
      if (code === "KeyR") {
        event.preventDefault();
        handleRecordingToggle();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [deck, currentSlideIndex]);

  const updateDeck = useCallback((updater: (deck: Deck) => Deck) => {
    setDeck((prev) => {
      const base = prev ?? createDeck();
      const next = updater(base);
      return { ...next, updatedAt: Date.now() };
    });
  }, []);

  const goToSlide = (index: number) => {
    if (!deck) return;
    if (index < 0 || index >= deck.slides.length) return;
    setCurrentSlideId(deck.slides[index].id);
  };

  const handleAddBlank = () => {
    const template = slideTemplate;
    const newSlide = template
      ? {
          id: crypto.randomUUID(),
          type: "blank",
          title: "Blank slide",
          backgroundDataUrl: template.dataUrl,
          thumbnailDataUrl: template.thumbnailDataUrl,
          baseWidth: template.width,
          baseHeight: template.height,
          annotations: [],
          undoStack: [],
          redoStack: [],
          createdAt: Date.now(),
        }
      : createBlankSlide();
    updateDeck((prev) => {
      const slides = [...prev.slides];
      const insertIndex =
        currentSlideIndex >= 0 ? currentSlideIndex + 1 : slides.length;
      slides.splice(insertIndex, 0, newSlide);
      return { ...prev, slides };
    });
    setCurrentSlideId(newSlide.id);
  };

  const handleDuplicate = () => {
    if (!currentSlide) return;
    const duplicate = cloneSlide(currentSlide);
    updateDeck((prev) => {
      const slides = [...prev.slides];
      slides.splice(currentSlideIndex + 1, 0, duplicate);
      return { ...prev, slides };
    });
    setCurrentSlideId(duplicate.id);
  };

  const handleDeleteById = (slideId: string) => {
    if (!deck) return;
    const slideIndex = deck.slides.findIndex((slide) => slide.id === slideId);
    if (slideIndex === -1) return;
    const confirmDelete = window.confirm(
      "Delete this slide? This cannot be undone.",
    );
    if (!confirmDelete) return;
    updateDeck((prev) => {
      const slides = prev.slides.filter((slide) => slide.id !== slideId);
      return { ...prev, slides };
    });
    setSelectedSlideIds((prev) => {
      const next = new Set(prev);
      next.delete(slideId);
      return next;
    });
    if (deck.slides.length === 1) {
      setCurrentSlideId(null);
      return;
    }
    if (currentSlideId === slideId) {
      const nextIndex = Math.min(slideIndex, deck.slides.length - 2);
      setCurrentSlideId(deck.slides[nextIndex]?.id ?? null);
    }
  };

  const handleToggleSelectAll = () => {
    if (!deck) return;
    setSelectedSlideIds((prev) => {
      if (prev.size === deck.slides.length) {
        return new Set();
      }
      return new Set(deck.slides.map((slide) => slide.id));
    });
  };

  const handleToggleSlideSelection = (slideId: string, checked: boolean) => {
    setSelectedSlideIds((prev) => {
      const next = new Set(prev);
      if (checked) {
        next.add(slideId);
      } else {
        next.delete(slideId);
      }
      return next;
    });
  };

  const handleDeleteSelected = () => {
    if (!deck || selectedSlideIds.size === 0) return;
    const confirmed = window.confirm(
      `Delete ${selectedSlideIds.size} selected slide(s)? This cannot be undone.`,
    );
    if (!confirmed) return;
    const ids = new Set(selectedSlideIds);
    updateDeck((prev) => ({
      ...prev,
      slides: prev.slides.filter((slide) => !ids.has(slide.id)),
    }));
    if (currentSlideId && ids.has(currentSlideId)) {
      const remaining = deck.slides.filter((slide) => !ids.has(slide.id));
      setCurrentSlideId(remaining[0]?.id ?? null);
    }
    setSelectedSlideIds(new Set());
  };

  const stopWebcam = () => {
    webcamStreamRef.current?.getTracks().forEach((track) => track.stop());
    webcamStreamRef.current = null;
    if (webcamVideoRef.current) webcamVideoRef.current.srcObject = null;
    if (prejoinVideoRef.current) prejoinVideoRef.current.srcObject = null;
    setWebcamEnabled(false);
    setCamMuted(false);
  };

  const startWebcam = async () => {
    try {
      webcamAutoPositionRef.current = true;
      const videoConstraints: MediaTrackConstraints = selectedCameraId
        ? { deviceId: { exact: selectedCameraId } }
        : {};
      videoConstraints.aspectRatio = 16 / 9;
      videoConstraints.width = { ideal: 1920 };
      videoConstraints.height = { ideal: 1080 };
      videoConstraints.frameRate = { ideal: 30, max: 30 };
      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: false,
      });
      webcamStreamRef.current = stream;
      if (webcamVideoRef.current) {
        webcamVideoRef.current.srcObject = stream;
        webcamVideoRef.current.play().catch(() => undefined);
        webcamVideoRef.current.onloadedmetadata = () => {
          if (
            webcamVideoRef.current?.videoWidth &&
            webcamVideoRef.current.videoHeight
          ) {
            setWebcamAspect(
              webcamVideoRef.current.videoWidth /
                webcamVideoRef.current.videoHeight,
            );
          }
        };
      }
      if (prejoinVideoRef.current) {
        prejoinVideoRef.current.srcObject = stream;
        prejoinVideoRef.current.play().catch(() => undefined);
      }
      if (boardSize.width && boardSize.height) {
        const margin = 24;
        const defaultX = boardSize.width - webcamSize.width - margin;
        const defaultY = boardSize.height - webcamSize.height - margin;
        setWebcamPosition(
          clampToBoard(
            defaultX,
            defaultY,
            webcamSize.width,
            webcamSize.height,
            {
              allowXOverflow: true,
              visibleMargin: 80,
            },
          ),
        );
      }
      setWebcamEnabled(true);
      setCamMuted(false);
    } catch (error) {
      console.error(error);
      const message =
        error instanceof Error ? error.message : "Unable to access webcam.";
      setStatusMessage(message);
    }
  };

  const toggleWebcam = async () => {
    if (webcamEnabled) {
      stopWebcam();
    } else {
      await startWebcam();
    }
  };

  const stopMic = () => {
    micStreamRef.current?.getTracks().forEach((track) => track.stop());
    micStreamRef.current = null;
    setMicEnabled(false);
    setMicMuted(false);
  };

  const startMic = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: selectedMicId ? { deviceId: { exact: selectedMicId } } : true,
      });
      micStreamRef.current = stream;
      setMicEnabled(true);
      setMicMuted(false);
    } catch (error) {
      console.error(error);
      setStatusMessage("Unable to access microphone.");
    }
  };

  const toggleMic = async () => {
    if (micEnabled) {
      stopMic();
    } else {
      await startMic();
    }
  };

  const toggleMicMute = () => {
    if (!micStreamRef.current) return;
    const nextMuted = !micMuted;
    micStreamRef.current.getAudioTracks().forEach((track) => {
      track.enabled = !nextMuted;
    });
    setMicMuted(nextMuted);
  };

  const toggleCamMute = () => {
    if (!webcamStreamRef.current) return;
    const nextMuted = !camMuted;
    webcamStreamRef.current.getVideoTracks().forEach((track) => {
      track.enabled = !nextMuted;
    });
    setCamMuted(nextMuted);
  };

  const clampToBoard = (
    x: number,
    y: number,
    width: number,
    height: number,
    options?: { allowXOverflow?: boolean; visibleMargin?: number },
  ) => {
    const allowXOverflow = options?.allowXOverflow ?? false;
    const visibleMargin = options?.visibleMargin ?? 0;
    const bounds = recordingFrame ?? {
      offsetX: 0,
      offsetY: 0,
      width: boardSize.width,
      height: boardSize.height,
    };
    const minX = allowXOverflow
      ? bounds.offsetX - width + visibleMargin
      : bounds.offsetX;
    const maxX = allowXOverflow
      ? bounds.offsetX + bounds.width - visibleMargin
      : bounds.offsetX + bounds.width - width;
    const minY = bounds.offsetY;
    const maxY = bounds.offsetY + bounds.height - height;
    return {
      x: Math.min(Math.max(minX, x), Math.max(minX, maxX)),
      y: Math.min(Math.max(minY, y), Math.max(minY, maxY)),
    };
  };

  const handleWebcamPointerDown = (
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (!webcamEnabled) return;
    event.preventDefault();
    event.stopPropagation();
    const boardRect = boardRef.current?.getBoundingClientRect();
    if (!boardRect) return;
    const rect = event.currentTarget.getBoundingClientRect();
    webcamDragRef.current = {
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      pointerId: event.pointerId,
      boardLeft: boardRect.left,
      boardTop: boardRect.top,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    window.addEventListener("pointermove", handleWebcamPointerMove);
    window.addEventListener("pointerup", handleWebcamPointerUp);
  };

  const handleWebcamPointerMove = (event: PointerEvent) => {
    if (!webcamDragRef.current) return;
    const nextX =
      event.clientX -
      webcamDragRef.current.boardLeft -
      webcamDragRef.current.offsetX;
    const nextY =
      event.clientY -
      webcamDragRef.current.boardTop -
      webcamDragRef.current.offsetY;
    const clamped = clampToBoard(
      nextX,
      nextY,
      webcamSize.width,
      webcamSize.height,
      { allowXOverflow: true, visibleMargin: 80 },
    );
    setWebcamPosition(clamped);
  };

  const handleWebcamPointerUp = () => {
    webcamDragRef.current = null;
    window.removeEventListener("pointermove", handleWebcamPointerMove);
    window.removeEventListener("pointerup", handleWebcamPointerUp);
  };

  const handleWebcamResizeDown = (
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    webcamResizeRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      startWidth: webcamSize.width,
      startHeight: webcamSize.height,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    window.addEventListener("pointermove", handleWebcamResizeMove);
    window.addEventListener("pointerup", handleWebcamResizeUp);
  };

  const handleWebcamResizeMove = (event: PointerEvent) => {
    if (!webcamResizeRef.current) return;
    const deltaX = event.clientX - webcamResizeRef.current.startX;
    const width = Math.max(160, webcamResizeRef.current.startWidth + deltaX);
    const height = Math.max(100, Math.round(width / webcamAspect));
    const clamped = clampToBoard(
      webcamPosition.x,
      webcamPosition.y,
      width,
      height,
      { allowXOverflow: true, visibleMargin: 80 },
    );
    setWebcamSize({ width, height });
    setWebcamPosition(clamped);
  };

  const handleWebcamResizeUp = () => {
    webcamResizeRef.current = null;
    window.removeEventListener("pointermove", handleWebcamResizeMove);
    window.removeEventListener("pointerup", handleWebcamResizeUp);
  };

  const handleReorder = (event: DragEndEvent) => {
    if (!deck || !event.over) return;
    const { active, over } = event;
    if (active.id === over.id) return;
    const oldIndex = deck.slides.findIndex((slide) => slide.id === active.id);
    const newIndex = deck.slides.findIndex((slide) => slide.id === over.id);
    updateDeck((prev) => ({
      ...prev,
      slides: arrayMove(prev.slides, oldIndex, newIndex),
    }));
  };

  const handlePdfImport = async (file: File) => {
    setIsImporting(true);
    setStatusMessage("Loading PDF...");
    try {
      const buffer = await file.arrayBuffer();
      const pdfDoc = await loadPdfDocument(buffer);
      const slides: Slide[] = [];

      for (let pageNumber = 1; pageNumber <= pdfDoc.numPages; pageNumber += 1) {
        setStatusMessage(`Rendering page ${pageNumber} / ${pdfDoc.numPages}`);
        const page = await pdfDoc.getPage(pageNumber);
        const rendered = await renderPdfPage(page, TARGET_RENDER_WIDTH);
        const thumb = await renderPdfPage(page, THUMB_WIDTH);

        slides.push({
          id: crypto.randomUUID(),
          type: "pdfPage",
          title: `${file.name} · Page ${pageNumber}`,
          backgroundDataUrl: rendered.dataUrl,
          thumbnailDataUrl: thumb.dataUrl,
          baseWidth: rendered.width,
          baseHeight: rendered.height,
          annotations: [],
          undoStack: [],
          redoStack: [],
          createdAt: Date.now(),
        });
      }

      updateDeck((prev) => ({
        ...prev,
        slides: [...prev.slides, ...slides],
      }));
      setCurrentSlideId(slides[0]?.id ?? null);
      setStatusMessage(`Imported ${slides.length} slides from ${file.name}`);
    } catch (error) {
      console.error(error);
      const message = error instanceof Error ? error.message : "Unknown error";
      setStatusMessage(`Failed to import PDF: ${message}`);
    } finally {
      setIsImporting(false);
    }
  };

  const handleFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;
    await handlePdfImport(file);
    event.target.value = "";
  };

  const handleTemplateChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const template = await loadTemplateFromFile(file);
      setSlideTemplate(template);
      persistTemplate(template);
      setStatusMessage(`Template set to ${file.name}`);
    } catch (error) {
      console.error(error);
      setStatusMessage("Failed to load template image.");
    } finally {
      event.target.value = "";
    }
  };

  const handleResetTemplate = async () => {
    try {
      const template = await loadTemplateFromUrl(
        TEMPLATE_DEFAULT_URL,
        "Default template",
      );
      setSlideTemplate(template);
      persistTemplate(template);
      setStatusMessage("Template reset to default.");
    } catch (error) {
      console.error(error);
      setStatusMessage("Failed to load default template.");
    }
  };

  const handleUndo = () => {
    if (!currentSlide) return;
    updateDeck((prev) => {
      const slides = prev.slides.map((slide) => {
        if (slide.id !== currentSlide.id) return slide;
        const updated = structuredClone(slide);
        undoSlide(updated);
        return updated;
      });
      return { ...prev, slides };
    });
    markRecordingCacheDirty();
  };

  const handleRedo = () => {
    if (!currentSlide) return;
    updateDeck((prev) => {
      const slides = prev.slides.map((slide) => {
        if (slide.id !== currentSlide.id) return slide;
        const updated = structuredClone(slide);
        redoSlide(updated);
        return updated;
      });
      return { ...prev, slides };
    });
    markRecordingCacheDirty();
  };

  const handleClearAnnotations = () => {
    if (!currentSlide) return;
    const confirmed = window.confirm("Clear all annotations on this slide?");
    if (!confirmed) return;
    updateDeck((prev) => {
      const slides = prev.slides.map((slide) => {
        if (slide.id !== currentSlide.id) return slide;
        const updated = structuredClone(slide);
        pushHistory(updated);
        updated.annotations = [];
        return updated;
      });
      return { ...prev, slides };
    });
    markRecordingCacheDirty();
  };

  const addAnnotationStroke = (stroke: Stroke) => {
    if (!currentSlide) return;
    updateDeck((prev) => {
      const slides = prev.slides.map((slide) => {
        if (slide.id !== currentSlide.id) return slide;
        const updated = structuredClone(slide);
        pushHistory(updated);
        updated.annotations.push(stroke);
        return updated;
      });
      return { ...prev, slides };
    });
    markRecordingCacheDirty();
  };

  const addLassoErase = (points: number[]) => {
    if (points.length < 6) return;
    const lassoStroke: Stroke = {
      id: crypto.randomUUID(),
      tool: "eraser",
      color: "#000000",
      size: 1,
      points,
      opacity: 1,
      closed: true,
      fill: true,
    };
    addAnnotationStroke(lassoStroke);
  };

  const eraseElementAt = (x: number, y: number) => {
    if (!currentSlide) return;
    updateDeck((prev) => {
      const slides = prev.slides.map((slide) => {
        if (slide.id !== currentSlide.id) return slide;
        const updated = structuredClone(slide);
        const radius = Math.max(4, size);
        const radiusSq = radius * radius;
        const targetIndex = updated.annotations.findIndex((stroke) => {
          for (let i = 0; i < stroke.points.length; i += 2) {
            const dx = stroke.points[i] - x;
            const dy = stroke.points[i + 1] - y;
            if (dx * dx + dy * dy <= radiusSq) return true;
          }
          return false;
        });
        if (targetIndex === -1) return updated;
        pushHistory(updated);
        updated.annotations.splice(targetIndex, 1);
        return updated;
      });
      return { ...prev, slides };
    });
  };

  const handlePointerDown = (event: any) => {
    if (!currentSlide || !boardMetrics) return;
    const stage = stageRef.current?.getStage();
    const pointer = stage?.getPointerPosition();
    if (!pointer) return;

    if (tool === "laser") {
      setLaserActive(true);
      setLaserPoint(pointer);
      setLaserTrail((prev) => [
        ...prev,
        { x: pointer.x, y: pointer.y, t: Date.now(), break: true },
      ]);
      return;
    }

    const baseX = clamp(
      (pointer.x - boardMetrics.offsetX) / boardMetrics.scale,
      0,
      currentSlide.baseWidth,
    );
    const baseY = clamp(
      (pointer.y - boardMetrics.offsetY) / boardMetrics.scale,
      0,
      currentSlide.baseHeight,
    );

    if (tool === "eraser" && eraserMode === "element") {
      eraseElementAt(baseX, baseY);
      return;
    }

    if (tool === "eraser" && eraserMode === "lasso") {
      setLassoActive(true);
      lassoPointsRef.current = [baseX, baseY];
      setLassoPoints([baseX, baseY]);
      return;
    }

    const stroke = buildStroke(tool, color, size, [baseX, baseY]);
    draftStrokeRef.current = stroke;
    setDraftStroke(stroke);
    if (tool === "pen" || tool === "highlighter") {
      smoothingRef.current = { x: baseX, y: baseY };
    } else {
      smoothingRef.current = null;
    }
  };

  const applyPointerMove = useCallback(
    (pointer: { x: number; y: number }) => {
      if (!currentSlide || !boardMetrics) return;
      if (tool === "laser") {
        setLaserPoint(pointer);
        if (laserActive) {
          setLaserTrail((prev) => [
            ...prev,
            { x: pointer.x, y: pointer.y, t: Date.now() },
          ]);
        }
        return;
      }

      if (
        (tool === "pen" || tool === "highlighter" || tool === "eraser") &&
        !recordingActive
      ) {
        setCursorPoint(pointer);
      }

      if (tool === "eraser" && eraserMode === "lasso") {
        if (!lassoActive) return;
        const baseX = clamp(
          (pointer.x - boardMetrics.offsetX) / boardMetrics.scale,
          0,
          currentSlide.baseWidth,
        );
        const baseY = clamp(
          (pointer.y - boardMetrics.offsetY) / boardMetrics.scale,
          0,
          currentSlide.baseHeight,
        );
        lassoPointsRef.current.push(baseX, baseY);
        if (!lassoRafRef.current) {
          lassoRafRef.current = requestAnimationFrame(() => {
            lassoRafRef.current = null;
            setLassoPoints([...lassoPointsRef.current]);
          });
        }
        return;
      }

      if (!draftStrokeRef.current) return;

      const baseX = clamp(
        (pointer.x - boardMetrics.offsetX) / boardMetrics.scale,
        0,
        currentSlide.baseWidth,
      );
      const baseY = clamp(
        (pointer.y - boardMetrics.offsetY) / boardMetrics.scale,
        0,
        currentSlide.baseHeight,
      );

      let nextX = baseX;
      let nextY = baseY;
      if (tool === "pen" || tool === "highlighter") {
        const smoothing = tool === "pen" ? 0.55 : 0.65;
        const prev = smoothingRef.current ?? { x: baseX, y: baseY };
        nextX = prev.x + (baseX - prev.x) * smoothing;
        nextY = prev.y + (baseY - prev.y) * smoothing;
        smoothingRef.current = { x: nextX, y: nextY };
      }

      if (tool === "pen" && draftStrokeRef.current.points.length >= 2) {
        const points = draftStrokeRef.current.points;
        const lastX = points[points.length - 2];
        const lastY = points[points.length - 1];
        const dx = nextX - lastX;
        const dy = nextY - lastY;
        const dist = Math.hypot(dx, dy);
        if (dist > 6) {
          points.push(lastX + dx * 0.5, lastY + dy * 0.5);
        }
      }
      draftStrokeRef.current.points.push(nextX, nextY);
      setDraftStroke({
        ...draftStrokeRef.current,
        points: [...draftStrokeRef.current.points],
      });
    },
    [boardMetrics, currentSlide, eraserMode, lassoActive, laserActive, tool],
  );

  const handlePointerMove = () => {
    if (!currentSlide || !boardMetrics) return;
    const stage = stageRef.current?.getStage();
    const pointer = stage?.getPointerPosition();
    if (!pointer) return;
    pendingPointerRef.current = pointer;
    if (pointerMoveRafRef.current) return;
    pointerMoveRafRef.current = requestAnimationFrame(() => {
      pointerMoveRafRef.current = null;
      if (!pendingPointerRef.current) return;
      applyPointerMove(pendingPointerRef.current);
    });
  };

  const handlePointerUp = () => {
    if (tool === "eraser" && eraserMode === "lasso" && lassoActive) {
      addLassoErase(lassoPointsRef.current);
      lassoPointsRef.current = [];
      setLassoPoints([]);
      setLassoActive(false);
    }
    smoothingRef.current = null;
    if (draftStrokeRef.current) {
      addAnnotationStroke(draftStrokeRef.current);
      draftStrokeRef.current = null;
      setDraftStroke(null);
    }
    setLaserPoint(null);
    setLaserActive(false);
    setLaserTrail((prev) => [
      ...prev,
      { x: -9999, y: -9999, t: Date.now(), break: true },
    ]);
    setCursorPoint(null);
  };

  const handleExportPdf = async () => {
    if (!deck || deck.slides.length === 0) return;
    setStatusMessage("Preparing PDF export...");
    const pdfDoc = await PDFDocument.create();

    for (const slide of deck.slides) {
      const canvas = document.createElement("canvas");
      canvas.width = slide.baseWidth;
      canvas.height = slide.baseHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      if (slide.backgroundDataUrl) {
        const img = await new Promise<HTMLImageElement>((resolve) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.src = slide.backgroundDataUrl ?? "";
        });
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      }

      slide.annotations.forEach((stroke) => {
        ctx.save();
        ctx.strokeStyle = stroke.color;
        ctx.fillStyle = stroke.color;
        ctx.lineWidth = stroke.size;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.globalAlpha = stroke.opacity;
        if (stroke.tool === "eraser") {
          ctx.globalCompositeOperation = "destination-out";
        }
        ctx.beginPath();
        for (let i = 0; i < stroke.points.length; i += 2) {
          const x = stroke.points[i];
          const y = stroke.points[i + 1];
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        if (stroke.fill) {
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.stroke();
        }
        ctx.restore();
      });

      const pngBytes = dataUrlToBytes(canvas.toDataURL("image/png"));
      const pngImage = await pdfDoc.embedPng(pngBytes);
      const page = pdfDoc.addPage([canvas.width, canvas.height]);
      page.drawImage(pngImage, {
        x: 0,
        y: 0,
        width: canvas.width,
        height: canvas.height,
      });
    }

    const pdfBytes = await pdfDoc.save();
    const bytes = new Uint8Array(pdfBytes);
    const blob = new Blob([bytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${deck.title.replace(/\s+/g, "-").toLowerCase()}.pdf`;
    link.click();
    URL.revokeObjectURL(url);
    setStatusMessage("Exported annotated PDF.");
  };

  const handleExportAnnotations = () => {
    if (!deck) return;
    const payload = {
      deckId: deck.id,
      title: deck.title,
      slides: deck.slides.map((slide) => ({
        id: slide.id,
        title: slide.title,
        baseWidth: slide.baseWidth,
        baseHeight: slide.baseHeight,
        annotations: slide.annotations,
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `annotations-${deck.id}.json`;
    link.click();
    URL.revokeObjectURL(url);
    setStatusMessage("Exported annotations JSON.");
  };

  const startRecording = async () => {
    if (!stageRef.current || recordingActive) return;
    const stage = stageRef.current.getStage();
    const stageWidth = stage.width();
    const stageHeight = stage.height();
    if (!stageWidth || !stageHeight) return;

    let composite = compositeCanvasRef.current;
    if (!composite) {
      composite = document.createElement("canvas");
      compositeCanvasRef.current = composite;
    }
    const width = RECORDING_WIDTH;
    const height = RECORDING_HEIGHT;
    if (composite.width !== width || composite.height !== height) {
      composite.width = width;
      composite.height = height;
    }
    const ctx = composite.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    const drawStrokeToCtx = (stroke: Stroke, metrics: BoardMetrics) => {
      if (stroke.points.length < 4) return;
      ctx.save();
      ctx.globalCompositeOperation =
        stroke.tool === "eraser" ? "destination-out" : "source-over";
      ctx.strokeStyle = stroke.color;
      ctx.fillStyle = stroke.color;
      ctx.globalAlpha = stroke.opacity;
      ctx.lineWidth = stroke.fill ? 1 : stroke.size * metrics.scale;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(
        stroke.points[0] * metrics.scale + metrics.offsetX,
        stroke.points[1] * metrics.scale + metrics.offsetY,
      );
      for (let i = 2; i < stroke.points.length; i += 2) {
        ctx.lineTo(
          stroke.points[i] * metrics.scale + metrics.offsetX,
          stroke.points[i + 1] * metrics.scale + metrics.offsetY,
        );
      }
      if (stroke.fill) {
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.stroke();
      }
      ctx.restore();
    };

    const redrawRecordingCache = (slide: Slide, metrics: BoardMetrics) => {
      let cache = recordingCacheCanvasRef.current;
      if (!cache) {
        cache = document.createElement("canvas");
        recordingCacheCanvasRef.current = cache;
      }
      if (
        cache.width !== composite.width ||
        cache.height !== composite.height
      ) {
        cache.width = composite.width;
        cache.height = composite.height;
      }
      const cacheCtx = cache.getContext("2d");
      if (!cacheCtx) return;
      cacheCtx.clearRect(0, 0, cache.width, cache.height);
      cacheCtx.fillStyle = "#ffffff";
      cacheCtx.fillRect(0, 0, cache.width, cache.height);
      const bgImage = backgroundImageRef.current;
      if (bgImage) {
        cacheCtx.drawImage(
          bgImage,
          metrics.offsetX,
          metrics.offsetY,
          metrics.width,
          metrics.height,
        );
      }
      for (const stroke of slide.annotations) {
        if (stroke.points.length < 4) continue;
        cacheCtx.save();
        cacheCtx.globalCompositeOperation =
          stroke.tool === "eraser" ? "destination-out" : "source-over";
        cacheCtx.strokeStyle = stroke.color;
        cacheCtx.fillStyle = stroke.color;
        cacheCtx.globalAlpha = stroke.opacity;
        cacheCtx.lineWidth = stroke.fill ? 1 : stroke.size * metrics.scale;
        cacheCtx.lineCap = "round";
        cacheCtx.lineJoin = "round";
        cacheCtx.beginPath();
        cacheCtx.moveTo(
          stroke.points[0] * metrics.scale + metrics.offsetX,
          stroke.points[1] * metrics.scale + metrics.offsetY,
        );
        for (let i = 2; i < stroke.points.length; i += 2) {
          cacheCtx.lineTo(
            stroke.points[i] * metrics.scale + metrics.offsetX,
            stroke.points[i + 1] * metrics.scale + metrics.offsetY,
          );
        }
        if (stroke.fill) {
          cacheCtx.closePath();
          cacheCtx.fill();
        } else {
          cacheCtx.stroke();
        }
        cacheCtx.restore();
      }
      recordingCacheDirtyRef.current = false;
    };

    const drawComposite = () => {
      ctx.clearRect(0, 0, composite.width, composite.height);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, composite.width, composite.height);

      const slide = currentSlideRef.current;
      if (slide) {
        const metrics = computeCover(
          composite.width,
          composite.height,
          slide.baseWidth,
          slide.baseHeight,
        );
        if (recordingCacheDirtyRef.current) {
          redrawRecordingCache(slide, metrics);
        }
        const cache = recordingCacheCanvasRef.current;
        if (cache) {
          ctx.drawImage(cache, 0, 0);
        } else {
          const bgImage = backgroundImageRef.current;
          if (bgImage) {
            ctx.drawImage(
              bgImage,
              metrics.offsetX,
              metrics.offsetY,
              metrics.width,
              metrics.height,
            );
          }
          for (const stroke of slide.annotations) {
            drawStrokeToCtx(stroke, metrics);
          }
        }
        if (draftStrokeRef.current) {
          drawStrokeToCtx(draftStrokeRef.current, metrics);
        }
      }

      if (
        webcamEnabledRef.current &&
        webcamVideoRef.current &&
        !camMutedRef.current
      ) {
        const video = webcamVideoRef.current;
        const chromaCanvas = chromaCanvasRef.current;
        const source = chromaCanvas ?? video;
        const ready =
          source instanceof HTMLVideoElement ? source.readyState >= 2 : true;
        if (ready) {
          ctx.globalCompositeOperation = "source-over";
          ctx.globalAlpha = 1;
          const position = webcamPositionRef.current;
          const size = webcamSizeRef.current;
          const videoWidth =
            source instanceof HTMLVideoElement
              ? source.videoWidth || size.width
              : source.width || size.width;
          const videoHeight =
            source instanceof HTMLVideoElement
              ? source.videoHeight || size.height
              : source.height || size.height;
          const frame = recordingFrameRef.current ?? {
            offsetX: 0,
            offsetY: 0,
            width: stageWidth,
            height: stageHeight,
          };
          const scaleFactorX = composite.width / (frame.width || stageWidth);
          const scaleFactorY = composite.height / (frame.height || stageHeight);
          const normalizedX =
            (position.x - frame.offsetX) / (frame.width || stageWidth);
          const normalizedY =
            (position.y - frame.offsetY) / (frame.height || stageHeight);
          const normalizedW = size.width / (frame.width || stageWidth);
          const normalizedH = size.height / (frame.height || stageHeight);
          const scaledWidth = normalizedW * composite.width;
          const scaledHeight = normalizedH * composite.height;
          const scaledX = normalizedX * composite.width;
          const scaledY = normalizedY * composite.height;
          const scale = Math.min(
            scaledWidth / videoWidth,
            scaledHeight / videoHeight,
          );
          const drawWidth = videoWidth * scale;
          const drawHeight = videoHeight * scale;
          const drawX = scaledX + (scaledWidth - drawWidth) / 2;
          const drawY = scaledY + (scaledHeight - drawHeight) / 2;
          const radius = Math.min(
            18 * Math.min(scaleFactorX, scaleFactorY),
            scaledWidth / 2,
            scaledHeight / 2,
          );
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(drawX + radius, drawY);
          ctx.arcTo(
            drawX + drawWidth,
            drawY,
            drawX + drawWidth,
            drawY + drawHeight,
            radius,
          );
          ctx.arcTo(
            drawX + drawWidth,
            drawY + drawHeight,
            drawX,
            drawY + drawHeight,
            radius,
          );
          ctx.arcTo(drawX, drawY + drawHeight, drawX, drawY, radius);
          ctx.arcTo(drawX, drawY, drawX + drawWidth, drawY, radius);
          ctx.closePath();
          ctx.clip();
          if (webcamMirroredRef.current) {
            const centerX = drawX + drawWidth / 2;
            ctx.translate(centerX, 0);
            ctx.scale(-1, 1);
            ctx.translate(-centerX, 0);
          }
          ctx.drawImage(source, drawX, drawY, drawWidth, drawHeight);
          ctx.restore();
        }
      }
    };

    drawComposite();
    drawCompositeRef.current = drawComposite;

    const fps = recordingProfile === "editing" ? 60 : 30;
    const stream = composite.captureStream(fps);
    let audioStream: MediaStream | null = null;
    if (micEnabled) {
      try {
        if (micStreamRef.current) {
          audioStream = micStreamRef.current;
        } else {
          audioStream = await navigator.mediaDevices.getUserMedia({
            audio: selectedMicId
              ? { deviceId: { exact: selectedMicId } }
              : true,
          });
        }
        audioStream.getAudioTracks().forEach((track) => {
          track.enabled = !micMuted;
          stream.addTrack(track);
        });
        setAudioEnabled(true);
      } catch (error) {
        setAudioEnabled(false);
      }
    } else {
      setAudioEnabled(false);
    }

    streamRef.current = stream;
    audioStreamRef.current = audioStream;

    const preferredMimeType = getRecordingMimeType(recordingProfile);
    const videoBitsPerSecond =
      recordingProfile === "editing" ? 50_000_000 : 12_000_000;
    const audioBitsPerSecond =
      recordingProfile === "editing" ? 256_000 : 128_000;
    const recorderOptions = preferredMimeType
      ? {
          mimeType: preferredMimeType,
          videoBitsPerSecond,
          audioBitsPerSecond,
        }
      : {
          videoBitsPerSecond,
          audioBitsPerSecond,
        };
    const recorder = new MediaRecorder(stream, recorderOptions);

    recordChunksRef.current = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) recordChunksRef.current.push(event.data);
    };

    recorder.onstop = async () => {
      const blob = new Blob(recordChunksRef.current, {
        type: recorder.mimeType || "video/webm",
      });
      const url = URL.createObjectURL(blob);
      const duration = recordingDurationRef.current;
      const defaultTitle = new Date().toLocaleString();
      const inputTitle = window.prompt("Name this recording:", defaultTitle);
      const title =
        inputTitle && inputTitle.trim().length > 0
          ? inputTitle.trim()
          : defaultTitle;
      const safeBase = title
        .replace(/[^a-zA-Z0-9 _-]/g, "")
        .trim()
        .replace(/\s+/g, "-")
        .slice(0, 60);
      const mimeType = recorder.mimeType || preferredMimeType || "video/webm";
      const extension = mimeType.includes("mp4") ? "mp4" : "webm";
      const entry = {
        id: crypto.randomUUID(),
        createdAt: Date.now(),
        duration,
        title,
        filename: safeBase
          ? `${safeBase}.${extension}`
          : `teaching-session-${Date.now()}.${extension}`,
        blob,
        notes: "",
        mimeType,
        profile: recordingProfile,
      };
      setRecordings((prev) => [{ ...entry, url }, ...prev]);
      saveRecording(entry);
      setStatusMessage("Recording saved.");
    };

    recorderRef.current = recorder;
    recorder.start();

    const startLoop = () => {
      const loop = () => {
        drawCompositeRef.current?.();
        recordRafRef.current = requestAnimationFrame(loop);
      };
      recordRafRef.current = requestAnimationFrame(loop);
    };

    const startTimer = () => {
      const startTime = Date.now() - recordingDurationRef.current;
      if (recordTimerRef.current) window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = window.setInterval(() => {
        const duration = Date.now() - startTime;
        recordingDurationRef.current = duration;
        setRecordingDuration(duration);
      }, 500);
    };

    startLoop();
    setRecordingActive(true);
    setRecordingPaused(false);
    setRecordingDuration(0);
    recordingDurationRef.current = 0;
    setStatusMessage("Recording started.");
    startTimer();
  };

  const stopRecording = () => {
    if (!recordingActive) return;
    recorderRef.current?.stop();
    recorderRef.current = null;
    setRecordingActive(false);
    if (recordTimerRef.current) window.clearInterval(recordTimerRef.current);
    recordTimerRef.current = null;
    if (recordRafRef.current) cancelAnimationFrame(recordRafRef.current);
    recordRafRef.current = null;
    setRecordingPaused(false);

    streamRef.current?.getTracks().forEach((track) => track.stop());
    if (
      audioStreamRef.current &&
      audioStreamRef.current !== micStreamRef.current
    ) {
      audioStreamRef.current.getTracks().forEach((track) => track.stop());
    }
    streamRef.current = null;
    audioStreamRef.current = null;
  };

  const pauseRecording = () => {
    if (!recordingActive || recordingPaused) return;
    if (recorderRef.current?.state === "recording") {
      recorderRef.current.pause();
    }
    if (recordTimerRef.current) window.clearInterval(recordTimerRef.current);
    recordTimerRef.current = null;
    if (recordRafRef.current) cancelAnimationFrame(recordRafRef.current);
    recordRafRef.current = null;
    setRecordingPaused(true);
    setStatusMessage("Recording paused.");
  };

  const resumeRecording = () => {
    if (!recordingActive || !recordingPaused) return;
    if (recorderRef.current?.state === "paused") {
      recorderRef.current.resume();
    }
    const loop = () => {
      drawCompositeRef.current?.();
      recordRafRef.current = requestAnimationFrame(loop);
    };
    recordRafRef.current = requestAnimationFrame(loop);
    const startTime = Date.now() - recordingDurationRef.current;
    if (recordTimerRef.current) window.clearInterval(recordTimerRef.current);
    recordTimerRef.current = window.setInterval(() => {
      const duration = Date.now() - startTime;
      recordingDurationRef.current = duration;
      setRecordingDuration(duration);
    }, 500);
    setRecordingPaused(false);
    setStatusMessage("Recording resumed.");
  };

  const handleRecordingToggle = () => {
    if (!sessionJoined) {
      setPrejoinOpen(true);
      return;
    }
    if (recordingActive) {
      stopRecording();
    } else {
      startRecording();
    }
  };

  const handleSlideSelect = (slideId: string) => {
    setCurrentSlideId(slideId);
  };

  const renderStroke = (stroke: Stroke) => {
    if (!boardMetrics) return null;
    const isFill = Boolean(stroke.fill);
    const tension = isFill
      ? 0
      : stroke.tool === "pen"
        ? 0.55
        : stroke.tool === "highlighter"
          ? 0.35
          : 0.2;
    return (
      <Line
        key={stroke.id}
        points={mapPointsToStage(stroke.points, boardMetrics)}
        stroke={isFill ? undefined : stroke.color}
        strokeWidth={isFill ? 0 : stroke.size * boardMetrics.scale}
        closed={stroke.closed}
        fill={isFill ? stroke.color : undefined}
        opacity={stroke.opacity}
        lineCap="round"
        lineJoin="round"
        tension={tension}
        globalCompositeOperation={
          stroke.tool === "eraser" ? "destination-out" : "source-over"
        }
      />
    );
  };

  const updateRecentColors = (nextColor: string) => {
    setRecentColors((prev) => {
      const next = [nextColor, ...prev.filter((c) => c !== nextColor)];
      return next.slice(0, 6);
    });
  };

  const applyColor = (nextColor: string) => {
    setColor(nextColor);
    setToolColors((prev) => ({ ...prev, [tool]: nextColor }));
    updateRecentColors(nextColor);
  };

  const getActivePresets = () => {
    if (tool === "pen") return penPresets;
    if (tool === "highlighter") return highlighterPresets;
    return eraserPresets;
  };

  const handlePresetClick = (index: number, event: React.MouseEvent) => {
    if (tool === "pen") {
      if (event.shiftKey) {
        setPenPresets((prev) =>
          prev.map((preset, i) => (i === index ? { color, size } : preset)),
        );
        setToolSizes((prev) => ({ ...prev, pen: size }));
        setToolColors((prev) => ({ ...prev, pen: color }));
        return;
      }
      const preset = penPresets[index];
      if (!preset) return;
      applyColor(preset.color);
      setSize(preset.size);
      setToolSizes((prev) => ({ ...prev, pen: preset.size }));
      setToolColors((prev) => ({ ...prev, pen: preset.color }));
      return;
    }
    if (tool === "highlighter") {
      if (event.shiftKey) {
        setHighlighterPresets((prev) =>
          prev.map((preset, i) => (i === index ? { color, size } : preset)),
        );
        setToolSizes((prev) => ({ ...prev, highlighter: size }));
        setToolColors((prev) => ({ ...prev, highlighter: color }));
        return;
      }
      const preset = highlighterPresets[index];
      if (!preset) return;
      applyColor(preset.color);
      setSize(preset.size);
      setToolSizes((prev) => ({ ...prev, highlighter: preset.size }));
      setToolColors((prev) => ({ ...prev, highlighter: preset.color }));
      return;
    }
    if (event.shiftKey) {
      setEraserPresets((prev) =>
        prev.map((preset, i) => (i === index ? { size } : preset)),
      );
      setToolSizes((prev) => ({ ...prev, eraser: size }));
      return;
    }
    const preset = eraserPresets[index];
    if (!preset) return;
    setSize(preset.size);
    setToolSizes((prev) => ({ ...prev, eraser: preset.size }));
  };

  const getRecordingMimeType = (profile: "efficient" | "editing") => {
    if (typeof MediaRecorder === "undefined") return undefined;
    const candidates =
      profile === "efficient"
        ? [
            "video/webm;codecs=av1",
            "video/webm;codecs=vp9",
            "video/webm;codecs=vp8",
          ]
        : [
            "video/mp4;codecs=avc1.42E01E",
            "video/mp4;codecs=avc1",
            "video/webm;codecs=vp9",
            "video/webm;codecs=vp8",
          ];
    return candidates.find((type) => MediaRecorder.isTypeSupported(type));
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <a className="logo" href="/">
            WT
          </a>
          <div>
            <div className="title">WieTeach</div>
            {/* <div className="subtitle">Creating Future</div> */}
          </div>
        </div>
        <div className="topbar-actions">
          <div className="av-header">
            <div className="av-group">
              <span className="tool-label">Camera</span>
              <select
                className="media-select"
                value={selectedCameraId}
                onChange={(event) => setSelectedCameraId(event.target.value)}
              >
                {cameraDevices.length === 0 && (
                  <option value="">No camera found</option>
                )}
                {cameraDevices.map((device, index) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || `Camera ${index + 1}`}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={`icon-btn ${webcamEnabled ? "active" : ""}`}
                onClick={toggleWebcam}
                aria-label={webcamEnabled ? "Disable camera" : "Enable camera"}
                title={webcamEnabled ? "Disable camera" : "Enable camera"}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <rect
                    x="3"
                    y="7"
                    width="13"
                    height="10"
                    rx="2"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                  <path
                    d="M16 10l5-3v10l-5-3"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {!webcamEnabled && (
                    <path
                      d="M4 4l16 16"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                  )}
                </svg>
              </button>
              <button
                type="button"
                className={`icon-btn ${camMuted ? "active" : ""}`}
                onClick={toggleCamMute}
                disabled={!webcamEnabled}
                aria-label={camMuted ? "Unmute camera" : "Mute camera"}
                title={camMuted ? "Unmute camera" : "Mute camera"}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <rect
                    x="3"
                    y="7"
                    width="13"
                    height="10"
                    rx="2"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                  <path
                    d="M16 10l5-3v10l-5-3"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {camMuted && (
                    <path
                      d="M4 4l16 16"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                  )}
                </svg>
              </button>
              <button
                type="button"
                className={`icon-btn ${webcamMirrored ? "active" : ""}`}
                onClick={() => setWebcamMirrored((prev) => !prev)}
                disabled={!webcamEnabled}
                aria-label="Flip camera"
                title="Flip camera"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M7 7h4M13 7h4M7 17h4M13 17h4"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <path
                    d="M9 9l-2 3 2 3"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M15 15l2-3-2-3"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </div>
            <div className="av-group">
              <span className="tool-label">Mic</span>
              <select
                className="media-select"
                value={selectedMicId}
                onChange={(event) => setSelectedMicId(event.target.value)}
              >
                {micDevices.length === 0 && (
                  <option value="">No microphone found</option>
                )}
                {micDevices.map((device, index) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || `Microphone ${index + 1}`}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={`icon-btn ${micEnabled ? "active" : ""}`}
                onClick={toggleMic}
                aria-label={
                  micEnabled ? "Disable microphone" : "Enable microphone"
                }
                title={micEnabled ? "Disable microphone" : "Enable microphone"}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <rect
                    x="9"
                    y="4"
                    width="6"
                    height="10"
                    rx="3"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                  <path
                    d="M5 11a7 7 0 0 0 14 0"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <path
                    d="M12 18v3"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  {!micEnabled && (
                    <path
                      d="M4 4l16 16"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                  )}
                </svg>
              </button>
              <button
                type="button"
                className={`icon-btn ${micMuted ? "active" : ""}`}
                onClick={toggleMicMute}
                disabled={!micEnabled}
                aria-label={micMuted ? "Unmute microphone" : "Mute microphone"}
                title={micMuted ? "Unmute microphone" : "Mute microphone"}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <rect
                    x="9"
                    y="4"
                    width="6"
                    height="10"
                    rx="3"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                  <path
                    d="M5 11a7 7 0 0 0 14 0"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <path
                    d="M12 18v3"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  {micMuted && (
                    <path
                      d="M4 4l16 16"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                  )}
                </svg>
              </button>
            </div>
            <div className="av-group">
              <span className="tool-label">Output</span>
              <select
                className="media-select"
                value={selectedOutputId}
                onChange={(event) => setSelectedOutputId(event.target.value)}
                disabled={!outputSupported}
              >
                {outputDevices.length === 0 && (
                  <option value="">Default output</option>
                )}
                {outputDevices.map((device, index) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || `Output ${index + 1}`}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="recording-profile">
            <span className="tool-label">Recording</span>
            <select
              className="media-select recording-select"
              value={recordingProfile}
              onChange={(event) =>
                setRecordingProfile(
                  event.target.value as "efficient" | "editing",
                )
              }
            >
              <option value="efficient">Efficient (AV1/VP9)</option>
              <option value="editing">Editing (VP8)</option>
            </select>
          </div>
          <button
            type="button"
            className="pill-btn primary"
            onClick={handleRecordingToggle}
          >
            {recordingActive ? "Stop Class" : "Start Class"}
          </button>
          {recordingActive && (
            <button
              type="button"
              className="icon-btn"
              onClick={recordingPaused ? resumeRecording : pauseRecording}
              aria-label={
                recordingPaused ? "Resume recording" : "Pause recording"
              }
              title={recordingPaused ? "Resume recording" : "Pause recording"}
            >
              {recordingPaused ? (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path d="M8 6l10 6-10 6V6z" fill="currentColor" />
                </svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <rect x="6" y="5" width="4" height="14" fill="currentColor" />
                  <rect
                    x="14"
                    y="5"
                    width="4"
                    height="14"
                    fill="currentColor"
                  />
                </svg>
              )}
            </button>
          )}
          {recordingActive && (
            <span className="recording-pill">
              ● {formatDuration(recordingDuration)}{" "}
              {recordingPaused
                ? "(paused)"
                : audioEnabled
                  ? ""
                  : "(video only)"}
            </span>
          )}
        </div>
      </header>

      <div className="workspace">
        {prejoinOpen && (
          <div className="prejoin-backdrop">
            <div className="prejoin-card">
              <div className="prejoin-header">
                <div>
                  <h2>Join the session</h2>
                  <div className="shortcut">
                    Check your camera and microphone before starting.
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setPrejoinOpen(false)}
                  aria-label="Close prejoin"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                    <path
                      d="M6 6l12 12M18 6l-12 12"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              </div>

              <div className="prejoin-body">
                <div className="prejoin-video">
                  <video ref={prejoinVideoRef} autoPlay muted playsInline />
                  {!webcamEnabled && (
                    <div className="prejoin-video-placeholder">
                      Enable camera to preview
                    </div>
                  )}
                </div>

                <div className="prejoin-controls">
                  <div className="media-section">
                    <strong>Camera</strong>
                    <select
                      className="media-select"
                      value={selectedCameraId}
                      onChange={(event) =>
                        setSelectedCameraId(event.target.value)
                      }
                    >
                      {cameraDevices.length === 0 && (
                        <option value="">No camera found</option>
                      )}
                      {cameraDevices.map((device, index) => (
                        <option key={device.deviceId} value={device.deviceId}>
                          {device.label || `Camera ${index + 1}`}
                        </option>
                      ))}
                    </select>
                    <div className="media-actions">
                      <button
                        type="button"
                        className="pill-btn"
                        onClick={toggleWebcam}
                      >
                        {webcamEnabled ? "Disable Cam" : "Enable Cam"}
                      </button>
                      <button
                        type="button"
                        className="pill-btn"
                        onClick={toggleCamMute}
                        disabled={!webcamEnabled}
                      >
                        {camMuted ? "Unmute Cam" : "Mute Cam"}
                      </button>
                    </div>
                  </div>

                  <div className="media-section">
                    <strong>Microphone</strong>
                    <select
                      className="media-select"
                      value={selectedMicId}
                      onChange={(event) => setSelectedMicId(event.target.value)}
                    >
                      {micDevices.length === 0 && (
                        <option value="">No microphone found</option>
                      )}
                      {micDevices.map((device, index) => (
                        <option key={device.deviceId} value={device.deviceId}>
                          {device.label || `Microphone ${index + 1}`}
                        </option>
                      ))}
                    </select>
                    <div className="media-actions">
                      <button
                        type="button"
                        className="pill-btn"
                        onClick={toggleMic}
                      >
                        {micEnabled ? "Disable Mic" : "Enable Mic"}
                      </button>
                      <button
                        type="button"
                        className="pill-btn"
                        onClick={toggleMicMute}
                        disabled={!micEnabled}
                      >
                        {micMuted ? "Unmute Mic" : "Mute Mic"}
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="prejoin-footer">
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => setPrejoinOpen(false)}
                >
                  Back
                </button>
                <button
                  type="button"
                  className="pill-btn primary"
                  onClick={() => {
                    setSessionJoined(true);
                    setPrejoinOpen(false);
                  }}
                >
                  Join Session
                </button>
              </div>
            </div>
          </div>
        )}
        <div className="board-wrapper">
          <div className="board-surface" ref={boardRef}>
            <span className="status-chip">{statusMessage}</span>
            {recordingActive && (
              <div
                className="recording-frame"
                style={
                  recordingFrame
                    ? {
                        left: recordingFrame.offsetX,
                        top: recordingFrame.offsetY,
                        width: recordingFrame.width,
                        height: recordingFrame.height,
                      }
                    : undefined
                }
              >
                <span className="recording-label">Recording</span>
              </div>
            )}
            {deck?.slides.length === 0 && (
              <div className="board-placeholder">
                Import a PDF or add a blank slide to start.
              </div>
            )}
            {webcamEnabled && (
              <div
                className="webcam-preview"
                style={{
                  left: webcamPosition.x,
                  top: webcamPosition.y,
                  width: webcamSize.width,
                  height: webcamSize.height,
                }}
                onPointerDown={handleWebcamPointerDown}
              >
                <video
                  ref={webcamVideoRef}
                  autoPlay
                  muted
                  playsInline
                  className="webcam-video"
                />
                <canvas ref={chromaDisplayRef} className="webcam-canvas" />
                <button
                  type="button"
                  className="webcam-close"
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleWebcam();
                  }}
                  aria-label="Close webcam"
                >
                  ✕
                </button>
                <button
                  type="button"
                  className="webcam-resize"
                  onPointerDown={handleWebcamResizeDown}
                  aria-label="Resize webcam"
                />
              </div>
            )}
            {currentSlide && boardMetrics && (
              <div className="stage-layer">
                <Stage
                  ref={stageRef}
                  width={boardSize.width}
                  height={boardSize.height}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerLeave={handlePointerUp}
                >
                  <Layer listening={false}>
                    {backgroundImage ? (
                      <KonvaImage
                        image={backgroundImage}
                        x={boardMetrics.offsetX}
                        y={boardMetrics.offsetY}
                        width={boardMetrics.width}
                        height={boardMetrics.height}
                      />
                    ) : (
                      <Rect
                        x={boardMetrics.offsetX}
                        y={boardMetrics.offsetY}
                        width={boardMetrics.width}
                        height={boardMetrics.height}
                        fill="#ffffff"
                      />
                    )}
                  </Layer>
                  <Layer>
                    {currentSlide.annotations.map((stroke) =>
                      renderStroke(stroke),
                    )}
                    {draftStroke && renderStroke(draftStroke)}
                    {cursorPoint &&
                      (tool === "pen" ||
                        tool === "highlighter" ||
                        tool === "eraser") && (
                        <Circle
                          x={cursorPoint.x}
                          y={cursorPoint.y}
                          radius={(size * boardMetrics.scale) / 2}
                          stroke="rgba(255,255,255,0.7)"
                          strokeWidth={1}
                          dash={
                            tool === "eraser" &&
                            (eraserMode === "free" || eraserMode === "element")
                              ? [4, 4]
                              : undefined
                          }
                        />
                      )}
                    {tool === "eraser" &&
                      eraserMode === "lasso" &&
                      lassoPoints.length > 3 && (
                        <Line
                          points={mapPointsToStage(lassoPoints, boardMetrics)}
                          stroke="rgba(255,255,255,0.8)"
                          strokeWidth={1.5}
                          dash={[6, 4]}
                          closed={false}
                        />
                      )}
                    {tool === "laser" &&
                      laserTrail
                        .reduce<{ x: number; y: number; t: number }[][]>(
                          (segments, point) => {
                            if (point.break || point.x < 0) {
                              if (segments[segments.length - 1].length > 0) {
                                segments.push([]);
                              }
                              return segments;
                            }
                            segments[segments.length - 1].push(point);
                            return segments;
                          },
                          [[]],
                        )
                        .filter((segment) => segment.length > 1)
                        .map((segment, index) => {
                          const age = Date.now() - segment[0].t;
                          const opacity = Math.max(0.3, 1 - age / 1500);
                          const laserStroke = hexToRgba(color, 0.9);
                          const laserGlow = hexToRgba(color, 1);
                          const tailWidth = Math.max(2, size * 0.5);
                          return (
                            <Line
                              key={`laser-${index}-${segment.length}`}
                              points={segment.flatMap((point) => [
                                point.x,
                                point.y,
                              ])}
                              stroke={laserStroke}
                              strokeWidth={tailWidth}
                              lineCap="round"
                              lineJoin="round"
                              tension={0.4}
                              shadowColor={laserGlow}
                              shadowBlur={Math.max(10, size * 2)}
                              opacity={opacity}
                            />
                          );
                        })}
                    {tool === "laser" && laserPoint && (
                      <Circle
                        x={laserPoint.x}
                        y={laserPoint.y}
                        radius={Math.max(6, size * 0.6)}
                        fill={hexToRgba(color, 0.95)}
                        shadowColor={hexToRgba(color, 1)}
                        shadowBlur={Math.max(14, size * 2)}
                      />
                    )}
                  </Layer>
                </Stage>
              </div>
            )}
          </div>
          <div
            className={`floating-ui ${docksMinimized ? "docks-minimized" : ""}`}
          >
            <div className="dock left-dock">
              <button
                type="button"
                className={`tool-btn dock-toggle ${docksMinimized ? "active" : ""}`}
                onClick={() => setDocksMinimized((prev) => !prev)}
                aria-label="Minimize docks"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M6 9l6 6 6-6"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                className="tool-btn"
                onClick={handleUndo}
                disabled={!canUndo}
                aria-label="Undo"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M9 9H4v-5"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M4 9a8 8 0 1 1 2.3 5.7"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                className="tool-btn"
                onClick={handleRedo}
                disabled={!canRedo}
                aria-label="Redo"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M15 9h5V4"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M20 9a8 8 0 1 0-2.3 5.7"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                className="tool-btn danger"
                onClick={handleClearAnnotations}
                aria-label="Clear annotations"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                className={`tool-btn ${settingsOpen ? "active" : ""}`}
                onClick={() =>
                  setSettingsOpen((prev) => {
                    const next = !prev;
                    if (next) setMenuOpen(false);
                    return next;
                  })
                }
                aria-label="Template settings"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M12 2l1.8 3.6 4.2.6-3 2.9.7 4.2L12 12.8 8.3 13.3 9 9.1 6 6.2l4.2-.6L12 2z"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                className="tool-btn secondary"
                onClick={() =>
                  setMenuOpen((prev) => {
                    const next = !prev;
                    if (next) setSettingsOpen(false);
                    return next;
                  })
                }
                aria-label="Import or export"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M6 12h12M6 6h12M6 18h12"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>

            <div className="dock bottom-dock">
              <button
                type="button"
                className={`tool-btn ${tool === "pen" ? "active" : ""}`}
                onClick={() => {
                  if (tool === "pen") {
                    setPenPanelOpen(true);
                    setToolPanelOpen(true);
                  } else {
                    setTool("pen");
                    setPenPanelOpen(false);
                    setToolPanelOpen(false);
                  }
                }}
                aria-label="Pen"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M4 20l4.5-1 9-9-3.5-3.5-9 9L4 20z"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                className={`tool-btn ${tool === "highlighter" ? "active" : ""}`}
                onClick={() => {
                  if (tool === "highlighter") {
                    setToolPanelOpen(true);
                  } else {
                    setTool("highlighter");
                    setToolPanelOpen(false);
                  }
                }}
                aria-label="Highlighter"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M4 18l6-6 4 4-6 6H4v-4z"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <path
                    d="M10 12l6-6 4 4-6 6"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                className={`tool-btn ${tool === "eraser" ? "active" : ""}`}
                onClick={() => {
                  if (tool === "eraser") {
                    setEraserPanelOpen(true);
                    setToolPanelOpen(true);
                  } else {
                    setTool("eraser");
                    setEraserPanelOpen(false);
                    setToolPanelOpen(false);
                  }
                }}
                aria-label="Eraser"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M4 15l6-6 6 6-4 4H6l-2-4z"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                className={`tool-btn ${tool === "laser" ? "active" : ""}`}
                onClick={() => {
                  if (tool === "laser") {
                    setToolPanelOpen(true);
                  } else {
                    setTool("laser");
                    setToolPanelOpen(false);
                  }
                }}
                aria-label="Laser pointer"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <circle
                    cx="12"
                    cy="12"
                    r="4"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                  <path
                    d="M12 2v4M12 18v4M2 12h4M18 12h4"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
              {tool !== "eraser" && (
                <>
                  <input
                    type="color"
                    className="color-input"
                    value={color}
                    onChange={(event) => applyColor(event.target.value)}
                    aria-label="Color"
                  />
                  <input
                    type="range"
                    min={2}
                    max={48}
                    value={size}
                    onChange={(event) => {
                      const nextSize = Number(event.target.value);
                      setSize(nextSize);
                      setToolSizes((prev) => ({ ...prev, [tool]: nextSize }));
                    }}
                    className="size-slider"
                    aria-label="Stroke size"
                  />
                </>
              )}
            </div>

            {toolPanelOpen && (
              <div className="dock tool-settings">
                {tool === "pen" ? (
                  penPanelOpen ? (
                    <div className="pen-panel">
                      <div className="pen-panel-header">
                        <span>Pen</span>
                        <button
                          type="button"
                          className="pen-panel-close"
                          onClick={() => {
                            setPenPanelOpen(false);
                            setToolPanelOpen(false);
                          }}
                          aria-label="Close pen panel"
                        >
                          ×
                        </button>
                      </div>
                      <div className="pen-panel-controls">
                        <input
                          type="range"
                          min={2}
                          max={48}
                          value={size}
                          onChange={(event) => {
                            const nextSize = Number(event.target.value);
                            setSize(nextSize);
                            setToolSizes((prev) => ({
                              ...prev,
                              pen: nextSize,
                            }));
                          }}
                          className="size-slider"
                          aria-label="Pen size"
                        />
                        <div className="pen-stepper">
                          <button
                            type="button"
                            onClick={() => {
                              const nextSize = clamp(size - 1, 2, 48);
                              setSize(nextSize);
                              setToolSizes((prev) => ({
                                ...prev,
                                pen: nextSize,
                              }));
                            }}
                            aria-label="Decrease size"
                          >
                            −
                          </button>
                          <span>{size}</span>
                          <button
                            type="button"
                            onClick={() => {
                              const nextSize = clamp(size + 1, 2, 48);
                              setSize(nextSize);
                              setToolSizes((prev) => ({
                                ...prev,
                                pen: nextSize,
                              }));
                            }}
                            aria-label="Increase size"
                          >
                            +
                          </button>
                        </div>
                      </div>
                      <div className="pen-size-presets">
                        {[2, 3, 4, 6, 10, 14].map((option) => (
                          <button
                            key={`pen-size-${option}`}
                            type="button"
                            className="pen-size-btn"
                            onClick={() => {
                              setSize(option);
                              setToolSizes((prev) => ({
                                ...prev,
                                pen: option,
                              }));
                            }}
                            aria-label={`Pen size ${option}`}
                          >
                            <span
                              className="preset-dot"
                              style={{
                                background: "#2b2f38",
                                width: Math.max(6, Math.min(18, option)),
                                height: Math.max(6, Math.min(18, option)),
                              }}
                            />
                          </button>
                        ))}
                      </div>
                      <div className="pen-panel-body">
                        <div className="pen-variants">
                          {[
                            { key: "pencil", label: "Pencil" },
                            { key: "brush", label: "Brush" },
                          ].map((variant) => (
                            <button
                              key={variant.key}
                              type="button"
                              className={`pen-variant ${
                                penVariant === variant.key ? "active" : ""
                              }`}
                              onClick={() =>
                                setPenVariant(
                                  variant.key as "pencil" | "brush" | "marker",
                                )
                              }
                              aria-label={variant.label}
                            >
                              <span className="pen-variant-icon">
                                {variant.key === "pencil" && (
                                  <svg
                                    width="34"
                                    height="34"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                  >
                                    <path
                                      d="M4 20l4.5-1 9-9-3.5-3.5-9 9L4 20z"
                                      stroke="currentColor"
                                      strokeWidth="1.5"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    />
                                  </svg>
                                )}
                                {variant.key === "brush" && (
                                  <svg
                                    width="34"
                                    height="34"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                  >
                                    <path
                                      d="M4 20c3-1 4-3 4-6 4 0 8-4 10-10l2 2c-6 2-10 6-10 10-3 0-5 1-6 4z"
                                      stroke="currentColor"
                                      strokeWidth="1.5"
                                      strokeLinecap="round"
                                    />
                                  </svg>
                                )}
                              </span>
                              <span className="pen-variant-label">
                                {variant.label}
                              </span>
                            </button>
                          ))}
                          <button
                            type="button"
                            className="pen-variant"
                            onClick={() => {
                              setTool("laser");
                              setToolPanelOpen(false);
                            }}
                            aria-label="Laser"
                          >
                            <span className="pen-variant-icon">
                              <svg
                                width="34"
                                height="34"
                                viewBox="0 0 24 24"
                                fill="none"
                              >
                                <circle
                                  cx="12"
                                  cy="12"
                                  r="4"
                                  stroke="currentColor"
                                  strokeWidth="1.5"
                                />
                                <path
                                  d="M12 2v4M12 18v4M2 12h4M18 12h4"
                                  stroke="currentColor"
                                  strokeWidth="1.5"
                                  strokeLinecap="round"
                                />
                              </svg>
                            </span>
                            <span className="pen-variant-label">Laser</span>
                          </button>
                        </div>
                        <div className="pen-colors">
                          {PEN_COLOR_GRID.map((swatch) => (
                            <button
                              key={swatch}
                              type="button"
                              className="pen-color"
                              style={{ background: swatch }}
                              onClick={() => applyColor(swatch)}
                              aria-label={`Color ${swatch}`}
                            />
                          ))}
                          {[0, 1, 2, 3].map((slot) => (
                            <button
                              key={`pen-custom-${slot}`}
                              type="button"
                              className="pen-color pen-color--custom"
                              onClick={() => penColorInputRef.current?.click()}
                              aria-label="Custom color"
                            >
                              +
                            </button>
                          ))}
                          <input
                            ref={penColorInputRef}
                            type="color"
                            value={color}
                            onChange={(event) => applyColor(event.target.value)}
                            aria-label="Custom pen color"
                            className="pen-color-input"
                          />
                        </div>
                      </div>
                    </div>
                  ) : null
                ) : tool === "eraser" ? (
                  eraserPanelOpen ? (
                    <div className="eraser-panel">
                      <div className="pen-panel-header">
                        <span>{eraserTitle}</span>
                        <button
                          type="button"
                          className="pen-panel-close"
                          onClick={() => {
                            setEraserPanelOpen(false);
                            setToolPanelOpen(false);
                          }}
                          aria-label="Close eraser panel"
                        >
                          ×
                        </button>
                      </div>
                      <div className="pen-panel-controls">
                        <input
                          type="range"
                          min={2}
                          max={48}
                          value={size}
                          onChange={(event) => {
                            const nextSize = Number(event.target.value);
                            setSize(nextSize);
                            setToolSizes((prev) => ({
                              ...prev,
                              eraser: nextSize,
                            }));
                          }}
                          className="size-slider"
                          aria-label="Eraser size"
                        />
                        <div className="pen-stepper">
                          <button
                            type="button"
                            onClick={() => {
                              const nextSize = clamp(size - 1, 2, 48);
                              setSize(nextSize);
                              setToolSizes((prev) => ({
                                ...prev,
                                eraser: nextSize,
                              }));
                            }}
                            aria-label="Decrease size"
                          >
                            −
                          </button>
                          <span>{size}</span>
                          <button
                            type="button"
                            onClick={() => {
                              const nextSize = clamp(size + 1, 2, 48);
                              setSize(nextSize);
                              setToolSizes((prev) => ({
                                ...prev,
                                eraser: nextSize,
                              }));
                            }}
                            aria-label="Increase size"
                          >
                            +
                          </button>
                        </div>
                      </div>
                      <div className="eraser-modes">
                        {[
                          { key: "free", label: "Free" },
                          { key: "element", label: "Element" },
                          { key: "lasso", label: "Lasso" },
                        ].map((mode) => (
                          <button
                            key={mode.key}
                            type="button"
                            className={`eraser-mode ${
                              eraserMode === mode.key ? "active" : ""
                            }`}
                            onClick={() =>
                              setEraserMode(
                                mode.key as "free" | "element" | "lasso",
                              )
                            }
                            aria-label={`${mode.label} erase`}
                          >
                            <span className="eraser-mode-icon">
                              {mode.key === "free" && (
                                <svg
                                  width="26"
                                  height="26"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                >
                                  <path
                                    d="M4 15l6-6 6 6-4 4H6l-2-4z"
                                    stroke="currentColor"
                                    strokeWidth="1.5"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                  />
                                </svg>
                              )}
                              {mode.key === "element" && (
                                <svg
                                  width="26"
                                  height="26"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                >
                                  <rect
                                    x="4"
                                    y="4"
                                    width="16"
                                    height="16"
                                    rx="3"
                                    stroke="currentColor"
                                    strokeWidth="1.5"
                                  />
                                  <path
                                    d="M8 12l3 3 5-5"
                                    stroke="currentColor"
                                    strokeWidth="1.5"
                                    strokeLinecap="round"
                                  />
                                </svg>
                              )}
                              {mode.key === "lasso" && (
                                <svg
                                  width="26"
                                  height="26"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                >
                                  <path
                                    d="M6 7c2-3 8-3 10 0 2 3-1 6-5 6-4 0-7-3-5-6z"
                                    stroke="currentColor"
                                    strokeWidth="1.5"
                                    strokeDasharray="3 3"
                                  />
                                </svg>
                              )}
                            </span>
                            <span className="eraser-mode-label">
                              {mode.label}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null
                ) : (
                  <>
                    <div className="preset-group">
                      <span className="tool-label">Presets</span>
                      {getActivePresets().map((preset: any, index: number) => (
                        <button
                          key={`${tool}-preset-${index}`}
                          type="button"
                          className="preset-btn"
                          onClick={(event) => handlePresetClick(index, event)}
                          aria-label={`Preset ${index + 1}`}
                          title="Click to apply, Shift+click to save"
                        >
                          <span
                            className="preset-dot"
                            style={{
                              background:
                                tool === "eraser" ? "#d6d9e4" : preset.color,
                              width: Math.max(6, Math.min(18, preset.size)),
                              height: Math.max(6, Math.min(18, preset.size)),
                            }}
                          />
                        </button>
                      ))}
                    </div>
                    {tool !== "eraser" && (
                      <div className="preset-group">
                        <span className="tool-label">Recent</span>
                        <div className="recent-colors">
                          {recentColors.map((recent) => (
                            <button
                              key={recent}
                              type="button"
                              className="preset-btn"
                              onClick={() => applyColor(recent)}
                              aria-label={`Color ${recent}`}
                            >
                              <span
                                className="preset-dot"
                                style={{
                                  background: recent,
                                  width: 14,
                                  height: 14,
                                }}
                              />
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    <button
                      type="button"
                      className="tool-panel-close"
                      onClick={() => setToolPanelOpen(false)}
                      aria-label="Close presets panel"
                    >
                      ×
                    </button>
                  </>
                )}
              </div>
            )}

            <div className="dock slide-nav">
              <button
                type="button"
                className="tool-btn"
                onClick={() => goToSlide(currentSlideIndex - 1)}
                disabled={!canGoPrev}
                aria-label="Previous slide"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M15 18l-6-6 6-6"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                className="count-btn"
                onClick={() => setDrawerOpen((prev) => !prev)}
                aria-label="Toggle slides drawer"
              >
                {currentSlideIndex >= 0
                  ? `${currentSlideIndex + 1} / ${deck?.slides.length ?? 0}`
                  : "0 / 0"}
              </button>
              <button
                type="button"
                className="tool-btn"
                onClick={() => goToSlide(currentSlideIndex + 1)}
                disabled={!canGoNext}
                aria-label="Next slide"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M9 6l6 6-6 6"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                className="tool-btn secondary"
                onClick={handleAddBlank}
                aria-label="Add blank slide"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M12 5v14M5 12h14"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>

            {settingsOpen && (
              <div className="settings-panel">
                <div className="settings-title">Slide template</div>
                <div className="template-preview">
                  {slideTemplate ? (
                    <img
                      src={
                        slideTemplate.thumbnailDataUrl ?? slideTemplate.dataUrl
                      }
                      alt="Template preview"
                    />
                  ) : (
                    <div className="template-empty">No template loaded</div>
                  )}
                </div>
                <div className="template-meta">
                  <span>{slideTemplate?.name ?? "Default template"}</span>
                  {slideTemplate && (
                    <span>
                      {slideTemplate.width}×{slideTemplate.height}
                    </span>
                  )}
                </div>
                <div className="settings-actions">
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => templateInputRef.current?.click()}
                  >
                    Upload template
                  </button>
                  <button
                    type="button"
                    className="menu-item"
                    onClick={handleResetTemplate}
                  >
                    Reset default
                  </button>
                </div>
              </div>
            )}

            {menuOpen && (
              <div className="menu-panel">
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    fileInputRef.current?.click();
                  }}
                >
                  Import PDF
                </button>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    handleExportPdf();
                  }}
                >
                  Export Annotated PDF
                </button>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    handleExportAnnotations();
                  }}
                >
                  Export Annotations JSON
                </button>
              </div>
            )}
          </div>
        </div>

        <aside className={`drawer ${drawerOpen ? "open" : ""}`}>
          <div className="drawer-header">
            <div>
              <h3>Slides</h3>
              <div className="shortcut">Drag to reorder</div>
            </div>
            <div className="drawer-header-actions">
              <button
                type="button"
                className="icon-btn"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close slides"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M6 6l12 12M18 6l-12 12"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf"
            hidden
            onChange={handleFileChange}
          />
          <input
            ref={templateInputRef}
            type="file"
            accept="image/*"
            hidden
            onChange={handleTemplateChange}
          />

          <div className="drawer-section drawer-section--slides">
            <div className="selection-bar">
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={
                    deck?.slides.length
                      ? selectedCount === deck.slides.length
                      : false
                  }
                  onChange={handleToggleSelectAll}
                />
                Select All
              </label>
              <button
                type="button"
                className="icon-btn"
                onClick={handleDeleteSelected}
                aria-label="Delete selected slides"
                disabled={selectedCount === 0}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
              <span className="shortcut">{selectedCount} selected</span>
            </div>
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleReorder}
            >
              <SortableContext
                items={deck?.slides.map((slide) => slide.id) ?? []}
                strategy={verticalListSortingStrategy}
              >
                <div className="slide-list">
                  {deck?.slides.map((slide, index) => (
                    <SortableSlideCard
                      key={slide.id}
                      slide={slide}
                      index={index}
                      active={slide.id === currentSlideId}
                      onSelect={() => handleSlideSelect(slide.id)}
                      onDelete={() => handleDeleteById(slide.id)}
                      selected={selectedSlideIds.has(slide.id)}
                      onToggleSelect={(checked) =>
                        handleToggleSlideSelection(slide.id, checked)
                      }
                    />
                  ))}
                  {deck?.slides.length === 0 && (
                    <div className="shortcut">No slides yet.</div>
                  )}
                  {deck?.slides.length !== 0 && (
                    <button
                      type="button"
                      className="slide-add"
                      onClick={handleAddBlank}
                      aria-label="Add blank slide"
                    >
                      +
                    </button>
                  )}
                </div>
              </SortableContext>
            </DndContext>
          </div>
        </aside>
      </div>
    </div>
  );
}
