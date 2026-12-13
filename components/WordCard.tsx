import Link from "next/link";
import type { WordEntry } from "@/lib/types";
import { formatDate, isOverdue } from "@/lib/utils";
import { getReviewIntervals } from "@/lib/review";
import { formatMeaningCn } from "@/lib/meaning";

interface WordCardProps {
  word: WordEntry;
}

function stageDots(stage: number): number {
  const stages = Math.max(1, getReviewIntervals().length);
  return Math.min(stages, Math.max(0, Math.round(stage)));
}

/**
 * 词条卡片：一张带批注的词汇卡。
 * 左侧英文词头用衬线体，释义单行；右侧到期状态；底部音标 + 阶段点 + 标签。
 */
export function WordCard({ word }: WordCardProps) {
  const due = isOverdue(word.nextReviewAt);
  const dots = stageDots(word.reviewStage);
  const totalStages = Math.max(1, getReviewIntervals().length);
  const phonetic = word.phoneticUs || word.phoneticUk;

  return (
    <Link href={`/words/${word.id}`} className="card-interactive block px-4 py-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="font-display text-[1.0625rem] font-semibold text-ink truncate">
              {word.word}
            </span>
            {phonetic && (
              <span className="text-[0.75rem] text-ink-faint font-normal truncate">
                /{phonetic}/
              </span>
            )}
            {word.partOfSpeech && (
              <span className="text-[0.75rem] text-ink-faint italic">{word.partOfSpeech}</span>
            )}
            {word.uncertain && <span className="badge-warn">待确认</span>}
          </div>
          <p className="mt-1 text-[0.875rem] leading-relaxed text-ink-soft line-clamp-2">
            {formatMeaningCn(word.meaningCn)}
          </p>
          <div className="mt-2 flex items-center gap-2 flex-wrap">
            <span className="flex items-center gap-[3px]" aria-label={`复习阶段 ${dots}/${totalStages}`}>
              {Array.from({ length: totalStages }).map((_, index) => (
                <span
                  key={index}
                  className={`h-1 w-2.5 rounded-full ${
                    index < dots ? "bg-forest" : "bg-line-strong"
                  }`}
                />
              ))}
            </span>
            {word.tags && word.tags.length > 0 && (
              <>
                {word.tags.slice(0, 2).map((tag) => (
                  <span key={tag} className="tag-purple text-[0.75rem]">
                    {tag}
                  </span>
                ))}
                {word.tags.length > 2 && (
                  <span className="tag-default text-[0.75rem]">+{word.tags.length - 2}</span>
                )}
              </>
            )}
          </div>
        </div>
        <div className="flex flex-col items-end gap-1 flex-shrink-0">
          <span className={due ? "badge-due" : "badge-ok"}>
            {due ? "待复习" : formatDate(word.nextReviewAt)}
          </span>
          {word.wrongCount > 0 && (
            <span className="text-[0.75rem] text-clay/80">错 {word.wrongCount}</span>
          )}
        </div>
      </div>
    </Link>
  );
}
