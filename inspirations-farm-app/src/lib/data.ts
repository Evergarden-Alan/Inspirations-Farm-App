/**
 * Server-side read-only data layer.
 * All workspace loaders call these read helpers only after requirePageAuth().
 */

import { getDailyJournal, listInspirationsWithContent } from "@/lib/github";
import { getLogicalBeijingDateString } from "@/lib/beijing-time";

export async function getTodos() {
  const date = getLogicalBeijingDateString();
  return getDailyJournal(date);
}

export async function getInspirations() {
  return listInspirationsWithContent();
}
