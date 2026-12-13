"use client";

import { useState, useCallback } from "react";
import type { WordEntry, ReviewResult } from "@/lib/types";
import type { GradePreview } from "@/lib/scheduler";
import { buildReviewHints } from "@/lib/review-hints";
import { SpeakButton } from "@/components/SpeakButton";
import { speakWord } from "@/lib/speech";
import { Icon } from "@/components/ui/Icon";
import {
  distinctPositions,
  formatMeaningCn,
  parseMeaningGroups,
} from "@/lib/meaning";

interface ReviewCardProps {
  word: WordEntry;
  index: number;
  total: number;
  /** 三档「下次复习间隔」预览（previewReview）；取不到时按钮只显示熟练度 */
  preview?: Record<ReviewResult, GradePreview> | null;
  onResult: (result: ReviewResult) => void | Promise<void>;
}

interface GradeButton {
  result: ReviewResult;
  label: string;
  /** 语义色：不认识 = clay，模糊 = amber，认识 = forest */
  className: string;
}

const GRADE_BUTTONS: GradeButton[] = [
  {
    result: "unknown",
    label: "不认识",
    className: "border-clay/40 bg-clay-soft text-clay-ink hover:border-clay/70",
  },
  {
    result: "vague",
    label: "模糊",
    className: "border-amber/40 bg-amber-soft text-amber-ink hover:border-amber/70",
  },
  {
    result: "known",
    label: "认识",
    className: "border-forest/40 bg-forest-soft text-forest hover:border-forest/70",
  },
];

// ─────────────────────────────────────────────────────────────
// v0.5 复习例句挖空
// 偏好持久化在 localStorage（默认开启）；无例句/例句不含目标词时回退单词卡。
// 只影响正面展示，不参与调度、事件与统计。
// ─────────────────────────────────────────────────────────────

/** localStorage 偏好键：'1' = 例句挖空，'0' = 单词卡 */
const CLOZE_PREF_KEY = "ai-vocab-review-cloze";
const CLOZE_BLANK = "____";

function readClozePreference(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(CLOZE_PREF_KEY);
    return raw !== "0" && raw !== "false";
  } catch {
    return true;
  }
}

function saveClozePreference(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CLOZE_PREF_KEY, enabled ? "1" : "0");
  } catch {
    // localStorage 不可用（隐私模式等）时只在本次会话内生效
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 目标词正则（与 components/examples/ExampleList.tsx 保持一致）：
 * - 单个单词允许常见词形后缀（abandon → abandoned / abandoning）；
 * - 多词短语按整段匹配（大小写不敏感）；
 * - 1–2 个字母的词只做整词匹配，避免 "go" 把 "good" 也遮掉。
 */
function buildTargetPattern(targetWord: string): RegExp | null {
  const trimmed = targetWord.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/\s+/).map(escapeRegExp);
  if (parts.length === 1) {
    if (trimmed.length <= 2) return new RegExp(`\\b(${parts[0]})\\b`, "gi");
    return new RegExp(`\\b(${parts[0]}[a-z]*)`, "gi");
  }
  return new RegExp(`\\b(${parts.join("\\s+")})`, "gi");
}

interface ClozeExample {
  /** 完整例句（答案区显示） */
  sentence: string;
  /** 目标词已遮成 ____ 的例句（卡片正面显示） */
  masked: string;
  /** 例句中文翻译（可能为空） */
  translation: string | null;
}

/** 选一条包含目标词的例句：优先 v0.3 的 word.examples，回退旧字段 exampleEn */
function buildClozeExample(word: WordEntry): ClozeExample | null {
  const pattern = buildTargetPattern(word.word);
  if (!pattern) return null;

  const candidates: Array<{ en: string; cn?: string | null }> = [];
  for (const example of word.examples ?? []) {
    if (example && typeof example.en === "string" && example.en.trim().length > 0) {
      candidates.push({ en: example.en, cn: example.cn });
    }
  }
  if (word.exampleEn && word.exampleEn.trim().length > 0) {
    candidates.push({ en: word.exampleEn, cn: word.exampleCn });
  }

  for (const candidate of candidates) {
    const masked = candidate.en.replace(pattern, CLOZE_BLANK);
    if (masked !== candidate.en) {
      return { sentence: candidate.en, masked, translation: candidate.cn ?? null };
    }
  }
  return null;
}

/** 正面例句：____ 用琥珀色呈现，其余保持墨色；保留原句标点 */
function MaskedSentence({ masked }: { masked: string }) {
  const parts = masked.split(CLOZE_BLANK);
  return (
    <p className="break-words font-display text-[1.125rem] leading-relaxed text-ink">
      {parts.map((part, index) => (
        <span key={`${index}-${part}`}>
          {part}
          {index < parts.length - 1 && (
            <span className="mx-0.5 font-semibold text-amber">{CLOZE_BLANK}</span>
          )}
        </span>
      ))}
    </p>
  );
}

interface AnswerExampleProps {
  sentence: string;
  translation?: string | null;
  targetWord: string;
}

function AnswerExample({ sentence, translation, targetWord }: AnswerExampleProps) {
  const pattern = buildTargetPattern(targetWord);
  const parts = pattern ? sentence.split(pattern) : [sentence];

  return (
    <div>
      <h3 className="text-xs font-semibold text-ink-soft">例句</h3>
      <p lang="en" className="mt-1 break-words text-sm leading-relaxed text-ink">
        “{parts.map((part, index) =>
          index % 2 === 0 ? part : (
            <strong key={index} className="font-semibold">{part}</strong>
          )
        )}”
      </p>
      {translation && (
        <p className="mt-1 break-words text-sm leading-relaxed text-ink-soft">{translation}</p>
      )}
    </div>
  );
}

const TOGGLE_BUTTON =
  "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[0.75rem] font-medium transition-colors disabled:opacity-40";
const TOGGLE_ON = "bg-forest text-paper";
const TOGGLE_OFF = "bg-paper-deep text-ink-soft hover:bg-forest-soft hover:text-forest";

export function ReviewCard({ word, index, total, preview = null, onResult }: ReviewCardProps) {
  const [revealed, setRevealed] = useState(false);
  // 防抖：一次作答只提交一次（卡片按 word.id 重新挂载，进入下一词自动复位）
  const [submitting, setSubmitting] = useState(false);
  // 例句挖空偏好：默认开启；组件按 word.id 重新挂载，因此每张卡会重新读取偏好
  const [clozeEnabled, setClozeEnabled] = useState<boolean>(readClozePreference);

  const clozeExample = buildClozeExample(word);
  const clozeAvailable = clozeExample !== null;
  const clozeFront = clozeEnabled ? clozeExample : null;
  const answerSentence = clozeFront?.sentence ?? word.exampleEn;
  const answerTranslation = clozeFront ? clozeFront.translation : word.exampleCn;
  // 单词卡模式单词已可见，结构提示（首字母/字母数）没有信息量 → 只在挖空模式显示
  const hints = buildReviewHints(word, { includeStructure: clozeFront !== null });
  const [hintCount, setHintCount] = useState(0);
  const meaningExtras = (word.meaningCnExtra ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  // 词典释义是多行「词性组」：多词性分行渲染，同词性合并成一行
  const meaningGroups = parseMeaningGroups(word.meaningCn);
  const meaningPositions = distinctPositions(meaningGroups);
  const meaningFlat = formatMeaningCn(word.meaningCn);

  const handleReveal = useCallback(() => {
    setRevealed(true);
    // Auto-speak the word on reveal
    speakWord(word.word, "us");
  }, [word.word]);

  function handleClozeSwitch(enabled: boolean) {
    setClozeEnabled(enabled);
    saveClozePreference(enabled);
    // 模式切换后提示数量会变（单词卡模式跳过结构提示），重置已显示进度
    setHintCount(0);
  }

  function handleGrade(result: ReviewResult) {
    if (submitting) return;
    setSubmitting(true);
    // 父级保存失败时恢复按钮，避免一直停留在"提交中"状态
    void (async () => {
      try {
        await onResult(result);
      } catch {
        setSubmitting(false);
      }
    })();
  }

  return (
    <div className="space-y-3">
      {/* Progress：一条森林绿细线 */}
      <div className="flex items-center gap-2.5">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line/60">
          <div
            className="h-full rounded-full bg-forest transition-all"
            style={{ width: `${((index) / total) * 100}%` }}
          />
        </div>
        <span className="flex-shrink-0 text-xs tabular-nums text-ink-soft">
          {index + 1} / {total}
        </span>
      </div>

      {/* 正面模式切换：仅未揭晓时显示 */}
      {!revealed && (
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => handleClozeSwitch(true)}
            aria-pressed={clozeFront !== null}
            disabled={!clozeAvailable}
            title={
              clozeAvailable
                ? "正面显示挖空例句"
                : "该词条暂无包含目标词的例句，自动使用单词卡"
            }
            className={`${TOGGLE_BUTTON} ${clozeFront !== null ? TOGGLE_ON : TOGGLE_OFF}`}
          >
            <Icon name="pen" size={13} />
            例句挖空
          </button>
          <button
            type="button"
            onClick={() => handleClozeSwitch(false)}
            aria-pressed={clozeFront === null}
            className={`${TOGGLE_BUTTON} ${clozeFront === null ? TOGGLE_ON : TOGGLE_OFF}`}
          >
            <Icon name="cards" size={13} />
            单词卡
          </button>
        </div>
      )}

      {/* Card front：一张居中的纸卡 */}
      {clozeFront ? (
        <div className={`card px-5 text-center ${revealed ? "py-5" : "py-9"}`}>
          {!revealed && (
            <p className="mb-5 text-xs uppercase tracking-[0.22em] text-ink-soft">
              例句挖空 · Cloze
            </p>
          )}
          <MaskedSentence masked={clozeFront.masked} />
          {!revealed && (
            <p className="mt-6 text-[0.75rem] tracking-wide text-ink-faint">
              根据例句回忆这个单词
            </p>
          )}
        </div>
      ) : (
        <div className={`card px-5 text-center ${revealed ? "py-5" : "py-9"}`}>
          {!revealed && (
            <p className="mb-5 text-xs uppercase tracking-[0.22em] text-ink-soft">
              词汇卡 · Word
            </p>
          )}
          <h2 lang="en" className="break-words font-display text-[2.125rem] font-semibold leading-tight text-ink">
            {word.word}
          </h2>
          {word.partOfSpeech && (
            <p className="mt-2 text-xs text-ink-soft">{word.partOfSpeech}</p>
          )}
          <div className="mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-2">
            {word.phoneticUs && (
              <span className="text-xs text-ink-soft">美 /{word.phoneticUs}/</span>
            )}
            {word.phoneticUk && (
              <span className="text-xs text-ink-soft">英 /{word.phoneticUk}/</span>
            )}
            <SpeakButton word={word.word} accent="us" size="sm" />
            <SpeakButton word={word.word} accent="uk" size="sm" />
          </div>
          {word.tags && word.tags.length > 0 && (
            <div className="mt-3 flex flex-wrap justify-center gap-1.5">
              {word.tags.map((tag) => (
                <span key={tag} className="tag-purple text-[0.75rem]">
                  {tag}
                </span>
              ))}
            </div>
          )}
          {!revealed && (
            <p className="mt-6 text-[0.75rem] tracking-wide text-ink-faint">
              先在心里回忆，再翻开答案
            </p>
          )}
        </div>
      )}

      {/* 逐级提示：翻答案前可用，点一次显示下一级；翻答案后隐藏 */}
      {!revealed && hints.length > 0 && (
        <div className="space-y-2">
          {hintCount > 0 && (
            <ul className="space-y-1.5">
              {hints.slice(0, hintCount).map((hint) => (
                <li
                  key={hint.kind}
                  className="rounded-lg border border-line bg-paper-deep/60 px-3 py-2"
                >
                  <p className="text-[0.75rem] font-medium text-forest">{hint.label}</p>
                  <p className="mt-0.5 break-words text-[0.8125rem] leading-relaxed text-ink-soft">
                    {hint.text}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            onClick={() => setHintCount((count) => Math.min(count + 1, hints.length))}
            disabled={hintCount >= hints.length}
            className="btn-ghost w-full justify-center gap-1.5 py-2 text-sm text-ink-soft hover:bg-paper-deep disabled:opacity-60"
          >
            <Icon name="spark" size={15} />
            {hintCount >= hints.length
              ? "已显示全部提示"
              : `提示（已显示 ${hintCount}/${hints.length}）`}
          </button>
        </div>
      )}

      {/* Answer */}
      {!revealed ? (
        <button onClick={handleReveal} className="btn-secondary w-full py-3 text-sm">
          <Icon name="pen" size={15} />
          显示答案
        </button>
      ) : (
        <>
          <div className="card space-y-4 p-4">
            {/* 挖空模式下答案区最上方先亮出单词，再给释义与完整例句 */}
            {clozeFront && (
              <div className="border-b border-line pb-3">
                <h2 lang="en" className="break-words font-display text-[2rem] font-semibold leading-tight text-ink">
                  {word.word}
                </h2>
                {(word.partOfSpeech || word.phoneticUs || word.phoneticUk) && (
                  <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-soft">
                    {word.partOfSpeech && <span className="italic">{word.partOfSpeech}</span>}
                    {word.phoneticUs && <span>美 /{word.phoneticUs}/</span>}
                    {word.phoneticUk && <span>英 /{word.phoneticUk}/</span>}
                  </div>
                )}
              </div>
            )}

            <div>
              <h3 className="text-xs font-semibold text-ink-soft">中文释义</h3>
              {meaningPositions.length > 1 ? (
                <div className="mt-1 space-y-1">
                  {meaningGroups.map((group, index) => (
                    <p
                      key={`${group.pos ?? "x"}-${index}`}
                      className="break-words text-lg font-semibold leading-snug text-ink"
                    >
                      {group.pos && (
                        <span className="mr-1.5 text-sm font-normal text-ink-soft">
                          {group.pos}
                        </span>
                      )}
                      {group.senses.join("；")}
                    </p>
                  ))}
                </div>
              ) : (
                <p className="mt-1 break-words text-lg font-semibold leading-snug text-ink">
                  {meaningFlat}
                </p>
              )}
              {meaningExtras.length > 0 && (
                <div className="mt-2 rounded-lg border border-line bg-paper-deep/40 px-2.5 py-2">
                  <p className="text-xs font-medium text-ink-soft">
                    AI 补充义项
                  </p>
                  <ul className="mt-0.5 space-y-0.5">
                    {meaningExtras.map((item) => (
                      <li
                        key={item}
                        className="break-words text-sm leading-relaxed text-ink-soft"
                      >
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            {word.meaningEn && (
              <div>
                <h3 className="text-xs font-semibold text-ink-soft">英文释义</h3>
                <p lang="en" className="mt-1 break-words text-sm leading-relaxed text-ink">
                  {word.meaningEn}
                </p>
              </div>
            )}

            {answerSentence && (
              <AnswerExample
                sentence={answerSentence}
                translation={answerTranslation}
                targetWord={word.word}
              />
            )}
          </div>

          <div className="grid grid-cols-3 gap-2">
            {GRADE_BUTTONS.map(({ result, label, className }) => {
              const intervalLabel = preview?.[result]?.label;
              return (
                <button
                  key={result}
                  type="button"
                  onClick={() => handleGrade(result)}
                  disabled={submitting}
                  title={
                    intervalLabel
                      ? `${label}：下次约 ${intervalLabel}后复习`
                      : label
                  }
                  className={`flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-paper border py-2.5 text-sm font-medium transition-colors active:scale-[0.98] disabled:opacity-50 disabled:active:scale-100 ${className}`}
                >
                  <span className="leading-tight">{label}</span>
                  {intervalLabel && (
                    <span className="max-w-full text-xs leading-tight tabular-nums">
                      {intervalLabel}后
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
