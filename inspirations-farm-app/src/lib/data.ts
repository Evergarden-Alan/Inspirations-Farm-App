/**
 * Server-side read-only data layer.
 * All workspace loaders call these read helpers only after requirePageAuth().
 */

import { getDailyJournal, listInspirationsWithContent } from "@/lib/github";
import { getRequestLogicalDate } from "./request-date";

export async function getTodos(date: string = getRequestLogicalDate()) {
  return getDailyJournal(date);
}

export async function getInspirations() {
  return listInspirationsWithContent();
}
