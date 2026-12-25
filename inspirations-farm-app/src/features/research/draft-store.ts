"use client";

import type { DraftEntry, DraftMap } from "./reading-model";
import { draftKey, putDraft } from "./reading-model";

type Listener = () => void;

/**
 * Workspace-scoped, in-memory research drafts. Survives route unmounts within
 * the session but is never persisted to browser storage or sent anywhere.
 */
export class ResearchDraftStore {
  private drafts: DraftMap = {};
  private listeners = new Set<Listener>();
  private cached: DraftMap = {};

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
    const next = putDraft(this.drafts, wid, vid, step, text, originalText, baseRevision);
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
    this.publish();
  }

  private publish(): void {
    this.cached = { ...this.drafts };
    for (const listener of this.listeners) listener();
  }
}
