"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { Clock, Check, ImagePlus, Lightbulb, Loader2, NotebookPen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, apiOperation, AuthError } from "@/lib/api";
import { useLogicalDay } from "@/components/app-shell/logical-day-provider";
import { createRequestGate } from "@/lib/request-generation";
import { clearDateDraft, loadDateDraft, saveDateDraft } from "@/lib/date-drafts";
import { createSourceId, DAILY_UPDATED_EVENT, type DailyUpdatedDetail } from "@/lib/content-events";
import { parseDailyNotes, type DailyNote } from "@/lib/markdown-utils";
import { compressImage } from "@/lib/image-compress";
import { MarkdownRenderer } from "@/components/markdown-renderer";

interface JottingsCardProps {
  initialNotes?: {
    notes: DailyNote[];
    dailyExists: boolean;
  };
}

/** The note an upload should attach to: first-line text + occurrence index
 *  among notes sharing the same time+text (disambiguates duplicates). */
function noteAnchor(notes: DailyNote[], index: number) {
  const note = notes[index];
  const text = note.text.split("\n")[0];
  const occurrence = notes
    .slice(0, index + 1)
    .filter(
      (n) => n.time === note.time && n.text.split("\n")[0] === text
    ).length - 1;
  return { time: note.time, text, occurrence };
}

async function fileToBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export function JottingsCard({ initialNotes }: JottingsCardProps = {}) {
  const { viewDate: date } = useLogicalDay();
  const [sourceId] = useState(createSourceId);
  const gateRef = useRef(createRequestGate());
  const dateRef = useRef(date);
  const [notes, setNotes] = useState<DailyNote[]>(() => initialNotes?.notes ?? []);
  const [dailySha, setDailySha] = useState<string | null>(null);
  const [loading, setLoading] = useState(!initialNotes);
  const [noteText, setNoteText] = useState("");
  const [acting, setActing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingAnchorRef = useRef<{ time: string; text: string; occurrence: number } | null>(null);

  useEffect(() => {
    dateRef.current = date;
  }, [date]);

  // ── Fetch ───────────────────────────────────────────
  const fetchNotes = useCallback(async () => {
    const requestDate = date;
    const token = gateRef.current.begin();
    try {
      const res = await apiFetch(`/api/daily?date=${requestDate}`);
      const data = await res.json();
      if (!gateRef.current.isLatest(token) || dateRef.current !== requestDate) return;
      if (data.ok) {
        setNotes(data.notes ?? []);
        setDailySha(data.exists ? data.sha ?? null : null);
      }
    } catch (err) {
      if (gateRef.current.isLatest(token) && dateRef.current === requestDate && !(err instanceof AuthError)) {
        setError("Network error");
      }
    } finally {
      if (gateRef.current.isLatest(token) && dateRef.current === requestDate) setLoading(false);
    }
  }, [date]);

  useEffect(() => {
    gateRef.current.cancel();
    const resetTimer = setTimeout(() => {
      setNotes([]);
      setDailySha(null);
      setLoading(true);
      setNoteText(loadDateDraft("jottings-note", date));
    }, 0);
    const initialFetchTimer = setTimeout(() => void fetchNotes(), 0);

    // Refresh when another component modifies the daily journal
    function handleDailyUpdate(event: Event) {
      const detail = (event as CustomEvent<DailyUpdatedDetail>).detail;
      if (detail?.sourceId === sourceId) return;
      if (
        detail?.date === date &&
        typeof detail.content === "string" &&
        typeof detail.sha === "string" &&
        typeof detail.path === "string"
      ) {
        setNotes(parseDailyNotes(detail.content));
        setDailySha(detail.sha || null);
        return;
      }
      if (detail?.date === date) void fetchNotes();
    }
    window.addEventListener(DAILY_UPDATED_EVENT, handleDailyUpdate);
    return () => {
      if (resetTimer) clearTimeout(resetTimer);
      if (initialFetchTimer) clearTimeout(initialFetchTimer);
      window.removeEventListener(DAILY_UPDATED_EVENT, handleDailyUpdate);
    };
  }, [date, fetchNotes, sourceId]);

  // ── Add note ────────────────────────────────────────
  async function handleAddNote() {
    const text = noteText.trim();
    if (!text || acting) return;
    const requestDate = date;

    setActing(true);
    setError(null);
    try {
      const result = await apiOperation(
        "addNote",
        { content: text },
        { targetDate: requestDate, baseRevision: dailySha },
      );
      if (dateRef.current !== requestDate) return;
      if (result.ok) {
        const content = String(result.result?.content ?? "");
        const sha = String(result.result?.sha ?? "");
        const path = String(result.result?.path ?? "");
        setNoteText("");
        clearDateDraft("jottings-note", date);
        setDailySha(sha || null);
        setNotes(parseDailyNotes(content));
        window.dispatchEvent(
          new CustomEvent<DailyUpdatedDetail>(DAILY_UPDATED_EVENT, {
            detail: { sourceId, date, path, sha, content },
          })
        );
      } else if (result.state === "pending_verification") {
        setError("结果待确认，请刷新核对");
      } else {
        setError(result.error ?? "Failed to add note");
      }
    } catch (err) {
      if (!(err instanceof AuthError)) setError("Network error");
    } finally {
      setActing(false);
    }
  }

  // ── Attach image to a note ─────────────────────────
  const handleAttach = useCallback(
    async (anchor: { time: string; text: string; occurrence: number }, file: File) => {
      const key = `${anchor.time}|${anchor.text}|${anchor.occurrence}`;
      const requestDate = date;
      setUploadingKey(key);
      setError(null);
      try {
        const uploadFile = await compressImage(file);
        const imageBase64 = await fileToBase64(uploadFile);
        const result = await apiOperation(
          "attachImage",
          {
            time: anchor.time,
            text: anchor.text,
            occurrence: anchor.occurrence,
            imageBase64,
          },
          { targetDate: requestDate, baseRevision: dailySha },
        );
        if (dateRef.current !== requestDate) return;
        if (result.ok) {
          const content = String(result.result?.content ?? "");
          const sha = String(result.result?.sha ?? "");
          const path = String(result.result?.path ?? "");
          setDailySha(sha || null);
          setNotes(parseDailyNotes(content));
          window.dispatchEvent(
            new CustomEvent<DailyUpdatedDetail>(DAILY_UPDATED_EVENT, {
              detail: { sourceId, date, path, sha, content },
            })
          );
        } else if (result.state === "pending_verification") {
          setError("结果待确认，请刷新核对");
        } else {
          setError(result.error ?? "图片附加失败");
        }
      } catch (err) {
        if (!(err instanceof AuthError)) {
          setError(err instanceof Error ? err.message : "图片上传失败");
        }
      } finally {
        setUploadingKey(null);
      }
    },
    [date, dailySha, sourceId]
  );

  function handleInduct(index: number) {
    const note = notes[index];
    const text = note.text.split("\n")[0];
    window.dispatchEvent(
      new CustomEvent("insight:induct", {
        detail: { statement: text, origin: { date, time: note.time } },
      })
    );
  }

  function handlePickFile(index: number) {
    if (uploadingKey) return;
    pendingAnchorRef.current = noteAnchor(notes, index);
    fileInputRef.current?.click();
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    const anchor = pendingAnchorRef.current;
    e.target.value = ""; // allow re-picking the same file
    if (file && anchor) void handleAttach(anchor, file);
    pendingAnchorRef.current = null;
  }

  // ── Render ──────────────────────────────────────────
  return (
    <Card className="farm-panel">
      <CardHeader className="pb-4 pt-1">
        <div className="flex items-center gap-3">
          <div className="farm-section-icon">
            <NotebookPen className="size-5" strokeWidth={1.8} />
          </div>
          <div>
            <p className="farm-kicker mb-0.5">JOTTINGS</p>
            <CardTitle className="farm-display text-xl font-semibold text-[var(--farm-ink)]">
              今日杂记
            </CardTitle>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {error && (
          <p className="farm-alert-error px-3 py-2 text-xs" role="alert">{error}</p>
        )}

        {/* Notes timeline */}
        {loading ? (
          <p className="py-4 text-center text-sm text-[var(--farm-muted)]">正在翻找今天的记录...</p>
        ) : notes.length === 0 ? (
          <p className="py-5 text-center text-xs text-[var(--farm-muted)]">风吹过了，留下一点文字吧。</p>
        ) : (
          <div className="relative pl-3">
            {/* Vertical timeline line */}
            <div className="absolute bottom-1 left-0 top-1 w-px bg-[var(--farm-line)]" />

            <div className="space-y-3">
              {notes.map((n, i) => {
                const anchor = noteAnchor(notes, i);
                const key = `${anchor.time}|${anchor.text}|${anchor.occurrence}`;
                const uploading = uploadingKey === key;
                return (
                  <div key={i} className="group relative flex items-start gap-2.5 text-sm">
                    {/* Timeline dot */}
                    <div className="absolute -left-3.5 top-1.5 h-2 w-2 shrink-0 rounded-full border border-[var(--farm-paper)] bg-[var(--farm-green)] ring-1 ring-[var(--farm-green)]/25" />

                    <span className="mt-0.5 w-10 shrink-0 font-mono text-[11px] leading-relaxed text-[var(--farm-muted)]">
                      {n.time}
                    </span>
                    <div className="farm-prose min-w-0 max-w-none break-words prose prose-sm leading-relaxed
                      prose-p:my-0 prose-p:text-sm prose-p:leading-relaxed
                      prose-code:text-xs prose-code:font-mono prose-code:before:content-none prose-code:after:content-none
                      prose-strong:font-semibold
                      prose-ul:my-0.5 prose-ol:my-0.5 prose-li:my-0.5 prose-li:text-sm
                    ">
                      <MarkdownRenderer content={n.text} />
                    </div>
                    <button
                      type="button"
                      title="转洞察"
                      aria-label="把这条杂记转为洞察假设"
                      onClick={() => handleInduct(i)}
                      className="h-7 w-7 shrink-0 touch-manipulation rounded-md text-[var(--farm-muted)] opacity-60 transition-opacity hover:bg-[var(--farm-green-soft)] hover:text-[var(--farm-green)] hover:opacity-100"
                    >
                      <Lightbulb className="mx-auto h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      title={uploading ? "正在上传..." : "附加图片"}
                      aria-label={uploading ? "正在上传图片" : "给这条杂记附加图片"}
                      onClick={() => handlePickFile(i)}
                      disabled={!!uploadingKey}
                      className="ml-auto mt-0.5 h-7 w-7 shrink-0 touch-manipulation rounded-md text-[var(--farm-muted)] opacity-60 transition-opacity hover:bg-[var(--farm-green-soft)] hover:text-[var(--farm-green)] hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {uploading ? (
                        <Loader2 className="mx-auto h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ImagePlus className="mx-auto h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Hidden image picker — the per-note attach button sets the pending
            anchor, then opens this once-shared input. */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,.heic"
          className="hidden"
          onChange={handleFileChange}
        />

        {/* Add note input */}
        <div className="border-t border-[var(--farm-line)]/70 pt-3">
          <div className="flex items-center gap-2">
          <Clock className="h-4 w-4 flex-shrink-0 text-[var(--farm-muted)]" />
          <Textarea
            placeholder="记一笔杂记...（Shift+Enter 换行）"
            value={noteText}
            onChange={(e) => {
              const value = e.target.value;
              setNoteText(value);
              saveDateDraft("jottings-note", date, value);
            }}
            onKeyDown={(e) => {
              // Enter submits; Shift+Enter keeps the default newline. Skip
              // while the IME is composing — Enter confirms 候选词, not submit.
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleAddNote();
              }
            }}
            disabled={acting}
            rows={1}
            className="farm-input min-h-9 max-h-44 resize-none overflow-y-auto py-2 text-sm leading-relaxed"
          />
          <Button
            size="icon"
            variant="ghost"
            onClick={handleAddNote}
            disabled={acting || !noteText.trim()}
            className="h-8 w-8 flex-shrink-0 text-[var(--farm-muted)] hover:bg-[var(--farm-green-soft)] hover:text-[var(--farm-green)]"
          >
            <Check className="w-4 h-4" />
          </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
