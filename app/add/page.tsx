"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { LookupWordResult } from "@/lib/schema";
import type { WordEntry } from "@/lib/types";
import { lookupDict, type DictEntry } from "@/lib/dict";
import {
  buildDictionaryWordEntry,
  enrichWordWithAi,
  lookupResultToEnrichmentFields,
} from "@/lib/capture";
import { storage } from "@/lib/storage/indexeddb";
import { generateId, normalizeWord } from "@/lib/utils";
import { useIsOnline } from "@/lib/use-online";
import { LoadingState } from "@/components/LoadingState";
import { ErrorMessage } from "@/components/ErrorMessage";
import { Icon } from "@/components/ui/Icon";
import { BackButton } from "@/components/ui/BackButton";
import { showToast } from "@/components/Toast";
import Link from "next/link";

type State =
  | { type: "idle" }
  | { type: "loading" }
  | { type: "error"; message: string }
  | {
      type: "result";
      data: LookupWordResult;
      duplicateId?: string;
      /** 本地词典命中的原始条目（保存时用它建带词典信息的词条） */
      dictEntry?: DictEntry;
    };

interface BatchFailure {
  word: string;
  reason: string;
}

const MAX_BATCH_WORDS = 50;

function splitBatchInput(input: string): string[] {
  return input
    .split(/[\n,;]+/)
    .map((word) => word.trim())
    .filter(Boolean);
}

interface AddPrefill {
  word: string;
  /** 收词箱「手动补全」带来的收词项 id，保存成功后顺手清掉 */
  captureId: string | null;
}

/** ?word= 预填（/inbox 的「手动补全」会带过来），读完清掉地址栏参数 */
function readAddPrefill(): AddPrefill {
  const params = new URLSearchParams(window.location.search);
  return {
    word: (params.get("word") ?? "").trim(),
    captureId: params.get("capture"),
  };
}

function buildWordEntry(data: LookupWordResult): WordEntry {
  const now = new Date().toISOString();
  return {
    id: generateId(),
    word: data.word,
    normalizedWord: normalizeWord(data.normalized_word || data.word),
    partOfSpeech: data.part_of_speech ?? null,
    phoneticUs: data.phonetic_us ?? null,
    phoneticUk: data.phonetic_uk ?? null,
    phoneticSource: "ai",
    meaningCn: data.meaning_cn,
    meaningEn: data.meaning_en ?? null,
    exampleEn: data.example_en ?? null,
    exampleCn: data.example_cn ?? null,
    collocations: data.collocations ?? [],
    memoryTip: data.memory_tip ?? null,
    tags: [],
    uncertain: data.uncertain ?? false,
    definitionSource: "deepseek",
    audioSource: "browser_tts",
    reviewStage: 0,
    nextReviewAt: now,
    lastReviewedAt: null,
    correctCount: 0,
    wrongCount: 0,
    createdAt: now,
    updatedAt: now,
    // v0.3：多例句/词族/短语/同反义词 + 旧字段派生
    ...lookupResultToEnrichmentFields(data),
  };
}

async function lookupWordRemote(word: string): Promise<LookupWordResult> {  let res: Response;
  try {
    res = await fetch("/api/lookup-word", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: word }),
    });
  } catch {
    throw new Error("网络错误，请检查连接后重试");
  }

  let json: { error?: { message?: string } } & LookupWordResult;
  try {
    json = await res.json();
  } catch {
    throw new Error("AI 返回内容无法解析");
  }

  if (!res.ok) {
    throw new Error(json.error?.message ?? `查询 "${word}" 失败`);
  }
  return json;
}

/** 词典条目 → 现有预览/保存流程复用的 LookupWordResult（snake_case） */
function dictEntryToLookupResult(entry: DictEntry): LookupWordResult {
  return {
    word: entry.word,
    normalized_word: normalizeWord(entry.word),
    part_of_speech: entry.partOfSpeech,
    phonetic_us: entry.phoneticUs,
    phonetic_uk: null,
    meaning_cn: entry.translation,
    meaning_en: entry.enDefinition,
    example_en: null,
    example_cn: null,
    // v0.3/v0.8 增强字段：词典不提供，初始化为空（保存时由 buildDictionaryWordEntry 处理）
    examples: [],
    word_family: [],
    phrases: [],
    synonyms: [],
    antonyms: [],
    etymology: null,
    collocations: [],
    memory_tip: null,
    uncertain: false,
  };
}

/** 后台补例句/记忆法（不阻塞保存与跳转） */
function enrichInBackground(wordId: string): void {
  void enrichWordWithAi(wordId).catch(() => {
    // 失败已在词条上标记 enrichmentStatus=failed，详情页可重试
  });
}

async function saveWordEntryRaw(word: WordEntry): Promise<"added" | "duplicate"> {
  try {
    await storage.addWord(word);
    return "added";
  } catch (error) {
    if (error instanceof Error && error.message === "DUPLICATE") return "duplicate";
    throw error;
  }
}

/** 落库；重复（DUPLICATE）返回 duplicate 而不抛错 */
async function saveWordEntry(data: LookupWordResult): Promise<"added" | "duplicate"> {
  return saveWordEntryRaw(buildWordEntry(data));
}

export default function AddPage() {
  const router = useRouter();
  const [input, setInput] = useState("");
  const [state, setState] = useState<State>({ type: "idle" });
  const [saving, setSaving] = useState(false);
  const [pasting, setPasting] = useState(false);
  const isOffline = !useIsOnline();
  const [batchMode, setBatchMode] = useState(false);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchTotal, setBatchTotal] = useState(0);
  const [batchDone, setBatchDone] = useState(0);
  const [batchAdded, setBatchAdded] = useState(0);
  const [batchSkipped, setBatchSkipped] = useState(0);
  const [batchFailures, setBatchFailures] = useState<BatchFailure[]>([]);
  const [batchFinished, setBatchFinished] = useState(false);
  /** 收词箱「手动补全」带来的收词项 id，成功后顺手从收词箱删除 */
  const prefillCaptureRef = useRef<string | null>(null);

  // 收词箱「手动补全」跳转：/add?word=xxx 预填输入框（capture= 用于补全后清掉旧收词项）
  useEffect(() => {
    void (async () => {
      const prefill = readAddPrefill();
      if (!prefill.word && !prefill.captureId) return;
      prefillCaptureRef.current = prefill.captureId;
      if (prefill.word) setInput(prefill.word);
      const params = new URLSearchParams(window.location.search);
      params.delete("word");
      params.delete("capture");
      const query = params.toString();
      window.history.replaceState(
        null,
        "",
        window.location.pathname + (query ? `?${query}` : "")
      );
    })();
  }, []);

  async function cleanupPrefillCaptureItem() {
    const captureId = prefillCaptureRef.current;
    if (!captureId) return;
    prefillCaptureRef.current = null;
    try {
      await storage.deleteCaptureItem(captureId);
    } catch {
      // 收词箱清理失败不影响已保存的词条
    }
  }

  function resetBatchResult() {
    setBatchTotal(0);
    setBatchDone(0);
    setBatchAdded(0);
    setBatchSkipped(0);
    setBatchFailures([]);
    setBatchFinished(false);
  }

  function toggleBatchMode() {
    setBatchMode((prev) => !prev);
    setInput("");
    setState({ type: "idle" });
    resetBatchResult();
  }

  async function handlePasteFromClipboard() {
    if (!navigator.clipboard?.readText) {
      showToast("当前浏览器不支持读取剪贴板，请手动粘贴", "error");
      return;
    }
    setPasting(true);
    try {
      const pasted = (await navigator.clipboard.readText()).trim();
      if (!pasted) {
        showToast("剪贴板是空的", "info");
        return;
      }
      const clipped = pasted.slice(0, 2000);
      setInput((prev) => (prev.trim() ? `${prev.trimEnd()}\n${clipped}` : clipped));
      showToast("已粘贴剪贴板内容", "success");
    } catch {
      showToast("无法读取剪贴板，请手动粘贴（iOS 请长按输入框粘贴）", "error");
    } finally {
      setPasting(false);
    }
  }

  async function handleLookup(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || batchRunning) return;

    if (batchMode) {
      const words = splitBatchInput(trimmed);
      if (words.length === 0) return;
      if (words.length > MAX_BATCH_WORDS) {
        showToast(`一次最多添加 ${MAX_BATCH_WORDS} 个单词`, "info");
        return;
      }
      await runBatch(words);
      return;
    }

    setState({ type: "loading" });
    try {
      // 1) 先本地查重：已存在就直接看详情，不浪费一次 AI 调用
      const existing = await storage.getWordByNormalizedWord(normalizeWord(trimmed));
      if (existing) {
        setState({ type: "idle" });
        // 词已存在：顺带清掉「手动补全」带来的旧收词项，避免收词箱残留
        await cleanupPrefillCaptureItem();
        showToast("该单词已在词库中，跳转到详情页", "info");
        router.push(`/words/${existing.id}`);
        return;
      }

      // 2) 本地词典优先：命中就直接预览，不调 AI（释义/音标/标签秒出）
      try {
        const dictEntry = await lookupDict(trimmed);
        if (dictEntry) {
          const existingDictWord = await storage.getWordByNormalizedWord(
            normalizeWord(dictEntry.word)
          );
          setState({
            type: "result",
            data: dictEntryToLookupResult(dictEntry),
            duplicateId: existingDictWord?.id,
            dictEntry,
          });
          return;
        }
      } catch {
        // 词典不可用时继续走 AI
      }

      // 3) 词典未命中才调 AI
      const data = await lookupWordRemote(trimmed);

      // 4) AI 可能返回词形归一后的写法，再兜底查一次
      const existingAfter = await storage.getWordByNormalizedWord(
        normalizeWord(data.normalized_word || trimmed)
      );
      setState({ type: "result", data, duplicateId: existingAfter?.id });
    } catch (error) {
      setState({
        type: "error",
        message: error instanceof Error ? error.message : "网络错误，请检查连接后重试",
      });
    }
  }

  async function runBatch(words: string[]) {
    setState({ type: "idle" });
    setBatchRunning(true);
    setBatchTotal(words.length);
    setBatchDone(0);
    setBatchAdded(0);
    setBatchSkipped(0);
    setBatchFailures([]);
    setBatchFinished(false);

    let added = 0;
    let skipped = 0;
    const failures: BatchFailure[] = [];

    try {
      for (let i = 0; i < words.length; i++) {
        const raw = words[i];
        setBatchDone(i);

        // 1) 先本地查重（命中不调 AI）
        try {
          const existing = await storage.getWordByNormalizedWord(normalizeWord(raw));
          if (existing) {
            skipped += 1;
            setBatchSkipped(skipped);
            continue;
          }
        } catch {
          // 本地查询失败时继续走 AI；addWord 仍会做唯一性兜底
        }

        // 2) 本地词典优先：命中直接保存，后台补例句
        try {
          const entry = await lookupDict(raw);
          if (entry) {
            const dictWord = buildDictionaryWordEntry(entry, {
              normalizedFallback: normalizeWord(raw),
            });
            const result = await saveWordEntryRaw(dictWord);
            if (result === "duplicate") {
              skipped += 1;
              setBatchSkipped(skipped);
            } else {
              added += 1;
              setBatchAdded(added);
              enrichInBackground(dictWord.id);
            }
            continue;
          }
        } catch {
          // 词典失败：继续走 AI
        }

        // 3) AI 查询：单条失败不中断，记入失败清单继续下一个
        let data: LookupWordResult;
        try {
          data = await lookupWordRemote(raw);
        } catch (error) {
          failures.push({
            word: raw,
            reason: error instanceof Error ? error.message : "网络错误",
          });
          setBatchFailures([...failures]);
          continue;
        }

        // 3) 保存；重复视为跳过，其它错误进失败清单
        try {
          const result = await saveWordEntry(data);
          if (result === "duplicate") {
            skipped += 1;
            setBatchSkipped(skipped);
          } else {
            added += 1;
            setBatchAdded(added);
          }
        } catch (error) {
          failures.push({
            word: raw,
            reason: error instanceof Error ? error.message : "保存失败",
          });
          setBatchFailures([...failures]);
        }
      }
    } finally {
      setBatchRunning(false);
      setBatchDone(words.length);
    }

    setBatchFinished(true);
    setBatchTotal(words.length);
    setInput("");
    const failureText = failures.length > 0 ? `，失败 ${failures.length} 个（见下方清单）` : "";
    showToast(
      `批量完成：新增 ${added} 个，已存在跳过 ${skipped} 个${failureText}`,
      failures.length > 0 ? "info" : "success"
    );
  }

  async function handleCopyFailures() {
    const text = batchFailures.map((failure) => `${failure.word}\t${failure.reason}`).join("\n");
    try {
      if (!navigator.clipboard?.writeText) throw new Error("NO_CLIPBOARD");
      await navigator.clipboard.writeText(text);
      showToast("失败清单已复制", "success");
    } catch {
      showToast("复制失败，请手动选择复制", "error");
    }
  }

  async function handleSave() {
    if (state.type !== "result") return;
    const { data, dictEntry } = state;
    setSaving(true);
    try {
      const normalized = normalizeWord(data.normalized_word || data.word);
      const existing = await storage.getWordByNormalizedWord(normalized);
      if (existing) {
        showToast("该单词已存在，跳转到详情页", "info");
        router.push(`/words/${existing.id}`);
        return;
      }

      const word = dictEntry
        ? buildDictionaryWordEntry(dictEntry, {
            normalizedFallback: normalizeWord(data.normalized_word || data.word),
          })
        : buildWordEntry(data);
      await storage.addWord(word);
      // 手动补全成功：顺带清掉收词箱里对应的待补全项
      await cleanupPrefillCaptureItem();
      if (dictEntry) {
        showToast("已保存（本地词典命中），AI 补全例句中…", "success");
        enrichInBackground(word.id);
      } else {
        showToast("已保存", "success");
      }
      router.push(`/words/${word.id}`);
    } catch (error) {
      if (error instanceof Error && error.message === "DUPLICATE") {
        showToast("该单词已存在", "info");
      } else {
        showToast("保存失败", "error");
      }
    } finally {
      setSaving(false);
    }
  }

  const busy = state.type === "loading" || batchRunning || saving;
  const progressCurrent = batchRunning ? Math.min(batchDone + 1, batchTotal) : batchTotal;

  return (
    <div className="flex flex-col min-h-screen bg-shimmer">
      <header className="sticky top-0 z-20 glass">
        <div className="px-5 py-3 flex items-center gap-3">
          <BackButton
            className="btn-ghost -ml-1.5 px-1.5 flex-shrink-0"
            iconSize={18}
          />
          <h1 className="font-display text-lg leading-tight text-ink flex-1 min-w-0 truncate">
            添加单词
          </h1>
          <Link href="/capture" className="btn-ghost text-xs px-2 gap-1.5 flex-shrink-0">
            <Icon name="pen" size={16} />
            <span className="hidden min-[360px]:inline">收词</span>
          </Link>
        </div>
      </header>

      <main className="flex-1 px-4 py-4 space-y-4">
        {isOffline && (
          <div className="bg-amber-soft border border-line rounded-xl px-3.5 py-2.5 text-sm text-amber flex items-start gap-2">
            <Icon name="clock" size={16} className="flex-shrink-0 mt-0.5" />
            <span>当前处于离线状态，无法调用 AI 生成；可先粘贴内容，联网后再生成。</span>
          </div>
        )}

        <form onSubmit={handleLookup} className="flex gap-2">
          <input
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder={batchMode ? "粘贴多个单词（换行/逗号分隔）..." : "输入英文单词或短语..."}
            className="input flex-1 min-w-0 font-display text-base"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            suppressHydrationWarning
          />
          <button
            type="submit"
            disabled={!input.trim() || busy}
            className="btn-primary whitespace-nowrap flex-shrink-0"
          >
            {state.type === "loading" ? "生成中..." : batchRunning ? "批量中..." : "生成"}
          </button>
        </form>

        {/* 剪贴板粘贴 + 批量模式 */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handlePasteFromClipboard}
            disabled={pasting || busy}
            className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-medium bg-paper-deep text-ink-soft hover:bg-amber-soft hover:text-amber transition-colors disabled:opacity-50"
          >
            <Icon name="inbox" size={15} />
            {pasting ? "读取中..." : "从剪贴板粘贴"}
          </button>
          <button
            type="button"
            onClick={toggleBatchMode}
            disabled={busy}
            className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-medium transition-colors disabled:opacity-50 ${
              batchMode
                ? "bg-forest-soft text-forest"
                : "bg-paper-deep text-ink-soft hover:bg-line/60 hover:text-ink"
            }`}
          >
            <Icon name="cards" size={15} />
            {batchMode ? "批量模式 · 开启" : "批量模式"}
          </button>
          {batchMode && !batchRunning && !batchFinished && (
            <span className="text-xs text-ink-faint">每行一个，最多 50 个</span>
          )}
        </div>

        {/* 批量进度 */}
        {batchMode && (batchRunning || batchFinished) && batchTotal > 0 && (
          <div className="card px-4 py-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
              <span className="text-ink"> 
                {batchRunning
                  ? `批量生成中 ${progressCurrent}/${batchTotal}`
                  : `批量完成（共 ${batchTotal} 条）`}
              </span>
              <span className="text-ink-faint tabular-nums">
                {[
                  batchAdded > 0 ? `新增 ${batchAdded}` : "",
                  batchSkipped > 0 ? `已存在 ${batchSkipped}` : "",
                  batchFailures.length > 0 ? `失败 ${batchFailures.length}` : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-paper-deep overflow-hidden">
              <div
                className="h-full bg-forest transition-all"
                style={{
                  width: `${Math.round((progressCurrent / batchTotal) * 100)}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* 批量失败清单：不静默丢弃 */}
        {batchMode && batchFailures.length > 0 && (
          <div className="bg-clay-soft border border-line rounded-xl p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium text-clay break-words">
                有 {batchFailures.length} 个单词没有添加成功
              </p>
              <button
                type="button"
                onClick={handleCopyFailures}
                className="text-xs text-clay underline underline-offset-2 flex-shrink-0"
              >
                复制清单
              </button>
            </div>
            <ul className="space-y-1 max-h-48 overflow-y-auto">
              {batchFailures.map((failure, index) => (
                <li
                  key={`${failure.word}-${index}`}
                  className="text-xs text-clay break-words"
                >
                  <span className="font-medium">{failure.word}</span>
                  <span className="text-clay/75"> · {failure.reason}</span>
                </li>
              ))}
            </ul>
            <p className="text-[0.75rem] text-clay/75">
              失败项不会自动重试；联网后可把上面的词再粘贴一次。
            </p>
          </div>
        )}

        {state.type === "loading" && <LoadingState message="AI 生成词条中..." />}

        {state.type === "error" && (
          <ErrorMessage message={state.message} onRetry={() => setState({ type: "idle" })} />
        )}

        {state.type === "result" && (
          <div className="space-y-3">
            {state.duplicateId && (
              <div className="bg-amber-soft border border-line rounded-xl px-3.5 py-3 text-sm text-ink flex items-center justify-between gap-2">
                <span>该单词已存在</span>
                <Link
                  href={`/words/${state.duplicateId}`}
                  className="inline-flex items-center gap-1 text-forest hover:text-forest-deep transition-colors flex-shrink-0"
                >
                  查看详情 <Icon name="arrow-right" size={13} />
                </Link>
              </div>
            )}

            {state.dictEntry && (
              <div className="bg-forest-soft border border-line rounded-xl px-3.5 py-3">
                <p className="text-sm font-medium text-forest inline-flex items-center gap-1.5">
                  <Icon name="spark" size={15} />
                  本地词典命中
                </p>
                <p className="text-xs text-ink-soft mt-1 leading-relaxed">
                  释义 / 音标 / 考试标签 / 词频来自本地 ECDICT 子集；例句与记忆提示会在保存后由 AI 补全。
                </p>
              </div>
            )}

            {/* Preview */}
            <div className="card p-5 space-y-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="font-display text-2xl text-ink break-words">{state.data.word}</h2>
                  {state.data.part_of_speech && (
                    <p className="text-sm text-ink-faint italic">{state.data.part_of_speech}</p>
                  )}
                </div>
                {state.data.uncertain && (
                  <span className="badge-warn flex-shrink-0">待确认</span>
                )}
              </div>

              {(state.data.phonetic_us || state.data.phonetic_uk) && (
                <p className="text-sm text-ink-soft">
                  {state.data.phonetic_us && `美 /${state.data.phonetic_us}/`}
                  {state.data.phonetic_us && state.data.phonetic_uk && "  "}
                  {state.data.phonetic_uk && `英 /${state.data.phonetic_uk}/`}
                </p>
              )}

              <div>
                <p className="text-[0.75rem] uppercase tracking-[0.12em] text-ink-faint mb-1">中文释义</p>
                <p className="font-medium text-ink">{state.data.meaning_cn}</p>
              </div>

              {state.data.meaning_en && (
                <div>
                  <p className="text-[0.75rem] uppercase tracking-[0.12em] text-ink-faint mb-1">英文释义</p>
                  <p className="text-sm text-ink-soft italic leading-relaxed">{state.data.meaning_en}</p>
                </div>
              )}

              {state.data.example_en && (
                <div>
                  <p className="text-[0.75rem] uppercase tracking-[0.12em] text-ink-faint mb-1">例句</p>
                  <p className="text-sm text-ink italic leading-relaxed">&quot;{state.data.example_en}&quot;</p>
                  {state.data.example_cn && (
                    <p className="text-xs text-ink-soft mt-1">{state.data.example_cn}</p>
                  )}
                </div>
              )}

              {state.data.collocations && state.data.collocations.length > 0 && (
                <div>
                  <p className="text-[0.75rem] uppercase tracking-[0.12em] text-ink-faint mb-1.5">常见搭配</p>
                  <div className="flex flex-wrap gap-1.5">
                    {state.data.collocations.map((collocation, index) => (
                      <span
                        key={index}
                        className="text-xs bg-forest-soft text-forest px-2 py-0.5 rounded"
                      >
                        {collocation}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {state.data.memory_tip && (
                <div className="bg-amber-soft rounded-lg p-3">
                  <p className="text-[0.75rem] uppercase tracking-[0.12em] text-amber mb-1">记忆提示</p>
                  <p className="text-sm text-ink leading-relaxed">{state.data.memory_tip}</p>
                </div>
              )}
            </div>

            <button
              onClick={handleSave}
              disabled={saving || !!state.duplicateId}
              className="w-full btn-primary py-3 disabled:opacity-50"
            >
              {saving
                ? "保存中..."
                : state.duplicateId
                  ? "单词已存在"
                  : state.dictEntry
                    ? "保存到生词本（词典命中）"
                    : "保存到生词本"}
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
