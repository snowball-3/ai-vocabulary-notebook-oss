"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { storage } from "@/lib/storage/indexeddb";
import type { WordEntry } from "@/lib/types";
import { WordDetail } from "@/components/WordDetail";
import { LoadingState } from "@/components/LoadingState";
import { EmptyState } from "@/components/EmptyState";
import { BackButton } from "@/components/ui/BackButton";

export default function WordPage() {
  const params = useParams();
  const id = params.id as string;
  const [word, setWord] = useState<WordEntry | null | undefined>(undefined);

  useEffect(() => {
    storage.getWordById(id).then((w) => setWord(w ?? null));
  }, [id]);

  return (
    <div className="flex min-h-screen flex-col bg-shimmer">
      <header className="glass sticky top-0 z-20">
        <div className="flex items-center gap-3 px-5 py-3">
          <BackButton className="flex-shrink-0 text-ink-faint transition-colors hover:text-forest" iconSize={19} />
          <h1 className="min-w-0 flex-1 truncate font-display text-lg font-semibold text-ink">
            词条详情
          </h1>
        </div>
      </header>

      <main className="flex-1 px-4 py-4">
        {word === undefined ? (
          <LoadingState />
        ) : word === null ? (
          <EmptyState
            title="词条不存在"
            description="该词条可能已被删除"
            action={
              <Link href="/" className="btn-primary">
                返回首页
              </Link>
            }
          />
        ) : (
          <WordDetail word={word} />
        )}
      </main>
    </div>
  );
}