import { DEFAULT_THEME_HOURS, THEME_HOURS_KEY } from "./theme-schedule";

export const THEME_STORAGE_KEY = "theme";

/** Inline head script shared by cold-start rendering; keep in lockstep with
 *  use-theme.ts via theme-schedule's start-inclusive/end-exclusive rule. */
export function buildThemeBootScript(): string {
  return `(function(){try{
var t=localStorage.getItem("${THEME_STORAGE_KEY}");
if(t!=="light"&&t!=="dark"&&t!=="auto")t="auto";
var s=${DEFAULT_THEME_HOURS.start},e=${DEFAULT_THEME_HOURS.end};
try{var raw=localStorage.getItem("${THEME_HOURS_KEY}");if(raw){var p=JSON.parse(raw);if(p&&Number.isInteger(p.start)&&Number.isInteger(p.end)&&p.start>=0&&p.start<1440&&p.end>=0&&p.end<1440&&p.start!==p.end){s=p.start;e=p.end;}}}catch(_){}
var d0=new Date();var m=d0.getHours()*60+d0.getMinutes();
var night=s<e?(m>=s&&m<e):(m>=s||m<e);
var d=t==="dark"||(t!=="light"&&night);
document.documentElement.classList.toggle("dark",d);document.documentElement.dataset.theme=t;
var meta=document.querySelector('meta[name="theme-color"]');if(meta)meta.setAttribute("content",d?"#101914":"#f3f0e6");
try{localStorage.removeItem("app_pin")}catch(_){}
}catch(e){}})()`;
}
