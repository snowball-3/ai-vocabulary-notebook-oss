"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getRateFor, speakText } from "@/lib/speech";
import { Icon } from "@/components/ui/Icon";

type Accent = "us" | "uk";

export interface TtsPlaylistWord {
  id: string;
  word: string;
  meaningCn?: string | null;
  phoneticUs?: string | null;
}

interface TtsPlayerProps {
  words: TtsPlaylistWord[];
  title?: string;
  /** 每个词读几遍，默认 2（听词更牢固） */
  repeats?: number;
  className?: string;
}

const GAP_SAME_WORD_MS = 1200;
const GAP_NEXT_WORD_MS = 800;

/**
 * TTS 连播：把词表排成播放列表自动朗读。
 * 默认：每个词英文读 2 遍、词间停 0.8s、同词两遍间停 1.2s；语速沿用设置页，可切美/英。
 */
export function TtsPlayer({
  words,
  title = "TTS 连播",
  repeats = 2,
  className = "",
}: TtsPlayerProps) {
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [accent, setAccent] = useState<Accent>("us");
  const [error, setError] = useState<string | null>(null);

  const playingRef = useRef(false);
  const accentRef = useRef<Accent>("us");
  const cursorRef = useRef(0);
  const passRef = useRef(1);
  const cancelRef = useRef<(() => void) | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 供定时器递归调用（避免 useCallback 自引用触发 react-hooks/immutability） */
  const speakCurrentRef = useRef<() => void>(() => {});

  useEffect(() => {
    accentRef.current = accent;
  }, [accent]);

  const clearTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const stop = useCallback(() => {
    playingRef.current = false;
    setPlaying(false);
    clearTimer();
    cancelRef.current?.();
    cancelRef.current = null;
    passRef.current = 1;
  }, []);

  const speakCurrent = useCallback(() => {
    const word = words[cursorRef.current];
    if (!word || !playingRef.current) {
      stop();
      return;
    }
    setCurrent(cursorRef.current);
    const result = speakText(word.word, accentRef.current, {
      purpose: "word",
      onEnd: () => {
        if (!playingRef.current) return;
        // 同一个词再来一遍
        if (passRef.current < repeats) {
          passRef.current += 1;
          timerRef.current = setTimeout(() => speakCurrentRef.current(), GAP_SAME_WORD_MS);
          return;
        }
        // 下一个词
        if (cursorRef.current < words.length - 1) {
          cursorRef.current += 1;
          passRef.current = 1;
          timerRef.current = setTimeout(() => speakCurrentRef.current(), GAP_NEXT_WORD_MS);
          return;
        }
        stop();
      },
      onError: () => {
        if (!playingRef.current) return;
        setError("这台设备的语音合成不可用或所选语音缺失");
        stop();
      },
    });
    if (!result.supported) {
      setError("当前浏览器不支持语音合成");
      stop();
      return;
    }
    cancelRef.current = result.cancel;
  }, [repeats, stop, words]);

  useEffect(() => {
    speakCurrentRef.current = speakCurrent;
  }, [speakCurrent]);

  const play = useCallback(() => {
    if (words.length === 0) return;
    setError(null);
    setPlaying(true);
    playingRef.current = true;
    passRef.current = 1;
    if (cursorRef.current >= words.length) cursorRef.current = 0;
    speakCurrent();
  }, [speakCurrent, words.length]);

  const pause = useCallback(() => {
    playingRef.current = false;
    setPlaying(false);
    clearTimer();
    cancelRef.current?.();
    cancelRef.current = null;
    passRef.current = 1;
  }, []);

  const next = useCallback(
    (delta: number) => {
      if (words.length === 0) return;
      const target = Math.min(words.length - 1, Math.max(0, cursorRef.current + delta));
      cursorRef.current = target;
      setCurrent(target);
      if (playingRef.current) {
        passRef.current = 1;
        cancelRef.current?.();
        cancelRef.current = null;
        clearTimer();
        speakCurrent();
      }
    },
    [speakCurrent, words.length]
  );

  useEffect(() => {
    return () => {
      playingRef.current = false;
      clearTimer();
      cancelRef.current?.();
    };
  }, []);

  if (words.length === 0) {
    return (
      <div className={`rounded-paper border border-line bg-card px-4 py-3 text-sm text-ink-faint ${className}`}>
        暂无可朗读的词。
      </div>
    );
  }

  const active = words[current] ?? words[0];
  const progress = ((current + 1) / words.length) * 100;

  return (
    <div className={`rounded-paper border border-line bg-card p-4 ${className}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="section-title">{playing ? "Playing" : "Listen"}</p>
          <p className="mt-0.5 font-display text-lg font-semibold text-ink">{title}</p>
          <p className="mt-0.5 text-xs text-ink-faint">
            共 {words.length} 个词 · 每词读 {repeats} 遍 · 语速 {getRateFor("word").toFixed(2)}×
          </p>
        </div>
        <div className="flex flex-shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setAccent("us")}
            className={`rounded-md px-2 py-1 text-[0.75rem] font-medium transition-colors ${
              accent === "us"
                ? "bg-forest text-paper"
                : "border border-line-strong text-ink-soft hover:border-forest hover:text-forest"
            }`}
          >
            美式
          </button>
          <button
            type="button"
            onClick={() => setAccent("uk")}
            className={`rounded-md px-2 py-1 text-[0.75rem] font-medium transition-colors ${
              accent === "uk"
                ? "bg-forest text-paper"
                : "border border-line-strong text-ink-soft hover:border-forest hover:text-forest"
            }`}
          >
            英式
          </button>
        </div>
      </div>

      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          onClick={playing ? pause : play}
          aria-label={playing ? "暂停连播" : "开始连播"}
          className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-forest text-paper shadow-paper transition-colors hover:bg-forest-deep"
        >
          <Icon name={playing ? "pause" : "volume"} size={18} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <p className="truncate font-display text-base font-semibold text-ink">
              {active.word}
              {active.phoneticUs ? (
                <span className="ml-1.5 font-sans text-[0.75rem] font-normal text-ink-faint">
                  /{active.phoneticUs}/
                </span>
              ) : null}
            </p>
            <span className="flex-shrink-0 text-[0.75rem] tabular-nums text-ink-faint">
              {current + 1} / {words.length}
            </span>
          </div>
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-paper-deep">
            <div
              className="h-full rounded-full bg-forest transition-all"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
        <div className="flex flex-shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => next(-1)}
            aria-label="上一个"
            className="flex h-8 w-8 items-center justify-center rounded-md text-ink-soft transition-colors hover:bg-paper-deep"
          >
            <Icon name="chevron-left" size={16} />
          </button>
          <button
            type="button"
            onClick={() => next(1)}
            aria-label="下一个"
            className="flex h-8 w-8 items-center justify-center rounded-md text-ink-soft transition-colors hover:bg-paper-deep"
          >
            <Icon name="chevron-right" size={16} />
          </button>
        </div>
      </div>

      {error ? (
        <p className="mt-2 text-[0.75rem] text-clay">{error}</p>
      ) : (
        <p className="mt-2 text-[0.75rem] leading-relaxed text-ink-faint">
          点击播放后按顺序朗读；手机锁屏/切到后台时浏览器可能暂停发音，这是系统限制。
        </p>
      )}
    </div>
  );
}
