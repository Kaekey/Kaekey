export type ToastKind = "info" | "ok" | "error";
export interface Toast { id: number; message: string; kind: ToastKind; leaving: boolean }

let next = 1;
export const toasts = $state<Toast[]>([]);

export function toast(message: string, kind: ToastKind = "info", ms = 3200) {
  const t: Toast = { id: next++, message, kind, leaving: false };
  toasts.push(t);
  setTimeout(() => {
    const live = toasts.find((x) => x.id === t.id);
    if (live) live.leaving = true;
    setTimeout(() => {
      const i = toasts.findIndex((x) => x.id === t.id);
      if (i >= 0) toasts.splice(i, 1);
    }, 300);
  }, ms);
}
