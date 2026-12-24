import { cache } from "react";
import { getLogicalBeijingDateString } from "./beijing-time";

/** Resolve the logical day once per server request and share it across layout,
 *  page, loader and snapshot validation. */
export const getRequestLogicalDate = cache((): string => getLogicalBeijingDateString());
