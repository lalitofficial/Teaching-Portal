"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
// Konva keeps background + annotations in layered canvases with solid pointer support.
import { Stage, Layer, Line, Rect, Image as KonvaImage, Circle } from "react-konva";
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
  DEFAULT_SLIDE_SIZE,
  pushHistory,
  redoSlide,
  undoSlide,
} from "@/lib/utils";
import { loadDeck, listRecordings, saveDeck, saveRecording } from "@/lib/db";
import { loadPdfDocument, renderPdfPage } from "@/lib/pdf";

const TARGET_RENDER_WIDTH = 1600;
const THUMB_WIDTH = 240;

type BoardMetrics = {
  scale: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
};

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function computeFit(
  containerWidth: number,
  containerHeight: number,
  slideWidth: number,
  slideHeight: number
): BoardMetrics {
  const scale = Math.min(containerWidth / slideWidth, containerHeight / slideHeight);
  const width = slideWidth * scale;
  const height = slideHeight * scale;
  const offsetX = (containerWidth - width) / 2;
  const offsetY = (containerHeight - height) / 2;
  return { scale, offsetX, offsetY, width, height };
}

function mapPointsToStage(
  points: number[],
  metrics: BoardMetrics
): number[] {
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

function SortableSlideCard({
  slide,
  index,
  active,
  onSelect,
}: {
  slide: Slide;
  index: number;
  active: boolean;
  onSelect: () => void;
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

  return (
    <button
      type="button"
      ref={setNodeRef}
      style={style}
      className={`slide-card ${active ? "active" : ""}`}
      onClick={onSelect}
      {...attributes}
      {...listeners}
    >
      <div className="slide-thumbnail">
        {slide.thumbnailDataUrl ? (
          <img src={slide.thumbnailDataUrl} alt={slide.title} />
        ) : (
          <span>{slide.type === "blank" ? "Blank" : "Slide"}</span>
        )}
      </div>
      <div className="slide-meta">
        <span>Slide {index + 1}</span>
        <span>{slide.type === "blank" ? "Blank" : "PDF"}</span>
      </div>
    </button>
  );
}

export default function TeachingPortalPage() {
  const [deck, setDeck] = useState<Deck | null>(null);
  const [currentSlideId, setCurrentSlideId] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState("#1c1c24");
  const [size, setSize] = useState(6);
  const [statusMessage, setStatusMessage] = useState("Ready");
  const [isImporting, setIsImporting] = useState(false);
  const [draftStroke, setDraftStroke] = useState<Stroke | null>(null);
  const [laserPoint, setLaserPoint] = useState<{ x: number; y: number } | null>(
    null
  );
  const [recordings, setRecordings] = useState<RecordingView[]>([]);
  const [recordingActive, setRecordingActive] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [audioEnabled, setAudioEnabled] = useState(true);

  const stageRef = useRef<any>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recordTimerRef = useRef<number | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const draftStrokeRef = useRef<Stroke | null>(null);
  const recordingDurationRef = useRef(0);

  const boardSize = useResizeObserver(boardRef);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    })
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
      currentSlide.baseHeight
    );
  }, [currentSlide, boardSize]);

  const backgroundImage = useImage(currentSlide?.backgroundDataUrl);

  const canUndo = Boolean(currentSlide?.undoStack.length);
  const canRedo = Boolean(currentSlide?.redoStack.length);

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
        url: URL.createObjectURL(entry.blob),
      }));
      setRecordings(withUrls);
    });
    return () => {
      mounted = false;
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

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (!deck) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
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
      if (event.key.toLowerCase() === "b") setTool("pen");
      if (event.key.toLowerCase() === "h") setTool("highlighter");
      if (event.key.toLowerCase() === "e") setTool("eraser");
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
    const newSlide = createBlankSlide();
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

  const handleDelete = () => {
    if (!deck || !currentSlide) return;
    const confirmDelete = window.confirm("Delete this slide? This cannot be undone.");
    if (!confirmDelete) return;
    updateDeck((prev) => {
      const slides = prev.slides.filter((slide) => slide.id !== currentSlide.id);
      return { ...prev, slides };
    });
    if (deck.slides.length === 1) {
      setCurrentSlideId(null);
    } else {
      const nextIndex = Math.min(currentSlideIndex, deck.slides.length - 2);
      setCurrentSlideId(deck.slides[nextIndex]?.id ?? null);
    }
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
      setStatusMessage("Failed to import PDF.");
    } finally {
      setIsImporting(false);
    }
  };

  const handleFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;
    await handlePdfImport(file);
    event.target.value = "";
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
  };

  const handlePointerDown = (event: any) => {
    if (!currentSlide || !boardMetrics) return;
    const stage = stageRef.current?.getStage();
    const pointer = stage?.getPointerPosition();
    if (!pointer) return;

    if (tool === "laser") {
      setLaserPoint(pointer);
      return;
    }

    const baseX = clamp(
      (pointer.x - boardMetrics.offsetX) / boardMetrics.scale,
      0,
      currentSlide.baseWidth
    );
    const baseY = clamp(
      (pointer.y - boardMetrics.offsetY) / boardMetrics.scale,
      0,
      currentSlide.baseHeight
    );

    const stroke = buildStroke(tool, color, size, [baseX, baseY]);
    draftStrokeRef.current = stroke;
    setDraftStroke(stroke);
  };

  const handlePointerMove = () => {
    if (!currentSlide || !boardMetrics) return;
    const stage = stageRef.current?.getStage();
    const pointer = stage?.getPointerPosition();
    if (!pointer) return;

    if (tool === "laser") {
      setLaserPoint(pointer);
      return;
    }

    if (!draftStrokeRef.current) return;

    const baseX = clamp(
      (pointer.x - boardMetrics.offsetX) / boardMetrics.scale,
      0,
      currentSlide.baseWidth
    );
    const baseY = clamp(
      (pointer.y - boardMetrics.offsetY) / boardMetrics.scale,
      0,
      currentSlide.baseHeight
    );

    draftStrokeRef.current.points.push(baseX, baseY);
    setDraftStroke({ ...draftStrokeRef.current, points: [...draftStrokeRef.current.points] });
  };

  const handlePointerUp = () => {
    if (draftStrokeRef.current) {
      addAnnotationStroke(draftStrokeRef.current);
      draftStrokeRef.current = null;
      setDraftStroke(null);
    }
    setLaserPoint(null);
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
        ctx.stroke();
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
    const blob = new Blob([pdfBytes], { type: "application/pdf" });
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
    const canvas = stage.container().querySelector("canvas") as HTMLCanvasElement;
    if (!canvas) return;

    const stream = canvas.captureStream(30);
    let audioStream: MediaStream | null = null;
    try {
      audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioStream.getAudioTracks().forEach((track) => stream.addTrack(track));
      setAudioEnabled(true);
    } catch (error) {
      setAudioEnabled(false);
    }

    streamRef.current = stream;
    audioStreamRef.current = audioStream;

    const recorder = new MediaRecorder(stream, {
      mimeType: MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
        ? "video/webm;codecs=vp9"
        : "video/webm",
    });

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
      const entry = {
        id: crypto.randomUUID(),
        createdAt: Date.now(),
        duration,
        filename: `teaching-session-${Date.now()}.webm`,
        blob,
      };
      setRecordings((prev) => [{ ...entry, url }, ...prev]);
      saveRecording(entry);
      setStatusMessage("Recording saved.");
    };

    recorderRef.current = recorder;
    recorder.start();

    setRecordingActive(true);
    const startTime = Date.now();
    setRecordingDuration(0);
    recordingDurationRef.current = 0;
    setStatusMessage("Recording started.");

    if (recordTimerRef.current) window.clearInterval(recordTimerRef.current);
    recordTimerRef.current = window.setInterval(() => {
      const duration = Date.now() - startTime;
      recordingDurationRef.current = duration;
      setRecordingDuration(duration);
    }, 500);
  };

  const stopRecording = () => {
    if (!recordingActive) return;
    recorderRef.current?.stop();
    recorderRef.current = null;
    setRecordingActive(false);
    if (recordTimerRef.current) window.clearInterval(recordTimerRef.current);
    recordTimerRef.current = null;

    streamRef.current?.getTracks().forEach((track) => track.stop());
    audioStreamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    audioStreamRef.current = null;
  };

  const handleRecordingToggle = () => {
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
    return (
      <Line
        key={stroke.id}
        points={mapPointsToStage(stroke.points, boardMetrics)}
        stroke={stroke.color}
        strokeWidth={stroke.size * boardMetrics.scale}
        opacity={stroke.opacity}
        lineCap="round"
        lineJoin="round"
        tension={0.45}
        globalCompositeOperation={
          stroke.tool === "eraser" ? "destination-out" : "source-over"
        }
      />
    );
  };

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <div className="logo">TP</div>
          <div>
            <div className="title">Teaching Portal</div>
            <div className="subtitle">
              Import PDFs, annotate slides, and record sessions.
            </div>
          </div>
        </div>
        <div className="toolbar">
          <div className="toolbar-group">
            <button
              type="button"
              className={`tool-btn ${tool === "pen" ? "active" : ""}`}
              onClick={() => setTool("pen")}
            >
              Pen (B)
            </button>
            <button
              type="button"
              className={`tool-btn ${tool === "highlighter" ? "active" : ""}`}
              onClick={() => setTool("highlighter")}
            >
              Highlighter (H)
            </button>
            <button
              type="button"
              className={`tool-btn ${tool === "eraser" ? "active" : ""}`}
              onClick={() => setTool("eraser")}
            >
              Eraser (E)
            </button>
            <button
              type="button"
              className={`tool-btn ${tool === "laser" ? "active" : ""}`}
              onClick={() => setTool("laser")}
            >
              Laser
            </button>
          </div>

          <div className="toolbar-group">
            <label>
              Color
              <input
                type="color"
                value={color}
                onChange={(event) => setColor(event.target.value)}
              />
            </label>
            <label>
              Size
              <input
                type="range"
                min={2}
                max={24}
                value={size}
                onChange={(event) => setSize(Number(event.target.value))}
              />
            </label>
          </div>

          <div className="toolbar-group">
            <button
              type="button"
              className="tool-btn"
              onClick={handleUndo}
              disabled={!canUndo}
            >
              Undo
            </button>
            <button
              type="button"
              className="tool-btn"
              onClick={handleRedo}
              disabled={!canRedo}
            >
              Redo
            </button>
            <button
              type="button"
              className="tool-btn secondary"
              onClick={handleClearAnnotations}
            >
              Clear
            </button>
          </div>

          <div className="toolbar-group">
            <button
              type="button"
              className="tool-btn primary"
              onClick={handleRecordingToggle}
            >
              {recordingActive ? "Stop" : "Record"}
            </button>
            {recordingActive && (
              <span className="recording-pill">
                ● {formatDuration(recordingDuration)}
              </span>
            )}
          </div>
        </div>
      </header>

      <div className="main">
        <aside className="panel">
          <div>
            <h3>Slides</h3>
            <div className="shortcut">Drag to reorder</div>
          </div>

          <div className="toolbar-group">
            <button
              type="button"
              className="tool-btn"
              onClick={() => fileInputRef.current?.click()}
              disabled={isImporting}
            >
              Import PDF
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf"
              hidden
              onChange={handleFileChange}
            />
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
                  />
                ))}
                {deck?.slides.length === 0 && (
                  <div className="shortcut">No slides yet.</div>
                )}
              </div>
            </SortableContext>
          </DndContext>
        </aside>

        <section className="board">
          <div className="board-surface" ref={boardRef}>
            {deck?.slides.length === 0 && (
              <div className="board-placeholder">
                Import a PDF or add a blank slide to start.
              </div>
            )}
            {currentSlide && boardMetrics && (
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
                  {currentSlide.annotations.map((stroke) => renderStroke(stroke))}
                  {draftStroke && renderStroke(draftStroke)}
                  {tool === "laser" && laserPoint && (
                    <Circle
                      x={laserPoint.x}
                      y={laserPoint.y}
                      radius={12}
                      fill="rgba(255, 99, 72, 0.6)"
                      shadowColor="rgba(255, 99, 72, 0.9)"
                      shadowBlur={20}
                    />
                  )}
                </Layer>
              </Stage>
            )}
          </div>
          <div className="statusbar">
            <div>{statusMessage}</div>
            <div>
              {currentSlideIndex >= 0
                ? `Slide ${currentSlideIndex + 1} of ${deck?.slides.length ?? 0}`
                : "No slide selected"}
            </div>
          </div>
        </section>

        <aside className="panel right">
          <div>
            <h3>Slide Actions</h3>
            <div className="shortcut">Keep IDs stable when reordering.</div>
          </div>
          <div className="action-list">
            <button type="button" className="tool-btn" onClick={handleAddBlank}>
              Add Blank Slide
            </button>
            <button type="button" className="tool-btn" onClick={handleDuplicate}>
              Duplicate Slide
            </button>
            <button type="button" className="tool-btn danger" onClick={handleDelete}>
              Delete Slide
            </button>
          </div>

          <div>
            <h3>Export</h3>
            <div className="action-list">
              <button type="button" className="tool-btn" onClick={handleExportPdf}>
                Export Annotated PDF
              </button>
              <button
                type="button"
                className="tool-btn"
                onClick={handleExportAnnotations}
              >
                Export Annotations JSON
              </button>
            </div>
          </div>

          <div>
            <h3>Recordings</h3>
            <div className="shortcut">
              {recordingActive
                ? `Recording ${audioEnabled ? "(mic on)" : "(video only)"}`
                : "Saved locally in your browser."}
            </div>
            <div className="recording-list">
              {recordings.length === 0 && (
                <div className="shortcut">No recordings yet.</div>
              )}
              {recordings.map((recording) => (
                <div key={recording.id} className="recording-item">
                  <strong>{new Date(recording.createdAt).toLocaleString()}</strong>
                  <span className="shortcut">
                    Duration {formatDuration(recording.duration)}
                  </span>
                  <video controls src={recording.url} />
                  <div className="recording-actions">
                    <a href={recording.url} download={recording.filename}>
                      Download
                    </a>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
