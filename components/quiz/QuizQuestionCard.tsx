"use client";

import type { QuizQuestion } from "@/lib/quiz";
import { SpeakButton } from "@/components/SpeakButton";
import { Icon } from "@/components/ui/Icon";
import { sourceDomainLabel } from "@/components/quiz/utils";

interface QuizQuestionCardProps {
  question: QuizQuestion;
  index: number;
  total: number;
  correctCount: number;
  answered: boolean;
  selectedIndex: number | null;
  onSelect: (optionIndex: number) => void;
  onNext: () => void;
}

const OPTION_BASE =
  "w-full min-w-0 text-left py-3 px-4 rounded-xl border transition-all break-words flex items-center justify-between gap-2";

/** 猜词题干 + 4 个选项 + 即时反馈（不写任何复习数据） */
export function QuizQuestionCard({
  question,
  index,
  total,
  correctCount,
  answered,
  selectedIndex,
  onSelect,
  onNext,
}: QuizQuestionCardProps) {
  const { word, options, correctIndex } = question;
  const isCorrect = answered && selectedIndex === correctIndex;
  const isLast = index + 1 >= total;
  const phoneticUs = word.phoneticUs ? `美 /${word.phoneticUs}/` : "";
  const phoneticUk = word.phoneticUk ? `英 /${word.phoneticUk}/` : "";

  function optionClass(optionIndex: number): string {
    if (!answered) {
      return `${OPTION_BASE} border-line-strong bg-card text-ink hover:border-forest/50 hover:bg-forest-soft/40 active:scale-[0.99]`;
    }
    if (optionIndex === correctIndex) {
      return `${OPTION_BASE} border-forest/40 bg-forest-soft text-forest`;
    }
    if (optionIndex === selectedIndex) {
      return `${OPTION_BASE} border-clay/40 bg-clay-soft text-clay`;
    }
    return `${OPTION_BASE} border-line bg-paper/60 text-ink-faint opacity-70`;
  }

  return (
    <div className="space-y-3.5">
      {/* 进度 + 本组已答对 */}
      <div className="flex items-center gap-2">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line/70">
          <div
            className="h-full rounded-full bg-forest transition-all"
            style={{ width: `${((index + (answered ? 1 : 0)) / total) * 100}%` }}
          />
        </div>
        <span className="flex-shrink-0 text-xs tabular-nums text-ink-faint">
          {index + 1} / {total}
        </span>
        <span className="flex flex-shrink-0 items-center gap-1 text-xs tabular-nums text-forest">
          <Icon name="check" size={13} />
          {correctCount}
        </span>
      </div>

      {/* 题干 */}
      <div className="card p-5 text-center">
        <h2 className="break-words font-display text-3xl font-semibold leading-tight text-ink">
          {word.word}
        </h2>
        {(phoneticUs || phoneticUk) && (
          <p className="mt-1.5 text-xs text-ink-faint">
            {phoneticUs}
            {phoneticUs && phoneticUk ? "  " : ""}
            {phoneticUk}
          </p>
        )}
        <div className="mt-2.5 flex items-center justify-center gap-2">
          <SpeakButton word={word.word} accent="us" size="sm" />
          <SpeakButton word={word.word} accent="uk" size="sm" />
        </div>
        <p className="mt-2 text-[0.75rem] text-ink-faint">选出正确的中文释义</p>
      </div>

      {/* 选项 */}
      <div className="space-y-2">
        {options.map((option, optionIndex) => {
          const showCheck = answered && optionIndex === correctIndex;
          const showCross = answered && optionIndex === selectedIndex && optionIndex !== correctIndex;
          return (
            <button
              key={`${optionIndex}-${option}`}
              type="button"
              onClick={() => onSelect(optionIndex)}
              disabled={answered}
              className={optionClass(optionIndex)}
            >
              <span className="min-w-0">{option}</span>
              {showCheck && (
                <Icon name="check" size={16} className="flex-shrink-0" />
              )}
              {showCross && <Icon name="x" size={16} className="flex-shrink-0" />}
            </button>
          );
        })}
      </div>

      {/* 即时反馈 */}
      {answered && (
        <div
          className={`space-y-2 rounded-xl border p-3.5 ${
            isCorrect ? "border-forest/30 bg-forest-soft/60" : "border-clay/30 bg-clay-soft/60"
          }`}
        >
          <p
            className={`flex items-center gap-1.5 text-sm font-medium ${
              isCorrect ? "text-forest" : "text-clay"
            }`}
          >
            <Icon name={isCorrect ? "check" : "x"} size={16} />
            {isCorrect ? "答对了" : "答错了"}
          </p>
          <p className="break-words text-xs text-ink-soft">
            正确释义：<span className="font-medium text-ink">{options[correctIndex]}</span>
          </p>

          {/* 答错时展示来源 / 语境，方便回忆出题场景 */}
          {!isCorrect && (word.contextExcerpt || word.sourceUrl) && (
            <div className="space-y-1 pt-0.5">
              {word.contextExcerpt && (
                <p className="line-clamp-3 break-words text-xs italic text-ink-faint">
                  “{word.contextExcerpt}”
                </p>
              )}
              {word.sourceUrl && (
                <a
                  href={word.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block truncate text-[0.75rem] text-forest hover:underline"
                  title={word.sourceUrl}
                >
                  来源：{sourceDomainLabel(word)}
                </a>
              )}
            </div>
          )}

          <button type="button" onClick={onNext} className="btn-primary w-full py-2.5 text-sm">
            {isLast ? "查看结果 →" : "下一题 →"}
          </button>
        </div>
      )}
    </div>
  );
}
