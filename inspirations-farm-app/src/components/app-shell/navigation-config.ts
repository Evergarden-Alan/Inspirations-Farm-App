export type WorkspaceIconId = "calendar" | "compass" | "lightbulb" | "notebook";

export interface WorkspaceNavItem {
  href: "/" | "/discover" | "/inspirations" | "/jottings";
  label: string;
  icon: WorkspaceIconId;
}

export const WORKSPACE_NAV: readonly WorkspaceNavItem[] = [
  { href: "/", label: "今日", icon: "calendar" },
  { href: "/inspirations", label: "灵感池", icon: "lightbulb" },
  { href: "/jottings", label: "杂记", icon: "notebook" },
] as const;

const DISCOVER_NAV: WorkspaceNavItem = { href: "/discover", label: "探索", icon: "compass" };

export function workspaceNav(enabled: boolean): readonly WorkspaceNavItem[] {
  if (!enabled) return WORKSPACE_NAV;
  return [
    WORKSPACE_NAV[0],
    DISCOVER_NAV,
    WORKSPACE_NAV[1],
    WORKSPACE_NAV[2],
  ];
}
