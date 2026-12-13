"use client";

import { useState } from "react";
import { speakWord, isTTSSupported } from "@/lib/speech";
import { Icon } from "@/components/ui/Icon";

interface SpeakButtonProps {
  word: string;
  accent: "us" | "uk";
  size?: "sm" | "md";
}

/** 发音按钮：用线性扬声器图标 + US/UK 小标签，替代国旗 Emoji。 */
export function SpeakButton({ word, accent, size = "md" }: SpeakButtonProps) {
  const [unsupported, setUnsupported] = useState(false);

  if (!isTTSSupported()) return null;

  function handleClick() {
    const { supported } = speakWord(word, accent);
    if (!supported) setUnsupported(true);
  }

  const label = accent === "us" ? "US" : "UK";
  const sizeClass =
    size === "sm" ? "h-7 gap-1 px-2 text-[0.75rem]" : "h-9 gap-1.5 px-2.5 text-xs";

  if (unsupported) {
    return <span className="text-xs text-ink-faint">不支持播放发音</span>;
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      title={`播放${accent === "us" ? "美式" : "英式"}发音`}
      aria-label={`播放${accent === "us" ? "美式" : "英式"}发音`}
      className={`inline-flex items-center rounded-md border border-line-strong bg-card text-ink-soft transition-colors hover:border-forest hover:text-forest active:scale-95 ${sizeClass}`}
    >
      <Icon name="volume" size={size === "sm" ? 13 : 15} />
      <span className="font-medium tracking-wide">{label}</span>
    </button>
  );
}
