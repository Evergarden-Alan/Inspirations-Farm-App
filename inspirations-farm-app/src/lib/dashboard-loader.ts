import { getTodos } from "@/lib/data";
import type { DailyTask } from "@/lib/github";

export type DailyWorkspaceData =
  | {
      exists: true;
      path?: string;
      sha?: string;
      content?: string;
      tasks?: DailyTask[];
    }
  | { exists: false };

export async function loadTodayWorkspace(): Promise<{ daily: DailyWorkspaceData }> {
  const todos = await getTodos();
  const daily = todos.exists
    ? {
        exists: true as const,
        path: todos.path,
        sha: todos.sha,
        content: todos.content,
        tasks: todos.tasks,
      }
    : { exists: false as const };
  return { daily };
}

export async function loadJottingsWorkspace() {
  const todos = await getTodos();
  return {
    notes: {
      notes: todos.notes ?? [],
      dailyExists: todos.exists,
    },
  };
}
