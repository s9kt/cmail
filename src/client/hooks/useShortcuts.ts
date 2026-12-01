import { useEffect, useRef } from "react";

export interface ShortcutHandlers {
  onNextThread: () => void;
  onPrevThread: () => void;
  onOpenThread: () => void;
  onArchive: () => void;
  onTrash: () => void;
  onStar: () => void;
  onReply: () => void;
  onCompose: () => void;
  onFocusSearch: () => void;
  onGoInbox: () => void;
  onGoApprovals: () => void;
  onEscape?: () => void;
  enabled?: boolean;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

export function useShortcuts(handlers: ShortcutHandlers): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const pendingPrefixRef = useRef<string | null>(null);
  const prefixTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearPrefix = () => {
      pendingPrefixRef.current = null;
      if (prefixTimerRef.current !== null) {
        window.clearTimeout(prefixTimerRef.current);
        prefixTimerRef.current = null;
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const h = handlersRef.current;
      if (h.enabled === false) return;

      if (e.key === "Escape") {
        clearPrefix();
        h.onEscape?.();
        return;
      }

      if (isEditableElement(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key;

      if (pendingPrefixRef.current === "g") {
        clearPrefix();
        if (key === "i") {
          e.preventDefault();
          h.onGoInbox();
          return;
        }
        if (key === "a") {
          e.preventDefault();
          h.onGoApprovals();
          return;
        }
        return;
      }

      if (key === "g") {
        pendingPrefixRef.current = "g";
        prefixTimerRef.current = window.setTimeout(clearPrefix, 800);
        return;
      }

      switch (key) {
        case "j":
          e.preventDefault();
          h.onNextThread();
          break;
        case "k":
          e.preventDefault();
          h.onPrevThread();
          break;
        case "Enter":
          e.preventDefault();
          h.onOpenThread();
          break;
        case "e":
          e.preventDefault();
          h.onArchive();
          break;
        case "#":
          e.preventDefault();
          h.onTrash();
          break;
        case "s":
          e.preventDefault();
          h.onStar();
          break;
        case "r":
          e.preventDefault();
          h.onReply();
          break;
        case "c":
          e.preventDefault();
          h.onCompose();
          break;
        case "/":
          e.preventDefault();
          h.onFocusSearch();
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      clearPrefix();
    };
  }, []);
}
