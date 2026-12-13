"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { WordEntry } from "@/lib/types";
import { buildWordCloud, type CloudColor } from "@/lib/word-cloud";
import { getReviewIntervals } from "@/lib/review";
import { Icon } from "@/components/ui/Icon";
import { formatMeaningCn } from "@/lib/meaning";

const COLOR_VAR: Record<CloudColor, string> = {
  forest: "var(--forest)",
  amber: "var(--amber)",
  "ink-soft": "var(--ink-soft)",
};

interface WordCloudProps {
  words: WordEntry[];
}

/**
 * 词云：字号按 ECDICT 词频、颜色按复习阶段；点击词进详情。
 * 支持按标签筛选 & 只看未掌握；布局由 lib/word-cloud 纯函数生成（无第三方库）。
 */
export function WordCloud({ words }: WordCloudProps) {
  const router = useRouter();
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [onlyUnmastered, setOnlyUnmastered] = useState(false);

  const maxStage = Math.max(0, getReviewIntervals().length - 1);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const word of words) {
      for (const tag of word.tags ?? []) {
        if (tag) set.add(tag);
      }
    }
    return Array.from(set).sort().slice(0, 10);
  }, [words]);

  const filtered = useMemo(() => {
    let list = words;
    if (activeTag) {
      list = list.filter((word) => (word.tags ?? []).includes(activeTag));
    }
    if (onlyUnmastered) {
      list = list.filter((word) => (word.reviewStage ?? 0) < maxStage);
    }
    return list;
  }, [words, activeTag, onlyUnmastered, maxStage]);

  const cloud = useMemo(() => buildWordCloud(filtered, { maxWords: 30 }), [filtered]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setActiveTag(null)}
          className={activeTag === null ? "tag-active" : "tag-default"}
        >
          全部
        </button>
        {allTags.map((tag) => (
          <button
            key={tag}
            type="button"
            onClick={() => setActiveTag(activeTag === tag ? null : tag)}
            className={activeTag === tag ? "tag-active" : "tag-default"}
          >
            {tag}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setOnlyUnmastered((value) => !value)}
          className={`ml-auto inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[0.75rem] font-medium transition-colors ${
            onlyUnmastered
              ? "border-forest/30 bg-forest-soft text-forest"
              : "border-line-strong text-ink-soft hover:border-forest hover:text-forest"
          }`}
        >
          <Icon name={onlyUnmastered ? "check" : "target"} size={12} />
          只看未掌握
        </button>
      </div>

      {cloud.words.length === 0 ? (
        <p className="rounded-paper border border-line bg-card px-4 py-8 text-center text-sm text-ink-faint">
          这个筛选下还没有可展示的词。
        </p>
      ) : (
        <svg
          viewBox={`0 0 ${cloud.width} ${cloud.height}`}
          className="h-auto w-full select-none"
          role="img"
          aria-label="词库词云"
        >
          {cloud.words.map((item) => (
            <text
              key={item.key}
              x={cloud.width / 2 + item.x}
              y={cloud.height / 2 + item.y}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize={item.fontSize}
              fill={COLOR_VAR[item.color]}
              className="cursor-pointer font-display transition-opacity hover:opacity-70"
              onClick={() => router.push(`/words/${item.wordId}`)}
            >
              <title>{`${item.text} · ${formatMeaningCn(item.meaningCn)}`}</title>
              {item.text}
            </text>
          ))}
        </svg>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.75rem] text-ink-faint">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-amber" />
          新词（阶段 0–1）
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-ink-soft" />
          复习中（2–3）
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-forest" />
          已掌握（≥4）
        </span>
        <span className="ml-auto">最多显示 30 个 · 字号 ∝ ECDICT 词频（未收录词按阶段兜底）</span>
      </div>
    </div>
  );
}
