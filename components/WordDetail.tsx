"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type {
  ExampleSentence,
  PhraseItem,
  WordEntry,
  WordFamilyItem,
  WordLexical,
} from "@/lib/types";
import { ENRICHMENT_VERSION } from "@/lib/types";
import { storage } from "@/lib/storage/indexeddb";
import { enrichWordWithAi } from "@/lib/capture";
import { dictEntryToWordFields, lookupDict } from "@/lib/dict";
import { getReviewIntervals } from "@/lib/review";
import { Icon } from "@/components/ui/Icon";
import { distinctPositions, parseMeaningGroups } from "@/lib/meaning";
import { SpeakButton } from "@/components/SpeakButton";
import { ExampleList } from "@/components/examples/ExampleList";
import { WordDetailAiEditor } from "@/components/WordDetailAiEditor";
import { WordForm } from "@/components/WordForm";
import { formatDate, isOverdue, normalizeWord } from "@/lib/utils";
import { showToast } from "@/components/Toast";

interface WordDetailProps {
  word: WordEntry;
}

const EXAM_TAG_LABELS: Record<string, string> = {
  zk: "中考",
  gk: "高考",
  cet4: "四级",
  cet6: "六级",
  ky: "考研",
  toefl: "托福",
  ielts: "雅思",
  gre: "GRE",
};

interface LexicalChip {
  label: string;
  className: string;
}

/** 词典信息 chips：考试标签 / 柯林斯星级 / 牛津 3000 / 词频（字段缺失就不显示） */
function buildLexicalChips(lexical: WordLexical | null | undefined): LexicalChip[] {
  if (!lexical) return [];
  const chips: LexicalChip[] = [];

  const examTagClass = "bg-rose-50 dark:bg-rose-900/20 text-rose-600 dark:text-rose-300";
  const tags = Array.isArray(lexical.tags) ? lexical.tags : [];
  for (const raw of tags) {
    const tag = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    if (!tag) continue;
    const label = EXAM_TAG_LABELS[tag];
    if (label) chips.push({ label, className: examTagClass });
  }

  const collins = Number(lexical.collins);
  if (Number.isFinite(collins) && collins > 0) {
    chips.push({
      label: `柯林斯 ${Math.min(5, Math.round(collins))}★`,
      className: "bg-amber-soft text-amber",
    });
  }

  if (lexical.oxford) {
    chips.push({
      label: "牛津 3000",
      className: "bg-forest-soft text-forest",
    });
  }

  const frq = Number(lexical.frq);
  const bnc = Number(lexical.bnc);
  if (Number.isFinite(frq) && frq > 0) {
    chips.push({
      label: `当代词频 #${Math.round(frq)}`,
      className: "bg-amber-soft text-amber",
    });
  } else if (Number.isFinite(bnc) && bnc > 0) {
    chips.push({
      label: `BNC #${Math.round(bnc)}`,
      className: "bg-amber-soft text-amber",
    });
  }

  return chips;
}

/** 音标来源标注：词典（CMU 转写）/ AI / 手动 */
function phoneticSourceLabel(source: WordEntry["phoneticSource"]): string | null {
  if (source === "dictionary") return "音标来源：词典（CMU 转写）";
  if (source === "ai") return "音标来源：AI";
  if (source === "manual") return "音标来源：手动";
  return null;
}

interface RemoveButtonProps {
  /** 删除按钮的无障碍名称（aria-label / title） */
  label: string;
  onRemove: () => void;
  disabled?: boolean;
  className?: string;
}

/** AI 内容的小删除按钮（不与文字点击区域重叠） */
function RemoveButton({ label, onRemove, disabled = false, className = "" }: RemoveButtonProps) {
  return (
    <button
      type="button"
      onClick={onRemove}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-ink-faint transition-colors hover:bg-paper-deep hover:text-clay disabled:opacity-40 ${className}`}
    >
      <Icon name="x" size={13} />
    </button>
  );
}

// ─────────────────────────────────────────────────────────────
// AI 词典卡片：固定编号小节（1 基础形态 → 2 词源记忆 → 3 搭配辨析 → 4 例句 → 相关词）
// 只改排版，不新增字段；缺数据的整段不渲染，不做占位。
// ─────────────────────────────────────────────────────────────

const SENSE_NUMERALS = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩"] as const;

/** 义项编号；超过 10 条退化成一行顿号（编号不够用） */
function renderSenses(senses: string[]): ReactNode {
  if (senses.length > SENSE_NUMERALS.length) return senses.join("；");
  return senses.map((sense, index) => (
    <span key={`${sense}-${index}`} className="mr-2 inline-block max-w-full">
      <span className="text-ink-faint">{SENSE_NUMERALS[index]}</span> {sense}
    </span>
  ));
}

/** 编号小节：标题 + 条目组 */
function AiSection({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-[0.9375rem] font-semibold leading-snug text-ink">
        {n}. {title}
      </h2>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

/** 一级条目：实心圆点 + 内容；trailing 放右侧操作（删除等） */
function Bullet({ children, trailing }: { children: ReactNode; trailing?: ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <span aria-hidden className="mt-[0.62em] h-1 w-1 flex-none rounded-full bg-ink-faint" />
      <div className="flex min-w-0 flex-1 items-start justify-between gap-2">
        <div className="min-w-0 break-words text-sm leading-relaxed text-ink-soft">{children}</div>
        {trailing}
      </div>
    </div>
  );
}

/** 二级条目：空心圆点 + 内缩 */
function SubBullet({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 pl-5">
      <span aria-hidden className="mt-[0.62em] h-1 w-1 flex-none rounded-full border border-ink-faint" />
      <div className="min-w-0 break-words text-sm leading-relaxed text-ink-soft">{children}</div>
    </div>
  );
}

/** 给「实际会渲染的小节」连续编号：缺数据的小节不占号，避免出现 1、3、4 这样的空档 */
function numberSections(present: boolean[]): number[] {
  let n = 0;
  return present.map((show) => (show ? (n += 1) : 0));
}

export function WordDetail({ word: initialWord }: WordDetailProps) {
  const router = useRouter();
  const [word, setWord] = useState(initialWord);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [enriching, setEnriching] = useState(false);
  /** 正在删除的 AI 内容键（family-0 / phrase-1 / example-2 / syn-0 / ant-0） */
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  /** 防连点：ref 立即生效，state 只用于禁用按钮 */
  const removingRef = useRef(false);
  /** 词族/短语跳转进行中 */
  const [jumping, setJumping] = useState(false);
  /** 是否展开「编辑 AI 补充」编辑器 */
  const [aiEditing, setAiEditing] = useState(false);
  const backfilledFor = useRef<string | null>(null);

  /**
   * 旧词条（AI 全量生成 / 词典层上线前录入）没有 lexical：
   * 打开详情时查一次本地词典，能命中就补上词典标签（不覆盖已有释义/音标）。
   */
  useEffect(() => {
    if (backfilledFor.current === word.id) return;
    backfilledFor.current = word.id;
    if (word.lexical) return;

    void (async () => {
      try {
        const entry = await lookupDict(word.word);
        if (!entry) return;
        const fields = dictEntryToWordFields(entry);
        const patch: Partial<WordEntry> = { lexical: fields.lexical };
        if (!word.phoneticUs && fields.phoneticUs) patch.phoneticUs = fields.phoneticUs;
        if (!word.partOfSpeech && fields.partOfSpeech) patch.partOfSpeech = fields.partOfSpeech;
        await storage.updateWord(word.id, patch);
        setWord((prev) => ({ ...prev, ...patch }));
      } catch {
        // 词典不可用/未收录：详情页保持原样
      }
    })();
  }, [word.id, word.word, word.lexical, word.phoneticUs, word.partOfSpeech]);

  /** 词典命中入库后 AI 例句补全失败/未完成时的手动补全 */
  async function handleEnrich() {
    if (enriching) return;
    setEnriching(true);
    try {
      const result = await enrichWordWithAi(word.id);
      const fresh = await storage.getWordById(word.id);
      if (fresh) setWord(fresh);
      if (result.ok) {
        showToast("AI 补全完成", "success");
      } else {
        showToast(result.error || "AI 补全失败，可稍后重试", "error");
      }
      if (!fresh) showToast("刷新词条失败，请重新打开", "error");
    } catch (error) {
      const message =
        error instanceof Error && error.message === "NOT_FOUND"
          ? "词条已不存在"
          : "AI 补全失败，请稍后重试";
      showToast(message, "error");
    } finally {
      setEnriching(false);
    }
  }

  async function handleDelete() {
    if (!confirm("确定要删除这个词条吗？")) return;
    setDeleting(true);
    try {
      await storage.deleteWord(word.id);
      showToast("已删除", "success");
      router.push("/");
    } catch {
      showToast("删除失败", "error");
      setDeleting(false);
    }
  }

  async function handleSave(patch: Partial<WordEntry>) {
    try {
      await storage.updateWord(word.id, patch);
      const fresh = await storage.getWordById(word.id);
      setWord((prev) => fresh ?? { ...prev, ...patch });
      setEditing(false);
      showToast("已保存", "success");
    } catch (err) {
      const isDuplicate = err instanceof Error && err.message === "DUPLICATE";
      showToast(isDuplicate ? "已存在同名单词，未保存" : "保存失败，请重试", "error");
    }
  }

  /**
   * 单条删除 AI 生成内容：更新数组并刷新词条。
   * 注意：用「条目本身」定位而不是展示下标——展示列表经过过滤/去重，
   * 下标和原始数组可能对不上，会误删其它内容。
   */
  async function removeAiItem(patch: Partial<WordEntry>, busyKey: string) {
    if (removingRef.current) return;
    removingRef.current = true;
    setRemovingKey(busyKey);
    try {
      await storage.updateWord(word.id, patch);
      const fresh = await storage.getWordById(word.id);
      setWord((prev) => fresh ?? { ...prev, ...patch });
      showToast("已删除", "success");
    } catch {
      showToast("删除失败，请重试", "error");
    } finally {
      removingRef.current = false;
      setRemovingKey(null);
    }
  }

  function handleRemoveWordFamily(target: WordFamilyItem) {
    const next = (word.wordFamily ?? []).filter((item) => item !== target);
    void removeAiItem({ wordFamily: next }, `family-${target.word}`);
  }

  function handleRemoveCollocation(target: PhraseItem) {
    const next = (word.collocationItems ?? []).filter((item) => item !== target);
    void removeAiItem({ collocationItems: next }, `col-${target.en}`);
  }

  function handleRemovePhrase(target: PhraseItem) {
    const next = (word.phrases ?? []).filter((item) => item !== target);
    void removeAiItem({ phrases: next }, `phrase-${target.en}`);
  }

  /** 从原始字符串数组里删掉一次出现（同义词可能重复，按值删一条） */
  function removeOneValue(list: string[] | null | undefined, target: string): string[] {
    const source = list ?? [];
    const index = source.findIndex((item) => item === target);
    if (index < 0) return source;
    return [...source.slice(0, index), ...source.slice(index + 1)];
  }

  function handleRemoveSynonym(target: string) {
    void removeAiItem(
      { synonyms: removeOneValue(word.synonyms, target) },
      `syn-${target}`
    );
  }

  function handleRemoveAntonym(target: string) {
    void removeAiItem(
      { antonyms: removeOneValue(word.antonyms, target) },
      `ant-${target}`
    );
  }

  function handleRemoveExample(index: number) {
    // 展示列表可能是 word.examples 过滤后的子集，也可能是旧字段合成的单条；
    // 用展示对象本身回原始数组里定位。
    const target = examples[index];
    const source = rawExamples.length > 0 ? rawExamples : examples;
    const next = target ? source.filter((item) => item !== target) : examples.filter((_, i) => i !== index);
    const patch: Partial<WordEntry> = { examples: next };
    if (next.length === 0) {
      // 删到最后一条：同步清空旧字段，避免旧数据回退显示
      patch.exampleEn = null;
      patch.exampleCn = null;
    } else {
      patch.exampleEn = next[0].en;
      patch.exampleCn = next[0].cn ?? null;
    }
    void removeAiItem(patch, `example-${index}`);
  }

  /** 词族/短语点击：本地已有 → 词条详情；否则去添加页预填 */
  /** 编辑 AI 补充保存成功：刷新词条并收起编辑器 */
  function handleAiSaved(fresh: WordEntry) {
    setWord(fresh);
    setAiEditing(false);
  }

  /** 词族/短语点击：本地已有 → 词条详情；否则去添加页预填 */
  async function handleContentJump(text: string) {
    const target = text.trim();
    if (!target || jumping) return;
    setJumping(true);
    try {
      const existing = await storage.getWordByNormalizedWord(normalizeWord(target));
      if (existing) {
        if (existing.id !== word.id) router.push(`/words/${existing.id}`);
        return;
      }
      router.push(`/add?word=${encodeURIComponent(target)}`);
    } catch {
      router.push(`/add?word=${encodeURIComponent(target)}`);
    } finally {
      setJumping(false);
    }
  }

  const lexicalChips = buildLexicalChips(word.lexical);
  const maxStage = Math.max(0, getReviewIntervals().length - 1);
  const phoneticSourceText =
    word.phoneticUs || word.phoneticUk ? phoneticSourceLabel(word.phoneticSource) : null;
  const enrichmentFailed = word.enrichmentStatus === "failed";
  const needsEnrichment =
    word.enrichmentStatus === "pending" || word.enrichmentStatus === "failed";

  // ── v2 增强内容（旧词条可能没有，全部做空值兜底） ──
  const forms = Array.isArray(word.lexical?.forms)
    ? word.lexical.forms.filter((form): form is string => typeof form === "string" && form.trim().length > 0)
    : [];

  const rawExamples = (word.examples ?? []).filter(
    (sentence): sentence is ExampleSentence =>
      Boolean(sentence && typeof sentence.en === "string" && sentence.en.trim().length > 0)
  );
  // 多例句优先；旧词条回退到单条 exampleEn/exampleCn
  const examples: ExampleSentence[] =
    rawExamples.length > 0
      ? rawExamples
      : word.exampleEn
        ? [{ en: word.exampleEn, cn: word.exampleCn ?? null }]
        : [];

  const wordFamily = (word.wordFamily ?? []).filter(
    (item) =>
      Boolean(item && typeof item.word === "string" && item.word.trim().length > 0) &&
      item.word.trim().toLowerCase() !== word.normalizedWord.toLowerCase()
  );
  // 短语与「常见搭配」去重（同一个英文串只展示一次；搭配区保留原逻辑）
  const collocationKeys = new Set([
    ...(word.collocations ?? []),
    ...(word.collocationItems ?? []).map((item) => item.en),
  ]
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean));
  const phrases = (word.phrases ?? []).filter(
    (phrase) =>
      Boolean(phrase && typeof phrase.en === "string" && phrase.en.trim().length > 0) &&
      !collocationKeys.has(phrase.en.trim().toLowerCase())
  );
  const synonyms = (word.synonyms ?? []).filter(
    (item): item is string => typeof item === "string" && item.trim().length > 0
  );
  const antonyms = (word.antonyms ?? []).filter(
    (item): item is string => typeof item === "string" && item.trim().length > 0
  );
  const etymology = typeof word.etymology === "string" ? word.etymology.trim() : "";
  const meaningExtras = (word.meaningCnExtra ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  /** 词典释义按换行拆成「词性组」（ECDICT 用换行分隔不同词性） */
  const meaningGroups = parseMeaningGroups(word.meaningCn);
  const meaningPositions = distinctPositions(meaningGroups);
  const collocations = (word.collocations ?? []).filter(
    (item): item is string => typeof item === "string" && item.trim().length > 0
  );
  /** v0.11：常见搭配双语版（旧词条只有纯英文 collocations） */
  const collocationItems = (word.collocationItems ?? []).filter(
    (item) => item && typeof item.en === "string" && item.en.trim().length > 0
  );
  /** v0.11：同义词微观辨析（与 synonyms 词表分开渲染） */
  const synonymNotes = (word.synonymNotes ?? []).filter(
    (item) =>
      Boolean(item) &&
      typeof item.target === "string" &&
      item.target.trim().length > 0 &&
      typeof item.note === "string" &&
      item.note.trim().length > 0
  );
  /** v0.11：语境精析（没有原文/旧词条时为空） */
  const contextAnalysis = word.contextAnalysis ?? null;
  const hasContextAnalysis = Boolean(
    contextAnalysis &&
      (contextAnalysis.semanticLock?.trim() ||
        contextAnalysis.tone?.trim() ||
        (contextAnalysis.replacements ?? []).length > 0)
  );

  // 小节是否渲染 + 连续编号（编号只在真正有内容的小节上推进）
  const hasEtymologySection = etymology.length > 0 || Boolean(word.memoryTip);
  const hasCollocationSection =
    phrases.length > 0 ||
    collocations.length > 0 ||
    collocationItems.length > 0 ||
    synonyms.length > 0 ||
    antonyms.length > 0 ||
    synonymNotes.length > 0;
  const hasExamplesSection = examples.length > 0;
  const hasSourceSection = Boolean(word.sourceUrl || word.contextExcerpt);
  const [nShape, nContext, nEtymology, nCollocation, nExamples, nSource] = numberSections([
    true,
    hasContextAnalysis,
    hasEtymologySection,
    hasCollocationSection,
    hasExamplesSection,
    hasSourceSection,
  ]);

  const hasCurrentEnrichment = (word.enrichmentVersion ?? 0) >= ENRICHMENT_VERSION;
  // 旧词补全入口：只有「低于当前 ENRICHMENT_VERSION」的旧内容才提示；
  // 已有当前版本（v3）的词条即使词根/词族被删空也不再重复提示。
  const needsContentBackfill =
    word.enrichmentStatus !== "pending" &&
    word.enrichmentStatus !== "failed" &&
    !hasCurrentEnrichment;

  if (editing) {
    return (
      <WordForm
        initial={word}
        onSave={handleSave}
        onCancel={() => setEditing(false)}
      />
    );
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="card p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <p className="section-title mb-1.5">词条</p>
            <div className="flex items-baseline gap-2.5 flex-wrap">
              <h1 className="font-display text-3xl font-semibold leading-tight text-ink break-words">
                {word.word}
              </h1>
              {word.partOfSpeech && (
                <span className="text-sm italic text-ink-faint">{word.partOfSpeech}</span>
              )}
              {word.uncertain && <span className="badge-warn">待确认</span>}
            </div>
            {word.normalizedWord !== word.word.toLowerCase() && (
              <p className="mt-1 text-[0.75rem] text-ink-faint">({word.normalizedWord})</p>
            )}
            {word.tags && word.tags.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {word.tags.map((tag) => (
                  <span key={tag} className="tag-purple text-[0.75rem]">
                    {tag}
                  </span>
                ))}
              </div>
            )}
            {lexicalChips.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {lexicalChips.map((chip) => (
                  <span
                    key={chip.label}
                    className={`text-[0.75rem] px-2 py-0.5 rounded ${chip.className}`}
                  >
                    {chip.label}
                  </span>
                ))}
              </div>
            )}
            <p className="mt-2 text-[0.75rem] text-ink-faint">
              {word.definitionSource === "dictionary"
                ? "释义来自本地词典（ECDICT 子集）"
                : lexicalChips.length > 0
                  ? "已补充词典标签；释义仍来自 AI"
                  : "本地词典未收录该词，释义来自 AI"}
            </p>
          </div>
          <div className="flex flex-shrink-0 gap-2">
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="btn-secondary px-3 py-1.5 text-xs"
            >
              编辑
            </button>
            <button
              type="button"
              onClick={handleDelete}
              disabled={deleting}
              className="rounded-lg border border-clay/30 px-3 py-1.5 text-xs font-medium text-clay transition-colors hover:bg-clay-soft disabled:opacity-50"
            >
              {deleting ? "删除中..." : "删除"}
            </button>
          </div>
        </div>

        {/* Phonetics */}
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-3.5">
          {word.phoneticUs && (
            <div className="flex items-center gap-1.5">
              <span className="text-sm text-ink-soft">美 /{word.phoneticUs}/</span>
              <SpeakButton word={word.word} accent="us" size="sm" />
            </div>
          )}
          {word.phoneticUk && (
            <div className="flex items-center gap-1.5">
              <span className="text-sm text-ink-soft">英 /{word.phoneticUk}/</span>
              <SpeakButton word={word.word} accent="uk" size="sm" />
            </div>
          )}
          {phoneticSourceText && (
            <span className="text-[0.75rem] text-ink-faint">{phoneticSourceText}</span>
          )}
          {!word.phoneticUs && !word.phoneticUk && (
            <div className="flex items-center gap-2">
              <SpeakButton word={word.word} accent="us" size="sm" />
              <SpeakButton word={word.word} accent="uk" size="sm" />
            </div>
          )}
        </div>
      </div>

      {/* AI 例句补全状态（词典命中入库后异步补全） */}
      {needsEnrichment && (
        <div
          className={`rounded-xl border p-4 ${
            enrichmentFailed
              ? "bg-amber-soft border-amber/25"
              : "bg-forest-soft border-forest/25"
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p
                className={`text-sm font-medium ${
                  enrichmentFailed
                    ? "text-amber"
                    : "text-forest"
                }`}
              >
                {enrichmentFailed ? "AI 例句补全失败" : "AI 例句补全中"}
              </p>
              <p
                className={`text-xs mt-0.5 leading-relaxed ${
                  enrichmentFailed
                    ? "text-amber"
                    : "text-forest"
                }`}
              >
                释义与音标来自本地词典；例句、记忆法和搭配由 AI 补充，不影响复习。
              </p>
            </div>
            <button
              type="button"
              onClick={handleEnrich}
              disabled={enriching}
              className="btn-primary px-3 py-1.5 text-xs flex-shrink-0 whitespace-nowrap disabled:opacity-50"
            >
              {enriching ? "补全中..." : enrichmentFailed ? "重试补全" : "AI 补全例句"}
            </button>
          </div>
        </div>
      )}

      {/* 旧词条：补全当前版本内容（词根 / 词族 / 短语 / 多例句） */}
      {needsContentBackfill && (
        <div className="card p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-sm font-medium text-ink">
                <Icon name="spark" size={15} className="flex-shrink-0 text-forest" />
                旧版词条内容
              </p>
              <p className="mt-0.5 text-[0.75rem] leading-relaxed text-ink-faint">
                这条词条是旧版内容，可让 AI 补充词根/词源、常见义项、音标、词族、短语、多条例句，以及（收词时存过原文的话）语境精析与同义辨析。
              </p>
            </div>
            <button
              type="button"
              onClick={handleEnrich}
              disabled={enriching}
              className="btn-secondary max-w-[55%] flex-shrink-0 px-3 py-1.5 text-right text-xs leading-snug disabled:opacity-50"
            >
              {enriching ? "补全中..." : "补全词根/义项/音标与更多内容"}
            </button>
          </div>
        </div>
      )}

      {/* AI 词典：一张卡内的固定编号小节 */}
      {aiEditing ? (
        <WordDetailAiEditor
          word={word}
          onSaved={handleAiSaved}
          onCancel={() => setAiEditing(false)}
        />
      ) : (
        <div className="card p-5">
          <div className="mb-4 flex items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-ink-soft">
              词条解析
            </p>
            <button
              type="button"
              onClick={() => setAiEditing(true)}
              className="btn-secondary px-3 py-1.5 text-xs"
            >
              <Icon name="edit" size={14} />
              编辑 AI 补充
            </button>
          </div>

          <div className="space-y-5">
            {/* 1. 基础形态与音标 */}
            <AiSection n={nShape} title="基础形态与音标">
              {(word.phoneticUs || word.phoneticUk) && (
                <Bullet>
                  <span className="font-medium text-ink">发音标注:</span>{" "}
                  {word.phoneticUs && <span>美 /{word.phoneticUs}/</span>}
                  {word.phoneticUs && word.phoneticUk && (
                    <span className="mx-1.5 text-ink-faint">|</span>
                  )}
                  {word.phoneticUk && <span>英 /{word.phoneticUk}/</span>}
                </Bullet>
              )}

              <Bullet>
                <span className="font-medium text-ink">词性与核心义项:</span>
              </Bullet>
              {meaningPositions.length > 1 ? (
                meaningGroups.map((group, index) => (
                  <SubBullet key={`${group.pos ?? "x"}-${index}`}>
                    {group.pos && <span className="mr-1.5 text-ink-soft">{group.pos}</span>}
                    {renderSenses(group.senses)}
                  </SubBullet>
                ))
              ) : (
                <SubBullet>
                  {word.partOfSpeech && (
                    <span className="mr-1.5 text-ink-soft">{word.partOfSpeech}</span>
                  )}
                  {renderSenses(meaningGroups.flatMap((group) => group.senses))}
                </SubBullet>
              )}
              {meaningExtras.map((item, index) => (
                <SubBullet key={`extra-${item}-${index}`}>
                  <span className="mr-1 rounded bg-forest-soft px-1 text-[0.6875rem] text-forest">
                    AI 补
                  </span>
                  {item}
                </SubBullet>
              ))}

              {word.meaningEn && (
                <Bullet>
                  <span className="font-medium text-ink">英文释义:</span>{" "}
                  <span lang="en">{word.meaningEn}</span>
                </Bullet>
              )}

              {forms.length > 0 && (
                <Bullet>
                  <span className="font-medium text-ink">词形变化:</span>{" "}
                  {forms.join(" · ")}
                </Bullet>
              )}
            </AiSection>

            {/* 语境精析（只有收词时带原文才会生成） */}
            {hasContextAnalysis && contextAnalysis && (
              <AiSection n={nContext} title="语境精析">
                {contextAnalysis.semanticLock?.trim() && (
                  <Bullet>
                    <span className="font-medium text-ink">当前语义锁定:</span>{" "}
                    {contextAnalysis.semanticLock}
                  </Bullet>
                )}
                {contextAnalysis.tone?.trim() && (
                  <Bullet>
                    <span className="font-medium text-ink">语境色调:</span>{" "}
                    {contextAnalysis.tone}
                  </Bullet>
                )}
                {(contextAnalysis.replacements ?? []).length > 0 && (
                  <Bullet>
                    <span className="font-medium text-ink">原句平替词:</span>{" "}
                    {(contextAnalysis.replacements ?? []).join(" · ")}
                  </Bullet>
                )}
              </AiSection>
            )}

            {/* 词源与记忆锚点 */}
            {hasEtymologySection && (
              <AiSection n={nEtymology} title="词源与记忆锚点">
                {etymology.length > 0 && (
                  <p className="break-words text-sm leading-relaxed text-ink-soft">
                    {etymology}
                  </p>
                )}
                {word.memoryTip && (
                  <div className="rounded-lg border border-amber/25 bg-amber-soft px-3 py-2 text-sm leading-relaxed text-ink-soft">
                    <span className="mr-1 font-medium text-ink">记忆提示:</span>
                    {word.memoryTip}
                  </div>
                )}
              </AiSection>
            )}

            {/* 搭配与辨析 */}
            {hasCollocationSection && (
              <AiSection n={nCollocation} title="搭配与辨析">
                {phrases.map((phrase, index) => (
                  <Bullet
                    key={`${phrase.en}-${index}`}
                    trailing={
                      <RemoveButton
                        label={`删除短语「${phrase.en}」`}
                        onRemove={() => handleRemovePhrase(phrase)}
                        disabled={removingKey !== null}
                      />
                    }
                  >
                    <button
                      type="button"
                      onClick={() => void handleContentJump(phrase.en)}
                      disabled={jumping}
                      title={phrase.en}
                      className="break-words text-left font-medium text-ink transition-colors hover:text-forest hover:underline hover:underline-offset-2 disabled:opacity-60"
                    >
                      {phrase.en}
                    </button>
                    <span className="mx-1.5 text-ink-faint">➔</span>
                    {phrase.cn && <span>{phrase.cn}</span>}
                  </Bullet>
                ))}

                {collocationItems.map((item, index) => (
                  <Bullet
                    key={`col-${item.en}-${index}`}
                    trailing={
                      <RemoveButton
                        label={`删除搭配「${item.en}」`}
                        onRemove={() => handleRemoveCollocation(item)}
                        disabled={removingKey !== null}
                      />
                    }
                  >
                    <button
                      type="button"
                      onClick={() => void handleContentJump(item.en)}
                      disabled={jumping}
                      title={item.en}
                      className="break-words text-left font-medium text-ink transition-colors hover:text-forest hover:underline hover:underline-offset-2 disabled:opacity-60"
                    >
                      {item.en}
                    </button>
                    <span className="mx-1.5 text-ink-faint">➔</span>
                    {item.cn && <span>{item.cn}</span>}
                  </Bullet>
                ))}

                {collocationItems.length === 0 && collocations.length > 0 && (
                  <Bullet>
                    <span className="font-medium text-ink">常见搭配:</span>{" "}
                    {collocations.map((item, index) => (
                      <span key={`${item}-${index}`}>
                        {index > 0 && <span className="text-ink-faint">、</span>}
                        {item}
                      </span>
                    ))}
                  </Bullet>
                )}

                {synonyms.length > 0 && (
                  <Bullet>
                    <span className="mr-1 font-medium text-ink">同义词:</span>
                    <span className="inline-flex flex-wrap items-center gap-1.5 align-top">
                      {synonyms.map((item, index) => (
                        <span
                          key={`syn-${item}-${index}`}
                          className="inline-flex max-w-full items-center gap-0.5 rounded bg-forest-soft py-0.5 pl-2 pr-0.5 text-[0.8125rem] text-forest"
                        >
                          <span className="break-words">{item}</span>
                          <RemoveButton
                            label={`删除同义词「${item}」`}
                            onRemove={() => handleRemoveSynonym(item)}
                            disabled={removingKey !== null}
                          />
                        </span>
                      ))}
                    </span>
                  </Bullet>
                )}

                {antonyms.length > 0 && (
                  <Bullet>
                    <span className="mr-1 font-medium text-ink">反义词:</span>
                    <span className="inline-flex flex-wrap items-center gap-1.5 align-top">
                      {antonyms.map((item, index) => (
                        <span
                          key={`ant-${item}-${index}`}
                          className="inline-flex max-w-full items-center gap-0.5 rounded bg-clay-soft py-0.5 pl-2 pr-0.5 text-[0.8125rem] text-clay"
                        >
                          <span className="break-words">{item}</span>
                          <RemoveButton
                            label={`删除反义词「${item}」`}
                            onRemove={() => handleRemoveAntonym(item)}
                            disabled={removingKey !== null}
                          />
                        </span>
                      ))}
                    </span>
                  </Bullet>
                )}

                {synonymNotes.length > 0 && (
                  <Bullet>
                    <span className="font-medium text-ink">同义词辨析:</span>
                    <ul className="mt-1 space-y-1">
                      {synonymNotes.map((item, index) => (
                        <li key={`${item.target}-${index}`} className="break-words">
                          <span className="font-medium text-ink">{item.target}</span>
                          <span className="mx-1 text-ink-faint">:</span>
                          {item.note}
                        </li>
                      ))}
                    </ul>
                  </Bullet>
                )}
              </AiSection>
            )}

            {/* 语料库双解例句（保留朗读 / 连播 / 跟读 / 遮挡目标词） */}
            {hasExamplesSection && (
              <AiSection n={nExamples} title="语料库双解例句">
                <ExampleList
                  key={`${word.id}-${word.updatedAt}`}
                  examples={examples}
                  targetWord={word.word}
                  onDeleteExample={handleRemoveExample}
                  deleteDisabled={removingKey !== null}
                />
              </AiSection>
            )}

            {/* 来源与语境（收词时保存，不参与复习调度） */}
            {hasSourceSection && (
              <AiSection n={nSource} title="来源与语境">
                {word.contextExcerpt && (
                  <Bullet>
                    <span className="font-medium text-ink">原句:</span>{" "}
                    <span className="text-ink-soft">“{word.contextExcerpt}”</span>
                  </Bullet>
                )}
                {word.sourceUrl && (
                  <Bullet>
                    <span className="font-medium text-ink">来源:</span>{" "}
                    <a
                      href={word.sourceUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="break-all text-forest underline"
                    >
                      {word.sourceUrl}
                    </a>
                  </Bullet>
                )}
              </AiSection>
            )}

            {/* 相关词：词族（点击跳转已有词条 / 去添加页） */}
            {wordFamily.length > 0 && (
              <div className="border-t border-line pt-4">
                <h2 className="text-[0.9375rem] font-semibold text-ink">相关词</h2>
                <ul className="mt-2.5 space-y-3">
                  {wordFamily.map((item, index) => (
                    <li
                      key={`${item.word}-${index}`}
                      className="flex items-start justify-between gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => void handleContentJump(item.word)}
                        disabled={jumping}
                        title={item.word}
                        className="group min-w-0 text-left disabled:opacity-60"
                      >
                        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="break-words text-[0.9375rem] font-medium text-ink transition-colors group-hover:text-forest group-hover:underline group-hover:underline-offset-2">
                            {item.word}
                          </span>
                          {item.pos && (
                            <span className="text-[0.75rem] text-ink-faint">{item.pos}</span>
                          )}
                        </span>
                        {item.meaningCn && (
                          <span className="mt-0.5 block break-words text-sm leading-relaxed text-ink-soft">
                            {item.meaningCn}
                          </span>
                        )}
                      </button>
                      <RemoveButton
                        label={`删除词族「${item.word}」`}
                        onRemove={() => handleRemoveWordFamily(item)}
                        disabled={removingKey !== null}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 复习状态：与上方小节同一套标题/条目样式；编号只用于「词条解析」里有序的内容 */}
      <div className="card p-5">
        <h2 className="text-[0.9375rem] font-semibold text-ink">复习状态</h2>
        <div className="mt-2 space-y-2">
          <Bullet>
            <span className="font-medium text-ink">阶段:</span> {word.reviewStage} / {maxStage}
          </Bullet>
          <Bullet>
            <span className="font-medium text-ink">下次复习:</span>{" "}
            <span className={isOverdue(word.nextReviewAt) ? "text-forest" : undefined}>
              {isOverdue(word.nextReviewAt) ? "待复习" : formatDate(word.nextReviewAt)}
            </span>
          </Bullet>
          <Bullet>
            <span className="font-medium text-ink">认识:</span>{" "}
            <span className="text-forest">{word.correctCount} 次</span>
          </Bullet>
          <Bullet>
            <span className="font-medium text-ink">不认识:</span>{" "}
            <span className="text-clay">{word.wrongCount} 次</span>
          </Bullet>
        </div>
      </div>
    </div>
  );
}
