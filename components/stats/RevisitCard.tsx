import Link from "next/link";
import type { WordEntry } from "@/lib/types";
import { sourceDomainLabel } from "@/components/stats/utils";
import { Icon } from "@/components/ui/Icon";
import { formatMeaningCn } from "@/lib/meaning";

interface RevisitCardProps {
  word: WordEntry | null;
  /** 本地随机再抽一个（不改每日种子） */
  onNext: () => void;
}

/** 温故卡：每天一个旧词闪回，带释义 / 来源 / 语境 */
export function RevisitCard({ word, onNext }: RevisitCardProps) {
  if (!word) {
    return (
      <div className="space-y-2.5">
        <p className="text-sm leading-relaxed text-ink-soft">
          暂时没有适合回顾的旧词（需要至少一个有中文释义的词条）。
        </p>
        <Link href="/capture" className="btn-secondary px-3 py-1.5 text-xs">
          去收词
          <Icon name="arrow-right" size={14} />
        </Link>
      </div>
    );
  }

  const phonetic = word.phoneticUs ? `美 /${word.phoneticUs}/` : word.phoneticUk ? `英 /${word.phoneticUk}/` : "";

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words font-display text-[1.75rem] font-semibold leading-tight text-ink">
            {word.word}
          </p>
          {(word.partOfSpeech || phonetic) && (
            <p className="mt-0.5 truncate text-[0.75rem] text-ink-faint">
              {word.partOfSpeech}
              {word.partOfSpeech && phonetic ? " · " : ""}
              {phonetic}
            </p>
          )}
        </div>
        <span
          className="badge-ok max-w-[7rem] flex-shrink-0 truncate"
          title={word.sourceUrl ?? "手动录入"}
        >
          {sourceDomainLabel(word)}
        </span>
      </div>

      <p className="break-words text-sm leading-relaxed text-ink-soft">{formatMeaningCn(word.meaningCn)}</p>

      {word.contextExcerpt && (
        <p className="break-words border-l-2 border-amber/60 bg-paper-deep/40 px-3 py-2 text-[0.8125rem] italic leading-relaxed text-ink-soft line-clamp-3">
          “{word.contextExcerpt}”
        </p>
      )}

      {word.sourceUrl && (
        <a
          href={word.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="flex min-w-0 items-center gap-1 text-[0.75rem] text-forest hover:underline"
          title={word.sourceUrl}
        >
          <Icon name="bookmark" size={12} className="flex-shrink-0" />
          <span className="truncate">来源：{word.sourceUrl}</span>
        </a>
      )}

      <div className="flex items-center gap-2 pt-0.5">
        <Link href={`/words/${word.id}`} className="btn-primary flex-1 py-2 text-sm">
          看词条
          <Icon name="arrow-right" size={15} />
        </Link>
        <button type="button" onClick={onNext} className="btn-secondary flex-1 py-2 text-sm">
          <Icon name="refresh" size={15} />
          再抽一个
        </button>
      </div>
    </div>
  );
}
