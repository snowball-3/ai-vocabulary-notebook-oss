"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExampleSentence } from "@/lib/types";
import { speakText } from "@/lib/speech";
import { Icon } from "@/components/ui/Icon";

/**
 * 例句阅读器：多例句展示 + 目标词高亮 + 单句/连播/跟读朗读。
 *
 * - 目标词高亮：大小写不敏感、允许词形后缀（abandon → abandoned/abandoning）
 * - 连播：逐句读英文，句间停 0.8s，可随时停止
 * - 跟读模式：每句读完后停 3s 再自动下一句，方便跟读
 * - 遮挡目标词：英文显示 ____，TTS 仍读原句
 * - 卸载 / 切换词条时取消 TTS（调用方给组件换 key 即可彻底重置）
 */

const SENTENCE_GAP_MS = 800;
const SHADOW_PAUSE_MS = 3_000;

type PlayMode = "idle" | "sequence" | "shadow";

interface ExampleListProps {
  examples: ExampleSentence[];
  /** 目标词（高亮 / 遮挡用） */
  targetWord: string;
  className?: string;
  /** 删除某条例句（提供才显示删除按钮） */
  onDeleteExample?: (index: number) => void;
  /** 删除请求进行中：禁用删除按钮 */
  deleteDisabled?: boolean;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 目标词正则：单词允许词形后缀，多词短语按整段匹配；非法输入返回 null */
export function buildTargetPattern(targetWord: string): RegExp | null {
  const trimmed = targetWord.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/\s+/).map(escapeRegExp);
  if (parts.length === 1) return new RegExp(`\\b(${parts[0]}[a-z]*)`, "gi");
  return new RegExp(`\\b(${parts.join("\\s+")})`, "gi");
}

interface SentenceToken {
  text: string;
  match: boolean;
}

/** 按目标词切分句子：偶数段普通文本、奇数段命中（split 只有一个捕获组） */
function tokenizeSentence(text: string, pattern: RegExp | null): SentenceToken[] {
  if (!pattern) return [{ text, match: false }];
  const parts = text.split(pattern);
  const tokens: SentenceToken[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (!part) continue;
    tokens.push({ text: part, match: index % 2 === 1 });
  }
  return tokens;
}

const TOOLBAR_BUTTON =
  "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[0.75rem] font-medium transition-colors";
const TOOLBAR_OFF = "bg-paper-deep text-ink-soft hover:bg-forest-soft hover:text-forest";
const TOOLBAR_ON = "bg-forest text-paper";

export function ExampleList({
  examples,
  targetWord,
  className = "",
  onDeleteExample,
  deleteDisabled = false,
}: ExampleListProps) {
  const safeExamples = useMemo(
    () =>
      (examples ?? []).filter(
        (sentence) =>
          sentence && typeof sentence.en === "string" && sentence.en.trim().length > 0
      ),
    [examples]
  );
  const pattern = useMemo(() => buildTargetPattern(targetWord), [targetWord]);

  const [mode, setMode] = useState<PlayMode>("idle");
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [showCn, setShowCn] = useState(true);
  const [maskWord, setMaskWord] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const modeRef = useRef<PlayMode>("idle");
  const cancelRef = useRef<(() => void) | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 供定时器递归调用（避免 useCallback 自引用触发 react-hooks/immutability） */
  const speakRef = useRef<(index: number) => void>(() => {});

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const stopPlayback = useCallback(() => {
    modeRef.current = "idle";
    setMode("idle");
    clearTimer();
    cancelRef.current?.();
    cancelRef.current = null;
    setActiveIndex(null);
  }, [clearTimer]);

  const speakSentence = useCallback(
    (index: number) => {
      const sentence = safeExamples[index];
      if (!sentence) {
        stopPlayback();
        return;
      }
      setActiveIndex(index);
      const result = speakText(sentence.en, "us", {
        purpose: "example",
        onEnd: () => {
          const currentMode = modeRef.current;
          if (currentMode === "idle") {
            setActiveIndex(null);
            return;
          }
          if (index >= safeExamples.length - 1) {
            stopPlayback();
            return;
          }
          const gap = currentMode === "shadow" ? SHADOW_PAUSE_MS : SENTENCE_GAP_MS;
          timerRef.current = setTimeout(() => {
            timerRef.current = null;
            speakRef.current(index + 1);
          }, gap);
        },
        onError: () => {
          setError("这台设备的语音合成不可用或所选语音缺失");
          stopPlayback();
        },
      });
      if (!result.supported) {
        setError("当前浏览器不支持语音合成");
        stopPlayback();
        return;
      }
      cancelRef.current = result.cancel;
    },
    [safeExamples, stopPlayback]
  );

  useEffect(() => {
    speakRef.current = speakSentence;
  }, [speakSentence]);

  /** 卸载 / 切换词条：取消朗读与定时器 */
  useEffect(() => {
    return () => {
      modeRef.current = "idle";
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      cancelRef.current?.();
      cancelRef.current = null;
    };
  }, []);

  const startMode = useCallback(
    (nextMode: PlayMode) => {
      if (safeExamples.length === 0) return;
      setError(null);
      cancelRef.current?.();
      cancelRef.current = null;
      clearTimer();
      modeRef.current = nextMode;
      setMode(nextMode);
      speakSentence(0);
    },
    [clearTimer, safeExamples.length, speakSentence]
  );

  const toggleMode = useCallback(
    (nextMode: Exclude<PlayMode, "idle">) => {
      if (mode === nextMode) {
        stopPlayback();
        return;
      }
      startMode(nextMode);
    },
    [mode, startMode, stopPlayback]
  );

  const playSingle = useCallback(
    (index: number) => {
      // 再点当前正在播的句子 = 停止
      if (modeRef.current === "idle" && activeIndex === index) {
        stopPlayback();
        return;
      }
      cancelRef.current?.();
      cancelRef.current = null;
      clearTimer();
      modeRef.current = "idle";
      setMode("idle");
      setError(null);
      speakSentence(index);
    },
    [activeIndex, clearTimer, speakSentence, stopPlayback]
  );

  if (safeExamples.length === 0) {
    return <p className={`text-sm text-ink-faint ${className}`}>暂无例句。</p>;
  }

  return (
    <div className={className}>
      {/* 工具条 */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => toggleMode("sequence")}
          aria-pressed={mode === "sequence"}
          className={`${TOOLBAR_BUTTON} ${mode === "sequence" ? TOOLBAR_ON : TOOLBAR_OFF}`}
        >
          <Icon name={mode === "sequence" ? "pause" : "volume"} size={14} />
          {mode === "sequence" ? "停止连播" : "连播"}
        </button>
        <button
          type="button"
          onClick={() => toggleMode("shadow")}
          aria-pressed={mode === "shadow"}
          className={`${TOOLBAR_BUTTON} ${mode === "shadow" ? TOOLBAR_ON : TOOLBAR_OFF}`}
        >
          <Icon name={mode === "shadow" ? "pause" : "volume"} size={14} />
          {mode === "shadow" ? "停止跟读" : "跟读模式"}
        </button>
        <button
          type="button"
          onClick={() => setShowCn((value) => !value)}
          aria-pressed={showCn}
          className={`${TOOLBAR_BUTTON} ${showCn ? "bg-amber-soft text-amber" : TOOLBAR_OFF}`}
        >
          中文
        </button>
        <button
          type="button"
          onClick={() => setMaskWord((value) => !value)}
          aria-pressed={maskWord}
          className={`${TOOLBAR_BUTTON} ${maskWord ? "bg-amber-soft text-amber" : TOOLBAR_OFF}`}
        >
          遮挡目标词
        </button>
        <span className="ml-auto flex-shrink-0 text-[0.75rem] tabular-nums text-ink-faint">
          {activeIndex !== null
            ? `${activeIndex + 1} / ${safeExamples.length}`
            : `共 ${safeExamples.length} 句`}
        </span>
      </div>

      {error && <p className="mt-2 text-[0.75rem] text-clay">{error}</p>}

      {/* 例句列表 */}
      <ul className="mt-2.5 space-y-2">
        {safeExamples.map((sentence, index) => {
          const tokens = tokenizeSentence(sentence.en, pattern);
          const active = activeIndex === index;
          return (
            <li
              key={`${index}-${sentence.en}`}
              className={`rounded-lg border px-3 py-2.5 transition-colors ${
                active ? "border-forest/40 bg-forest-soft/50" : "border-line bg-card"
              }`}
            >
              <div className="flex items-start gap-2">
                <button
                  type="button"
                  onClick={() => playSingle(index)}
                  aria-label={`${active ? "停止" : "播放"}第 ${index + 1} 句`}
                  className={`mt-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full border transition-colors ${
                    active
                      ? "border-forest bg-forest text-paper"
                      : "border-line-strong text-ink-soft hover:border-forest hover:text-forest"
                  }`}
                >
                  <Icon name={active ? "pause" : "volume"} size={14} />
                </button>
                <div className="min-w-0 flex-1">
                  <p className="break-words font-display text-[0.9375rem] leading-relaxed text-ink">
                    {tokens.map((token, tokenIndex) =>
                      token.match ? (
                        <mark
                          key={tokenIndex}
                          className={
                            maskWord
                              ? "rounded bg-paper-deep px-1 text-ink-faint"
                              : "rounded bg-amber-soft px-0.5 text-ink"
                          }
                        >
                          {maskWord ? "____" : token.text}
                        </mark>
                      ) : (
                        <span key={tokenIndex}>{token.text}</span>
                      )
                    )}
                  </p>
                  {showCn && sentence.cn && (
                    <p className="mt-1 break-words text-[0.8125rem] leading-relaxed text-ink-soft">
                      {sentence.cn}
                    </p>
                  )}
                  {sentence.sceneTag && (
                    <p className="mt-1 break-words text-[0.75rem] leading-relaxed text-ink-faint">
                      📌 {sentence.sceneTag}
                    </p>
                  )}
                </div>
                {onDeleteExample && (
                  <button
                    type="button"
                    onClick={() => onDeleteExample(index)}
                    disabled={deleteDisabled}
                    aria-label={`删除第 ${index + 1} 条例句`}
                    title="删除这条例句"
                    className="mt-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-ink-faint transition-colors hover:bg-paper-deep hover:text-clay disabled:opacity-40"
                  >
                    <Icon name="x" size={13} />
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <p className="mt-2 text-[0.6875rem] leading-relaxed text-ink-faint">
        连播句间停 0.8 秒；跟读模式每句读完后停 3 秒，方便你跟着读一遍。
      </p>
    </div>
  );
}
