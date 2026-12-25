"use client";

import type { DraftEntry, DraftMap } from "./reading-model";
import { draftKey, markStaleIfDiverged, putDraft, reconcileAfterSave } from "./reading-model";

type Listener = () => void;

/**
 * Workspace-scoped, in-memory research drafts. Survives route unmounts within
 * the session but is never persisted to browser storage or sent anywhere.
 */
export class ResearchDraftStore {
  private drafts: DraftMap = {};
  private listeners = new Set<Listener>();
  private cached: DraftMap = {};
  private inFlight = new Map<string, string>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  snapshot(): DraftMap {
    return this.cached;
  }

  forKey(wid: string, vid: string, step: number): DraftEntry | undefined {
    return this.cached[draftKey(wid, vid, step)];
  }

  hasDirty(): boolean {
    return Object.values(this.cached).some((entry) => entry.dirty);
  }

  put(wid: string, vid: string, step: number, text: string, originalText: string, baseRevision: number): void {
    const key = draftKey(wid, vid, step);
    const submitted = this.inFlight.get(key);
    const next = putDraft(this.drafts, wid, vid, step, text, originalText, baseRevision, submitted);
    if (next === this.drafts) return;
    this.drafts = next;
    this.publish();
  }

  beginSave(wid: string, vid: string, step: number, submittedText: string): void {
    this.inFlight.set(draftKey(wid, vid, step), submittedText);
  }

  abortSave(wid: string, vid: string, step: number): void {
    this.inFlight.delete(draftKey(wid, vid, step));
  }

  /** Confirmed receipt settles only the submitted snapshot; newer edits (including empty) survive. */
  confirmSave(
    wid: string,
    vid: string,
    step: number,
    submittedText: string,
    newRevision: number,
  ): void {
    const key = draftKey(wid, vid, step);
    this.inFlight.delete(key);
    const entry = this.drafts[key];
    if (!entry) return;
    const next = reconcileAfterSave(entry, submittedText, newRevision, entry.originalText ?? "");
    const drafts = { ...this.drafts };
    if (next === undefined) delete drafts[key];
    else drafts[key] = next;
    this.drafts = drafts;
    this.publish();
  }

  reconcileWithRemote(wid: string, vid: string, step: number, remoteText: string, latestRevision: number): void {
    const next = markStaleIfDiverged(this.drafts, wid, vid, step, remoteText, latestRevision);
    if (next === this.drafts) return;
    this.drafts = next;
    this.publish();
  }

  replace(next: DraftMap): void {
    if (next === this.drafts) return;
    this.drafts = next;
    this.publish();
  }

  clearAll(): void {
    this.drafts = {};
    this.inFlight.clear();
    this.publish();
  }

  private publish(): void {
    this.cached = { ...this.drafts };
    for (const listener of this.listeners) listener();
  }
}
