"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { deleteRecording, listRecordings } from "@/lib/db";
import type { RecordingView } from "@/lib/types";

function formatDuration(durationMs: number) {
  const totalSeconds = Math.floor(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes.toString().padStart(2, "0")}:${seconds
    .toString()
    .padStart(2, "0")}`;
}

export default function DashboardPage() {
  const [recordings, setRecordings] = useState<RecordingView[]>([]);
  const [query, setQuery] = useState("");

  useEffect(() => {
    let mounted = true;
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

  const totals = useMemo(() => {
    const totalDuration = recordings.reduce((sum, r) => sum + r.duration, 0);
    return {
      count: recordings.length,
      duration: formatDuration(totalDuration),
    };
  }, [recordings]);

  const filteredRecordings = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    const sorted = [...recordings].sort((a, b) => b.createdAt - a.createdAt);
    if (!normalized) return sorted;
    return sorted.filter((recording) => {
      const title = recording.title ?? "";
      const created = new Date(recording.createdAt).toLocaleString();
      return (
        title.toLowerCase().includes(normalized) ||
        recording.filename.toLowerCase().includes(normalized) ||
        created.toLowerCase().includes(normalized)
      );
    });
  }, [recordings, query]);

  const handleDelete = async (id: string) => {
    const confirmDelete = window.confirm("Delete this recording? This cannot be undone.");
    if (!confirmDelete) return;
    const target = recordings.find((item) => item.id === id);
    if (target?.url) {
      URL.revokeObjectURL(target.url);
    }
    await deleteRecording(id);
    setRecordings((prev) => prev.filter((item) => item.id !== id));
  };

  return (
    <div className="dashboard">
      <header className="dashboard-header">
        <div>
          <h1>WieTeach</h1>
          <p>Recordings, notes, and session launches.</p>
        </div>
        <Link className="pill-btn primary" href="/class">
          New Recording
        </Link>
      </header>

      <section className="dashboard-summary">
        <div className="summary-card">
          <div className="summary-label">Total recordings</div>
          <div className="summary-value">{totals.count}</div>
        </div>
        <div className="summary-card">
          <div className="summary-label">Total duration</div>
          <div className="summary-value">{totals.duration}</div>
        </div>
      </section>

      <section className="dashboard-list">
        <div className="section-header">
          <h2>Recordings</h2>
          <input
            className="search-input"
            type="search"
            placeholder="Search recordings"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        {filteredRecordings.length === 0 && (
          <div className="empty-state">No recordings yet.</div>
        )}
        <div className="recording-grid">
          {filteredRecordings.map((recording) => (
            <div className="recording-card" key={recording.id}>
              <video className="recording-video" controls src={recording.url} />
              <div className="recording-meta">
                <strong>{recording.title ?? new Date(recording.createdAt).toLocaleString()}</strong>
                <span className="shortcut">
                  Duration {formatDuration(recording.duration)}
                </span>
              </div>
              <div className="recording-actions">
                <a
                  className="pill-btn"
                  href={recording.url}
                  download={recording.filename}
                >
                  Download
                </a>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => handleDelete(recording.id)}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
