"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { WordEntry } from "@/lib/types";
import { storage } from "@/lib/storage/indexeddb";
import { WordCard } from "@/components/WordCard";
import { LoadingState } from "@/components/LoadingState";
import { EmptyState } from "@/components/EmptyState";
import { BackButton } from "@/components/ui/BackButton";
import { useSyncApplied } from "@/lib/sync/use-sync";

export default function WrongWordsPage() {
  const [words, setWords] = useState<WordEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const syncApplied = useSyncApplied();

  useEffect(() => {
    storage.getWrongWords().then((w) => {
      setWords(w);
      setLoading(false);
    });
  }, [syncApplied]);

  return (
    <div className="flex min-h-screen flex-col bg-shimmer">
      <header className="glass sticky top-0 z-20">
        <div className="flex items-center gap-3 px-5 py-3">
          <BackButton className="flex-shrink-0 text-ink-faint transition-colors hover:text-forest" iconSize={19} />
          <h1 className="min-w-0 flex-1 truncate font-display text-lg font-semibold text-ink">
            错题本
          </h1>
          {!loading && words.length > 0 && (
            <span className="badge-danger flex-shrink-0">{words.length} 个</span>
          )}
        </div>
      </header>

      <main className="flex-1 px-4 py-4">
        {loading ? (
          <LoadingState />
        ) : words.length === 0 ? (
          <EmptyState
            title="没有错题"
            description="还没有答错过的单词，继续保持！"
            icon="target"
            action={
              <Link href="/" className="btn-secondary">
                返回首页
              </Link>
            }
          />
        ) : (
          <div className="space-y-2.5">
            <p className="section-title px-1">按错误次数排序</p>
            {words.map((w) => (
              <WordCard key={w.id} word={w} />
            ))}
          </div>
        )}
      </main>
    </div>
  );
}