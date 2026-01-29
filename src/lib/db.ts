import { openDB, DBSchema } from "idb";
import type { Deck, RecordingEntry } from "./types";

interface TeachingPortalDB extends DBSchema {
  app: {
    key: "deck";
    value: Deck;
  };
  recordings: {
    key: string;
    value: RecordingEntry;
  };
}

const DB_NAME = "teaching-portal";
const DB_VERSION = 1;
const LOCAL_STORAGE_KEY = "teaching-portal:deck";

let dbPromise: ReturnType<typeof openDB<TeachingPortalDB>> | null = null;

function getDb() {
  if (!dbPromise) {
    dbPromise = openDB<TeachingPortalDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains("app")) {
          db.createObjectStore("app");
        }
        if (!db.objectStoreNames.contains("recordings")) {
          db.createObjectStore("recordings");
        }
      },
    });
  }
  return dbPromise;
}

export async function saveDeck(deck: Deck) {
  try {
    const db = await getDb();
    await db.put("app", deck, "deck");
  } catch (error) {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(deck));
    }
  }
}

export async function loadDeck(): Promise<Deck | null> {
  try {
    const db = await getDb();
    const deck = await db.get("app", "deck");
    return deck ?? null;
  } catch (error) {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Deck;
  }
}

export async function saveRecording(recording: RecordingEntry) {
  try {
    const db = await getDb();
    await db.put("recordings", recording, recording.id);
  } catch (error) {
    // Best-effort: recordings are large; skip if storage fails.
  }
}

export async function updateRecordingNotes(id: string, notes: string) {
  try {
    const db = await getDb();
    const existing = await db.get("recordings", id);
    if (!existing) return;
    await db.put(
      "recordings",
      { ...existing, notes },
      id
    );
  } catch (error) {
    // Best-effort
  }
}

export async function listRecordings(): Promise<RecordingEntry[]> {
  try {
    const db = await getDb();
    return await db.getAll("recordings");
  } catch (error) {
    return [];
  }
}

export async function deleteRecording(id: string) {
  try {
    const db = await getDb();
    await db.delete("recordings", id);
  } catch (error) {
    // Best-effort
  }
}
