import { FOCUS_TIMER_CHANNEL, type FocusTimerState } from "./focus-timer-state";

const TAB_ID_KEY = "farm_focus_tab_id";
const FOCUS_EVENT_KEY = "farm_focus_event";
let memoryOwnerId: string | null = null;

type FocusMessage =
  | { type: "state"; state: FocusTimerState }
  | { type: "cleared"; sessionId: string }
  | { type: "takeover"; sessionId: string; ownerId: string };

function randomId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function getTabOwnerId(): string {
  if (typeof window === "undefined") return "server";
  try {
    let id = sessionStorage.getItem(TAB_ID_KEY);
    if (!id) {
      id = randomId();
      sessionStorage.setItem(TAB_ID_KEY, id);
    }
    return id;
  } catch {
    if (!memoryOwnerId) memoryOwnerId = randomId();
    return memoryOwnerId;
  }
}

function emitLocal(message: FocusMessage): void {
  window.dispatchEvent(new CustomEvent("farm-focus-state", { detail: message }));
  try {
    localStorage.setItem(FOCUS_EVENT_KEY, JSON.stringify({ ...message, nonce: randomId() }));
  } catch {
    // Local event still works when storage is unavailable.
  }
}

export function broadcastFocusState(state: FocusTimerState): void {
  if (typeof window === "undefined") return;
  const message: FocusMessage = { type: "state", state };
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(FOCUS_TIMER_CHANNEL);
      channel.postMessage(message);
      channel.close();
      return;
    } catch {
      // Fall through to storage event fallback.
    }
  }
  emitLocal(message);
}

export function broadcastFocusCleared(sessionId: string): void {
  if (typeof window === "undefined") return;
  const message: FocusMessage = { type: "cleared", sessionId };
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(FOCUS_TIMER_CHANNEL);
      channel.postMessage(message);
      channel.close();
      return;
    } catch {
      // Fall through to storage event fallback.
    }
  }
  emitLocal(message);
}

function handleMessage(
  data: unknown,
  onState: (state: FocusTimerState) => void,
  onCleared?: (sessionId: string) => void,
): void {
  const message = data as Partial<FocusMessage> | undefined;
  if (message?.type === "state" && message.state && typeof message.state.sessionId === "string") {
    onState(message.state);
  } else if (message?.type === "cleared" && typeof message.sessionId === "string") {
    onCleared?.(message.sessionId);
  }
}

export function subscribeFocusState(
  listener: (state: FocusTimerState) => void,
  onCleared?: (sessionId: string) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(FOCUS_TIMER_CHANNEL);
      channel.onmessage = (event: MessageEvent) => handleMessage(event.data, listener, onCleared);
      return () => channel.close();
    } catch {
      // Fall through to storage event fallback.
    }
  }
  const eventHandler = (event: Event) => {
    handleMessage((event as CustomEvent<FocusMessage>).detail, listener, onCleared);
  };
  const storageHandler = (event: StorageEvent) => {
    if (event.key !== FOCUS_EVENT_KEY || !event.newValue) return;
    try {
      handleMessage(JSON.parse(event.newValue), listener, onCleared);
    } catch {
      // Ignore malformed cross-tab messages.
    }
  };
  window.addEventListener("farm-focus-state", eventHandler);
  window.addEventListener("storage", storageHandler);
  return () => {
    window.removeEventListener("farm-focus-state", eventHandler);
    window.removeEventListener("storage", storageHandler);
  };
}
