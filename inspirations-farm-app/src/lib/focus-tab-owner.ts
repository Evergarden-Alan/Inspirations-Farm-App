import { FOCUS_TIMER_CHANNEL, type FocusTimerState } from "./focus-timer-state";

const TAB_ID_KEY = "farm_focus_tab_id";
type FocusMessage =
  | { type: "state"; state: FocusTimerState }
  | { type: "takeover"; sessionId: string; ownerId: string };

export function getTabOwnerId(): string {
  if (typeof window === "undefined") return "server";
  try {
    let id = sessionStorage.getItem(TAB_ID_KEY);
    if (!id) {
      id = crypto.randomUUID();
      sessionStorage.setItem(TAB_ID_KEY, id);
    }
    return id;
  } catch {
    return "tab-fallback";
  }
}

export function broadcastFocusState(state: FocusTimerState): void {
  if (typeof window === "undefined") return;
  const message: FocusMessage = { type: "state", state };
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(FOCUS_TIMER_CHANNEL);
    channel.postMessage(message);
    channel.close();
  } else {
    window.dispatchEvent(new CustomEvent("farm-focus-state", { detail: message }));
  }
}

export function subscribeFocusState(listener: (state: FocusTimerState) => void): () => void {
  if (typeof window === "undefined") return () => {};
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(FOCUS_TIMER_CHANNEL);
    channel.onmessage = (event: MessageEvent) => {
      const data = event.data as Partial<FocusMessage> | undefined;
      if (data?.type === "state" && data.state && typeof data.state.sessionId === "string") {
        listener(data.state);
      }
    };
    return () => channel.close();
  }
  const handler = (event: Event) => {
    const data = (event as CustomEvent<FocusMessage>).detail;
    if (data?.type === "state" && data.state) listener(data.state);
  };
  window.addEventListener("farm-focus-state", handler);
  return () => window.removeEventListener("farm-focus-state", handler);
}
