"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { buildDictionaryWordEntry, enrichWordWithAi } from "@/lib/capture";
import { lookupDict, type DictEntry } from "@/lib/dict";
import {
  MAX_ARTICLE_LENGTH,
  parseArticle,
  type ReaderParagraph,
  type ReaderSentence,
  type ReaderToken,
} from "@/lib/reader";
import { getArticleGapMs, speakText } from "@/lib/speech";
import { storage } from "@/lib/storage/indexeddb";
import { showToast } from "@/components/Toast";
import { BackButton } from "@/components/ui/BackButton";
import { EmptyState } from "@/components/EmptyState";
import { Icon } from "@/components/ui/Icon";

const READER_TEXT_KEY = "ai-vocab-reader-text";
const NOOP_SUBSCRIBE = () => () => {};

const EXAM_TAG_LABELS: Record<string, string> = {
  zk: "中考",
  gk: "高考",
  cet4: "四级",
  cet6: "六级",
  ky: "考研",
  ielts: "雅思",
  toefl: "托福",
  gre: "GRE",
};

function readSavedText(): string {
  if (typeof window === "undefined") return "";
  try {
    const raw = window.localStorage.getItem(READER_TEXT_KEY);
    return typeof raw === "string" ? raw.slice(0, MAX_ARTICLE_LENGTH) : "";
  } catch {
    return "";
  }
}

function writeSavedText(text: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(READER_TEXT_KEY, text.slice(0, MAX_ARTICLE_LENGTH));
  } catch {
    // 隐私模式等写不进去：不影响本次阅读
  }
}

function clearSavedText(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(READER_TEXT_KEY);
  } catch {
    // ignore
  }
}

const getServerSavedText = () => "";

type ViewMode = "edit" | "read";

interface WordPanelState {
  word: string;
  normalized: string;
  sentence: string;
  status: "loading" | "ready" | "missing" | "error";
  entry: DictEntry | null;
  adding: boolean;
  added: boolean;
  addedWordId: string | null;
}

// ─────────────────────────────────────────────────────────────
// 阅读渲染：段落块用 memo，避免翻页/高亮时重渲染整篇文章
// ─────────────────────────────────────────────────────────────

interface ParagraphBlockProps {
  paragraph: ReaderParagraph;
  activeSentenceId: string | null;
  onWordClick: (token: ReaderToken, sentencePlain: string) => void;
  onSentenceClick: (sentenceId: string) => void;
}

const ParagraphBlock = memo(function ParagraphBlock({
  paragraph,
  activeSentenceId,
  onWordClick,
  onSentenceClick,
}: ParagraphBlockProps) {
  return (
    <p className="mb-4 break-words font-display text-[1.0625rem] leading-relaxed text-ink last:mb-0 sm:text-[1.125rem] sm:leading-8">
      {paragraph.sentences.map((sentence) => {
        const isActive = sentence.id === activeSentenceId;
        return (
          <span
            key={sentence.id}
            onClick={() => onSentenceClick(sentence.id)}
            title="点击从这句开始朗读"
            className={`cursor-pointer rounded-sm transition-colors ${
              isActive ? "bg-forest-soft text-forest" : "hover:bg-paper-deep/60"
            }`}
          >
            {sentence.tokens.map((token, tokenIndex) =>
              token.word ? (
                <button
                  key={tokenIndex}
                  type="button"
                  title={`查词典：${token.text}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onWordClick(token, sentence.plain);
                  }}
                  className="-mx-0.5 inline rounded px-0.5 align-baseline text-inherit hover:bg-forest-soft hover:text-forest"
                >
                  {token.text}
                </button>
              ) : (
                <span key={tokenIndex}>{token.text}</span>
              )
            )}
          </span>
        );
      })}
    </p>
  );
});

// ─────────────────────────────────────────────────────────────
// 阅读页
// ─────────────────────────────────────────────────────────────

export default function ReaderPage() {
  const savedText = useSyncExternalStore(NOOP_SUBSCRIBE, readSavedText, getServerSavedText);

  const [draft, setDraft] = useState<string | null>(null);
  const [viewOverride, setViewOverride] = useState<ViewMode | null>(null);
  const text = draft ?? savedText;
  const view: ViewMode = viewOverride ?? (savedText.trim().length > 0 ? "read" : "edit");

  // 编辑态：防抖持久化 + 卸载时兜底保存
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestTextRef = useRef("");

  // 朗读（逐句 TTS）
  const [playing, setPlaying] = useState(false);
  const [pausedIndex, setPausedIndex] = useState<number | null>(null);
  const [activeSentenceId, setActiveSentenceId] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [ttsError, setTtsError] = useState<string | null>(null);

  const playingRef = useRef(false);
  const indexRef = useRef(0);
  const pausedIndexRef = useRef<number | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  const gapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sentenceListRef = useRef<ReaderSentence[]>([]);
  const sentenceIndexMapRef = useRef<Map<string, number>>(new Map());
  const speakCurrentRef = useRef<() => void>(() => {});
  const playFromRef = useRef<(index: number) => void>(() => {});

  // 词典面板
  const [wordPanel, setWordPanel] = useState<WordPanelState | null>(null);
  const lookupSeqRef = useRef(0);

  const paragraphs = useMemo(
    () => (view === "read" ? parseArticle(text) : []),
    [view, text]
  );
  const sentenceList = useMemo(
    () => paragraphs.flatMap((paragraph) => paragraph.sentences),
    [paragraphs]
  );
  const sentenceCount = sentenceList.length;

  useEffect(() => {
    sentenceListRef.current = sentenceList;
    const indexMap = new Map<string, number>();
    sentenceList.forEach((sentence, index) => indexMap.set(sentence.id, index));
    sentenceIndexMapRef.current = indexMap;
  }, [sentenceList]);

  function clearGapTimer() {
    if (gapTimerRef.current) {
      clearTimeout(gapTimerRef.current);
      gapTimerRef.current = null;
    }
  }

  const stopPlayback = useCallback(() => {
    playingRef.current = false;
    if (gapTimerRef.current) {
      clearTimeout(gapTimerRef.current);
      gapTimerRef.current = null;
    }
    cancelRef.current?.();
    cancelRef.current = null;
    pausedIndexRef.current = null;
    setPlaying(false);
    setPausedIndex(null);
    setActiveIndex(null);
    setActiveSentenceId(null);
  }, []);

  const speakCurrent = useCallback(() => {
    if (!playingRef.current) return;
    const list = sentenceListRef.current;
    const index = indexRef.current;
    const sentence = list[index];
    if (!sentence) {
      stopPlayback();
      return;
    }
    setActiveSentenceId(sentence.id);
    setActiveIndex(index);
    const result = speakText(sentence.plain, "us", {
      purpose: "article",
      onEnd: () => {
        if (!playingRef.current) return;
        const nextIndex = indexRef.current + 1;
        if (nextIndex >= sentenceListRef.current.length) {
          stopPlayback();
          return;
        }
        indexRef.current = nextIndex;
        // 句间停顿可调（设置页「语音与发音」，默认 0.8 秒）
        gapTimerRef.current = setTimeout(() => {
          gapTimerRef.current = null;
          speakCurrentRef.current();
        }, getArticleGapMs());
      },
      onError: () => {
        if (!playingRef.current) return;
        setTtsError("语音合成失败：可检查系统语音包，或继续点词阅读。");
        stopPlayback();
      },
    });
    if (!result.supported) {
      setTtsError("当前浏览器不支持语音合成。");
      stopPlayback();
      return;
    }
    cancelRef.current = result.cancel;
  }, [stopPlayback]);

  useEffect(() => {
    speakCurrentRef.current = speakCurrent;
  }, [speakCurrent]);

  function playFrom(startIndex: number) {
    const list = sentenceListRef.current;
    if (list.length === 0) {
      setTtsError("没有可朗读的句子，先粘贴并开始阅读。");
      return;
    }
    setTtsError(null);
    const clamped = Math.min(Math.max(0, startIndex), list.length - 1);
    indexRef.current = clamped;
    pausedIndexRef.current = null;
    setPausedIndex(null);
    playingRef.current = true;
    setPlaying(true);
    cancelRef.current?.();
    cancelRef.current = null;
    clearGapTimer();
    speakCurrentRef.current();
  }

  useEffect(() => {
    playFromRef.current = playFrom;
  });

  function handlePause() {
    const list = sentenceListRef.current;
    const paused = list[indexRef.current];
    playingRef.current = false;
    clearGapTimer();
    cancelRef.current?.();
    cancelRef.current = null;
    setPlaying(false);
    if (paused) {
      pausedIndexRef.current = indexRef.current;
      setPausedIndex(indexRef.current);
      setActiveIndex(indexRef.current);
      setActiveSentenceId(paused.id);
    } else {
      pausedIndexRef.current = null;
      setPausedIndex(null);
      setActiveIndex(null);
      setActiveSentenceId(null);
    }
  }

  function handlePlayPause() {
    if (playing) {
      handlePause();
      return;
    }
    const resumeIndex = pausedIndexRef.current ?? 0;
    playFrom(resumeIndex);
  }

  function handleViewChange(next: ViewMode) {
    stopPlayback();
    setTtsError(null);
    if (next === "read") {
      const clipped = text.slice(0, MAX_ARTICLE_LENGTH);
      if (!clipped.trim()) {
        showToast("先粘贴一段英文文章", "info");
        return;
      }
      latestTextRef.current = clipped;
      writeSavedText(clipped);
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      setDraft(clipped);
      setViewOverride("read");
      return;
    }
    setViewOverride("edit");
  }

  function handleClear() {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    latestTextRef.current = "";
    clearSavedText();
    stopPlayback();
    setTtsError(null);
    setDraft("");
    setViewOverride("edit");
    setWordPanel(null);
    lookupSeqRef.current += 1;
    showToast("已清空文章", "info");
  }

  function handleTextChange(value: string) {
    const clipped = value.slice(0, MAX_ARTICLE_LENGTH);
    latestTextRef.current = clipped;
    setDraft(clipped);
    // 用户开始编辑后固定为编辑态：避免防抖保存后 savedText 非空、界面自动跳去阅读态
    setViewOverride("edit");
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      writeSavedText(clipped);
    }, 350);
  }

  useEffect(() => {
    return () => {
      playingRef.current = false;
      if (gapTimerRef.current) {
        clearTimeout(gapTimerRef.current);
        gapTimerRef.current = null;
      }
      cancelRef.current?.();
      cancelRef.current = null;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        writeSavedText(latestTextRef.current);
      }
    };
  }, []);

  // ── 词典面板 ──

  const closeWordPanel = useCallback(() => {
    lookupSeqRef.current += 1;
    setWordPanel(null);
  }, []);

  const handleWordClick = useCallback((token: ReaderToken, sentencePlain: string) => {
    const rawWord = token.text.trim();
    if (!rawWord) return;
    const sequence = lookupSeqRef.current + 1;
    lookupSeqRef.current = sequence;
    setWordPanel({
      word: rawWord,
      normalized: token.normalized ?? rawWord.toLowerCase(),
      sentence: sentencePlain.slice(0, 280),
      status: "loading",
      entry: null,
      adding: false,
      added: false,
      addedWordId: null,
    });
    void (async () => {
      try {
        const entry = await lookupDict(rawWord);
        if (lookupSeqRef.current !== sequence) return;
        setWordPanel((prev) =>
          prev && prev.word === rawWord
            ? { ...prev, status: entry ? "ready" : "missing", entry }
            : prev
        );
      } catch {
        if (lookupSeqRef.current !== sequence) return;
        setWordPanel((prev) =>
          prev && prev.word === rawWord ? { ...prev, status: "error", entry: null } : prev
        );
      }
    })();
  }, []);

  const handleSentenceClick = useCallback((sentenceId: string) => {
    const index = sentenceIndexMapRef.current.get(sentenceId);
    if (index === undefined) return;
    playFromRef.current(index);
  }, []);

  async function handleAddWord() {
    const panel = wordPanel;
    if (!panel || !panel.entry || panel.adding || panel.added) return;
    setWordPanel((prev) => (prev ? { ...prev, adding: true } : prev));
    try {
      const wordEntry = buildDictionaryWordEntry(panel.entry, {
        contextExcerpt: panel.sentence || null,
        normalizedFallback: panel.normalized,
      });
      await storage.addWord(wordEntry);
      setWordPanel((prev) =>
        prev
          ? { ...prev, adding: false, added: true, addedWordId: wordEntry.id }
          : prev
      );
      showToast(`已加入生词本：${wordEntry.word}`, "success");
      // 词条已入库：AI 补例句/词族放后台，不阻塞阅读
      void enrichWordWithAi(wordEntry.id)
        .then((result) => {
          if (result.ok) {
            showToast(`「${wordEntry.word}」的例句与词族已补全`, "success");
          } else {
            showToast(`已入库；AI 补全失败：${result.error}`, "info");
          }
        })
        .catch(() => {
          showToast("已入库；AI 补全失败，可稍后在词条里重试", "info");
        });
    } catch (error) {
      setWordPanel((prev) => (prev ? { ...prev, adding: false } : prev));
      if (error instanceof Error && error.message === "DUPLICATE") {
        showToast("词库里已经有这个词了", "info");
      } else {
        showToast("加入生词本失败，请重试", "error");
      }
    }
  }

  useEffect(() => {
    if (!wordPanel) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeWordPanel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [wordPanel, closeWordPanel]);

  const examTags = useMemo(() => {
    if (!wordPanel?.entry) return [];
    return wordPanel.entry.tags
      .map((tag) => tag.trim().toLowerCase())
      .filter((tag) => Boolean(EXAM_TAG_LABELS[tag]))
      .map((tag) => ({ key: tag, label: EXAM_TAG_LABELS[tag] }));
  }, [wordPanel]);

  const isReading = view === "read";

  return (
    <div className="flex flex-col min-h-screen bg-shimmer">
      <header className="sticky top-0 z-20 glass">
        <div className="flex items-center gap-3 px-5 py-3">
          <BackButton className="btn-ghost flex-shrink-0 px-1.5 text-ink-soft" iconSize={20} />
          <div className="min-w-0 flex-1">
            <p className="section-title">Reader</p>
            <h1 className="font-display text-lg font-semibold leading-tight text-ink">文章阅读</h1>
          </div>
          {isReading && sentenceCount > 0 && (
            <span className="flex-shrink-0 text-xs tabular-nums text-ink-faint">
              {paragraphs.length} 段 · {sentenceCount} 句
            </span>
          )}
        </div>
      </header>

      <main className="flex-1 space-y-4 px-4 py-4">
        <p className="px-1 text-xs leading-relaxed text-ink-faint">
          点单词查本地词典并加入生词本；点句子或工具栏从该句朗读。文章只保存在本机浏览器。
        </p>

        {view === "edit" ? (
          <>
            <section className="card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="section-title">原文</p>
                <span
                  className={`text-xs tabular-nums ${
                    text.length >= MAX_ARTICLE_LENGTH ? "text-amber" : "text-ink-faint"
                  }`}
                >
                  {text.length.toLocaleString("zh-CN")} / {MAX_ARTICLE_LENGTH.toLocaleString("zh-CN")} 字符
                </span>
              </div>
              <textarea
                id="reader-text"
                value={text}
                onChange={(event) => handleTextChange(event.target.value)}
                aria-label="粘贴英文文章"
                placeholder="Paste an English article here..."
                className="input mt-2 min-h-[14rem] resize-y font-sans text-sm leading-relaxed"
                spellCheck={false}
              />
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => handleViewChange("read")}
                  disabled={!text.trim()}
                  className="btn-primary text-sm"
                >
                  开始阅读
                  <Icon name="arrow-right" size={15} />
                </button>
                <button
                  type="button"
                  onClick={handleClear}
                  disabled={!text && !savedText}
                  className="btn-secondary text-sm"
                >
                  <Icon name="trash" size={15} />
                  清空
                </button>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-ink-faint">
                最多 {MAX_ARTICLE_LENGTH.toLocaleString("zh-CN")} 字符；粘贴后自动保存在本机，下次打开会接着读。
              </p>
            </section>

            {!text.trim() && (
              <EmptyState
                icon="book"
                title="还没有文章"
                description="把一段英文粘贴到上面的输入框，点「开始阅读」：点单词查词典 / 加入生词本，点句子朗读。"
              />
            )}
          </>
        ) : (
          <>
            {/* 朗读工具栏 */}
            <section className="card p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handlePlayPause}
                    aria-label={playing ? "暂停朗读" : "播放全文"}
                    className="btn-primary px-3 py-1.5 text-sm"
                  >
                    <Icon name={playing ? "pause" : "volume"} size={15} />
                    {playing ? "暂停" : pausedIndex !== null ? "继续" : "播放全文"}
                  </button>
                  <span className="text-xs text-ink-faint" aria-live="polite">
                    {playing
                      ? `正在朗读第 ${(activeIndex ?? 0) + 1} / ${sentenceCount} 句`
                      : pausedIndex !== null
                        ? `已暂停在第 ${pausedIndex + 1} 句`
                        : `共 ${paragraphs.length} 段 · ${sentenceCount} 句`}
                  </span>
                </div>
                <div className="flex flex-shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleViewChange("edit")}
                    className="btn-secondary px-3 py-1.5 text-sm"
                  >
                    <Icon name="edit" size={15} />
                    编辑
                  </button>
                  <button
                    type="button"
                    onClick={handleClear}
                    aria-label="清空文章"
                    title="清空文章"
                    className="btn-ghost px-2 py-1.5"
                  >
                    <Icon name="trash" size={15} />
                  </button>
                </div>
              </div>
              {ttsError && (
                <p className="mt-2 flex items-start gap-1.5 text-xs leading-relaxed text-clay">
                  <Icon name="x" size={14} className="mt-0.5 flex-shrink-0" />
                  <span>{ttsError}</span>
                </p>
              )}
              <p className="mt-2 text-xs leading-relaxed text-ink-faint">
                语速与句间停顿可在「设置 → 语音与发音」调整；点击任意句子可以从该句开始读。
              </p>
            </section>

            {/* 正文 */}
            <article className="card p-5">
              {paragraphs.length === 0 ? (
                <p className="text-sm text-ink-faint">没有可阅读的句子，点「编辑」检查文章内容。</p>
              ) : (
                paragraphs.map((paragraph, paragraphIndex) => {
                  const containsActive =
                    activeSentenceId !== null &&
                    paragraph.sentences.some((sentence) => sentence.id === activeSentenceId);
                  return (
                    <ParagraphBlock
                      key={paragraphIndex}
                      paragraph={paragraph}
                      activeSentenceId={containsActive ? activeSentenceId : null}
                      onWordClick={handleWordClick}
                      onSentenceClick={handleSentenceClick}
                    />
                  );
                })
              )}
            </article>
          </>
        )}
      </main>

      {/* 点词面板：底部纸卡 */}
      {wordPanel && (
        <div className="fixed inset-0 z-40 flex items-end justify-center">
          <button
            type="button"
            aria-label="关闭词语面板"
            onClick={closeWordPanel}
            className="absolute inset-0 bg-ink/25"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`词语详情：${wordPanel.word}`}
            className="relative max-h-[80vh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-line bg-card px-5 pb-6 pt-4 shadow-paper"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="section-title">Dictionary</p>
                <h2 className="break-words font-display text-2xl font-semibold leading-tight text-ink">
                  {wordPanel.word}
                </h2>
                {wordPanel.status === "ready" && wordPanel.entry && (
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-faint">
                    {wordPanel.entry.phoneticUs && <span>/{wordPanel.entry.phoneticUs}/</span>}
                    {wordPanel.entry.partOfSpeech && (
                      <span className="text-ink-soft">{wordPanel.entry.partOfSpeech}</span>
                    )}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={closeWordPanel}
                aria-label="关闭"
                className="btn-ghost flex-shrink-0 px-1.5"
              >
                <Icon name="x" size={18} />
              </button>
            </div>

            {wordPanel.status === "loading" && (
              <p className="mt-3 text-sm text-ink-faint">正在查本地词典…</p>
            )}

            {wordPanel.status === "ready" && wordPanel.entry && (
              <div className="mt-3 space-y-2.5">
                <p className="whitespace-pre-line break-words text-sm leading-relaxed text-ink">
                  {wordPanel.entry.translation}
                </p>
                {examTags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {examTags.map((tag) => (
                      <span key={tag.key} className="badge-due">
                        {tag.label}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {wordPanel.status === "missing" && (
              <div className="mt-3 space-y-3">
                <p className="text-sm leading-relaxed text-ink-soft">
                  本地词典未收录这个词，可以用 AI 查词后再加入生词本。
                </p>
                <Link
                  href={`/add?word=${encodeURIComponent(wordPanel.word)}`}
                  className="btn-secondary text-sm"
                >
                  去添加页查词
                  <Icon name="arrow-right" size={15} />
                </Link>
              </div>
            )}

            {wordPanel.status === "error" && (
              <div className="mt-3 space-y-3">
                <p className="text-sm leading-relaxed text-ink-soft">
                  本地词典查询失败，可稍后重试，或直接去添加页用 AI 查词。
                </p>
                <Link
                  href={`/add?word=${encodeURIComponent(wordPanel.word)}`}
                  className="btn-secondary text-sm"
                >
                  去添加页查词
                  <Icon name="arrow-right" size={15} />
                </Link>
              </div>
            )}

            {wordPanel.sentence && (
              <p className="mt-3 break-words rounded-lg border border-line bg-paper/60 p-2.5 text-xs italic leading-relaxed text-ink-faint">
                “{wordPanel.sentence}”
              </p>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {wordPanel.added ? (
                <>
                  <span className="badge-ok">
                    <Icon name="check" size={12} />
                    已加入生词本
                  </span>
                  {wordPanel.addedWordId && (
                    <Link
                      href={`/words/${wordPanel.addedWordId}`}
                      className="btn-secondary py-1.5 text-sm"
                    >
                      查看词条
                    </Link>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleAddWord}
                  disabled={
                    wordPanel.status !== "ready" || !wordPanel.entry || wordPanel.adding
                  }
                  className="btn-primary py-1.5 text-sm"
                >
                  <Icon name="plus" size={15} />
                  {wordPanel.adding ? "加入中..." : "加入生词本"}
                </button>
              )}
              <button type="button" onClick={closeWordPanel} className="btn-ghost text-sm">
                关闭
              </button>
            </div>

            <p className="mt-3 text-xs leading-relaxed text-ink-faint">
              释义与考试标签来自本地词典（ECDICT）；加入后会先在后台补全例句/词族，不阻塞阅读。
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
