/** Visible whenever the jobs section is not mounted, including on the research section. */
export function feedPendingNoticeVisible(pathname: string | null, section: string | null): boolean {
  const jobsMounted = pathname === "/discover" && section !== "research";
  return !jobsMounted;
}
