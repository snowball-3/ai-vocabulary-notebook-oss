"use client";

import Link from "next/link";
import type { QuizQuestion } from "@/lib/quiz";
import { Icon, type IconName } from "@/components/ui/Icon";
import { formatDuration } from "@/components/quiz/utils";

export interface QuizAnswerRecord {
  questionIndex: number;
  chosenIndex: number;
  correct: boolean;
}

interface QuizResultProps {
  questions: QuizQuestion[];
  answers: QuizAnswerRecord[];
  elapsedMs: number;
  onRestart: () => void;
}

/** 成绩档位 → 线性图标与语义色（不用高饱和 emoji / 红绿） */
function scoreVisual(rate: number): { icon: IconName; className: string } {
  if (rate >= 90) return { icon: "target", className: "text-forest" };
  if (rate >= 70) return { icon: "spark", className: "text-forest" };
  if (rate >= 40) return { icon: "book", className: "text-amber" };
  return { icon: "book", className: "text-ink-faint" };
}

/** 结束页：正确数 / 用时 / 错题清单 + 词条链接 / 再来一组 */
export function QuizResult({ questions, answers, elapsedMs, onRestart }: QuizResultProps) {
  const total = questions.length;
  const correctCount = answers.filter((answer) => answer.correct).length;
  const rate = total > 0 ? Math.round((correctCount / total) * 100) : 0;
  const visual = scoreVisual(rate);
  const wrongItems = answers
    .filter((answer) => !answer.correct)
    .map((answer) => ({ answer, question: questions[answer.questionIndex] }))
    .filter((item): item is { answer: QuizAnswerRecord; question: QuizQuestion } => Boolean(item.question));

  return (
    <div className="animate-fade-in space-y-4">
      {/* 成绩 */}
      <div className="card p-6 text-center">
        <Icon name={visual.icon} size={40} className={`mx-auto mb-2 ${visual.className}`} />
        <h2 className="mb-3 font-display text-lg font-semibold text-ink">本组完成！</h2>
        <div className="flex items-end justify-center gap-1.5">
          <span className="font-display text-4xl font-semibold tabular-nums text-forest">
            {correctCount}
          </span>
          <span className="mb-1 text-lg text-ink-faint">/ {total}</span>
        </div>
        <p className="mt-1 text-xs text-ink-faint">答对 {rate}%</p>

        <div className="mt-4 grid grid-cols-2 gap-2">
          <div className="stat-card">
            <p className="text-lg font-bold tabular-nums text-forest">{correctCount}</p>
            <p className="text-[0.75rem] text-ink-faint">答对</p>
          </div>
          <div className="stat-card">
            <p className="text-lg font-bold tabular-nums text-amber">
              {formatDuration(elapsedMs)}
            </p>
            <p className="text-[0.75rem] text-ink-faint">用时</p>
          </div>
        </div>
      </div>

      {/* 错题清单 */}
      <div className="card space-y-2.5 p-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 font-display text-sm font-semibold text-ink">
            <Icon name="x" size={14} className="text-clay" />
            本组错题
          </h3>
          <span className="flex-shrink-0 text-xs tabular-nums text-ink-faint">
            {wrongItems.length} 个
          </span>
        </div>

        {wrongItems.length === 0 ? (
          <p className="flex items-center gap-1.5 text-sm text-ink-soft">
            <Icon name="target" size={15} className="text-forest" />
            全对，这组没有错题
          </p>
        ) : (
          <ul className="space-y-1.5">
            {wrongItems.map(({ question }) => (
              <li key={question.word.id}>
                <Link
                  href={`/words/${question.word.id}`}
                  className="block min-w-0 rounded-lg px-2.5 py-2 transition-colors hover:bg-paper"
                >
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-ink">
                      {question.word.word}
                    </span>
                    <span className="flex flex-shrink-0 items-center gap-0.5 text-[0.75rem] text-forest">
                      看词条
                      <Icon name="arrow-right" size={12} />
                    </span>
                  </div>
                  <p className="break-words text-xs text-ink-soft">
                    正确释义：{question.options[question.correctIndex]}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-2">
        <button type="button" onClick={onRestart} className="btn-primary w-full py-3">
          <Icon name="refresh" size={16} />
          再来一组
        </button>
        <Link href="/" className="btn-secondary w-full py-3">
          返回首页
        </Link>
        <p className="text-center text-[0.75rem] leading-relaxed text-ink-faint">
          猜词只是复习小游戏：不会写入复习记录，也不影响复习计划。
        </p>
      </div>
    </div>
  );
}
