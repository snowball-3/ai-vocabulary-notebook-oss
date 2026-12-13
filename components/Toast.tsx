"use client";

import { useEffect, useState } from "react";
import { Icon, type IconName } from "@/components/ui/Icon";

interface ToastProps {
  message: string;
  type?: "success" | "error" | "info";
  onDismiss: () => void;
}

/** Toast：墨色纸签，成功/失败各用一枚语义色图标。 */
export function Toast({ message, type = "info", onDismiss }: ToastProps) {
  useEffect(() => {
    const timer = setTimeout(onDismiss, 3000);
    return () => clearTimeout(timer);
  }, [onDismiss]);

  const icon: IconName = type === "success" ? "check" : type === "error" ? "x" : "spark";
  const accent =
    type === "success" ? "text-forest" : type === "error" ? "text-clay" : "text-amber";

  return (
    <div
      role="status"
      className="animate-fade-in fixed bottom-6 left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 rounded-lg border border-line bg-ink px-4 py-2.5 text-sm text-paper shadow-lg"
    >
      <span className={type === "info" ? "text-amber" : accent}>
        <Icon name={icon} size={15} />
      </span>
      <span className="break-words">{message}</span>
    </div>
  );
}

interface ToastState {
  message: string;
  type: "success" | "error" | "info";
  id: number;
}

let toastCounter = 0;
let toastSetter: ((t: ToastState | null) => void) | null = null;

export function showToast(message: string, type: "success" | "error" | "info" = "info") {
  toastSetter?.({ message, type, id: ++toastCounter });
}

export function ToastContainer() {
  const [toast, setToast] = useState<ToastState | null>(null);

  useEffect(() => {
    toastSetter = setToast;
    return () => {
      toastSetter = null;
    };
  }, []);

  if (!toast) return null;
  return (
    <Toast
      key={toast.id}
      message={toast.message}
      type={toast.type}
      onDismiss={() => setToast(null)}
    />
  );
}
