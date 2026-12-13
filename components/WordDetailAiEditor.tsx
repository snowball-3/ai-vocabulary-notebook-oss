"use client";

import { useState } from "react";
import type { WordEntry } from "@/lib/types";
import { storage } from "@/lib/storage/indexeddb";
import { Icon } from "@/components/ui/Icon";
import { showToast } from "@/components/Toast";

/**
 * 「编辑 AI 补充」轻量编辑器：例句 / 词族 / 短语 / 同反义词。
 *
 * - 只改 AI 生成的学习材料字段，不动释义/音标/复习状态；
 * - 保存时 trim、去空、去重、按上限截断；
 * - exampleEn/exampleCn 始终跟随第一条例句（无例句则 null）；
 * - 不改 enrichmentVersion（v2 词条保持 v2，尊重用户手工编辑）；
 * - 取消不写库。
 */

const MAX_EXAMPLES = 3;
const MAX_WORD_FAMILY = 5;
const MAX_PHRASES = 4;
const MAX_RELATED_WORDS = 3;

interface ExampleDraft {
  en: string;
  cn: string;
  /** v0.11：📌 场景标签（编辑时原样保留，避免一次保存就丢掉） */
  sceneTag: string;
}

interface FamilyDraft {
  word: string;
  pos: string;
  meaningCn: string;
}

interface PhraseDraft {
  en: string;
  cn: string;
}

interface AiDraft {
  examples: ExampleDraft[];
  wordFamily: FamilyDraft[];
  phrases: PhraseDraft[];
  synonyms: string[];
  antonyms: string[];
}

function draftFromWord(word: WordEntry): AiDraft {
  const examples = (word.examples ?? [])
    .filter((sentence) => sentence && typeof sentence.en === "string" && sentence.en.trim())
    .slice(0, MAX_EXAMPLES)
    .map((sentence) => ({
      en: sentence.en,
      cn: sentence.cn ?? "",
      sceneTag: sentence.sceneTag ?? "",
    }));

  return {
    examples:
      examples.length > 0
        ? examples
        : word.exampleEn
          ? [{ en: word.exampleEn, cn: word.exampleCn ?? "", sceneTag: "" }]
          : [],
    wordFamily: (word.wordFamily ?? [])
      .filter((item) => item && typeof item.word === "string" && item.word.trim())
      .slice(0, MAX_WORD_FAMILY)
      .map((item) => ({
        word: item.word,
        pos: item.pos ?? "",
        meaningCn: item.meaningCn ?? "",
      })),
    phrases: (word.phrases ?? [])
      .filter((phrase) => phrase && typeof phrase.en === "string" && phrase.en.trim())
      .slice(0, MAX_PHRASES)
      .map((phrase) => ({ en: phrase.en, cn: phrase.cn ?? "" })),
    synonyms: (word.synonyms ?? [])
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .slice(0, MAX_RELATED_WORDS),
    antonyms: (word.antonyms ?? [])
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .slice(0, MAX_RELATED_WORDS),
  };
}

/** trim + 去空 + 大小写不敏感去重 + 上限 */
function cleanStringList(values: string[], limit: number): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const value = raw.trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(value);
    if (result.length >= limit) break;
  }
  return result;
}

function buildPatch(draft: AiDraft): Partial<WordEntry> {
  const examples = draft.examples
    .map((item) => ({
      en: item.en.trim(),
      cn: item.cn.trim() || null,
      sceneTag: item.sceneTag.trim() || null,
    }))
    .filter((item) => item.en.length > 0)
    .filter((item, index, list) => list.findIndex((other) => other.en === item.en) === index)
    .slice(0, MAX_EXAMPLES);

  const wordFamily = draft.wordFamily
    .map((item) => ({
      word: item.word.trim(),
      pos: item.pos.trim() || null,
      meaningCn: item.meaningCn.trim() || null,
    }))
    .filter((item) => item.word.length > 0)
    .filter(
      (item, index, list) =>
        list.findIndex((other) => other.word.toLowerCase() === item.word.toLowerCase()) === index
    )
    .slice(0, MAX_WORD_FAMILY);

  const phrases = draft.phrases
    .map((item) => ({ en: item.en.trim(), cn: item.cn.trim() || null }))
    .filter((item) => item.en.length > 0)
    .filter(
      (item, index, list) =>
        list.findIndex((other) => other.en.toLowerCase() === item.en.toLowerCase()) === index
    )
    .slice(0, MAX_PHRASES);

  return {
    examples,
    wordFamily,
    phrases,
    synonyms: cleanStringList(draft.synonyms, MAX_RELATED_WORDS),
    antonyms: cleanStringList(draft.antonyms, MAX_RELATED_WORDS),
    // 旧字段跟随第一条例句（无例句则清空，避免旧数据回退显示）
    exampleEn: examples[0]?.en ?? null,
    exampleCn: examples[0]?.cn ?? null,
  };
}

interface WordDetailAiEditorProps {
  word: WordEntry;
  /** 保存成功：把最新词条回传给详情页 */
  onSaved: (fresh: WordEntry) => void;
  /** 取消（不写库） */
  onCancel: () => void;
}

const ROW_INPUT = "input text-sm";
const ADD_BUTTON =
  "inline-flex items-center gap-1 rounded-lg border border-line-strong px-2 py-1 text-[0.75rem] font-medium text-ink-soft transition-colors hover:border-forest hover:text-forest disabled:opacity-40";
const REMOVE_BUTTON =
  "flex h-7 w-7 flex-shrink-0 items-center justify-center rounded text-ink-faint transition-colors hover:bg-paper-deep hover:text-clay disabled:opacity-40";

function SectionHeader({
  title,
  count,
  max,
  onAdd,
  addLabel,
}: {
  title: string;
  count: number;
  max: number;
  onAdd: () => void;
  addLabel: string;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <p className="text-[0.75rem] font-semibold text-ink-soft">
        {title}
        <span className="ml-1.5 font-normal tabular-nums text-ink-faint">
          {count}/{max}
        </span>
      </p>
      <button type="button" onClick={onAdd} disabled={count >= max} className={ADD_BUTTON}>
        <Icon name="plus" size={13} />
        {addLabel}
      </button>
    </div>
  );
}

export function WordDetailAiEditor({ word, onSaved, onCancel }: WordDetailAiEditorProps) {
  const [draft, setDraft] = useState<AiDraft>(() => draftFromWord(word));
  const [saving, setSaving] = useState(false);

  function updateDraft(patch: Partial<AiDraft>) {
    setDraft((prev) => ({ ...prev, ...patch }));
  }

  function updateExample(index: number, patch: Partial<ExampleDraft>) {
    setDraft((prev) => ({
      ...prev,
      examples: prev.examples.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    }));
  }

  function updateFamily(index: number, patch: Partial<FamilyDraft>) {
    setDraft((prev) => ({
      ...prev,
      wordFamily: prev.wordFamily.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    }));
  }

  function updatePhrase(index: number, patch: Partial<PhraseDraft>) {
    setDraft((prev) => ({
      ...prev,
      phrases: prev.phrases.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    }));
  }

  function updateRelated(field: "synonyms" | "antonyms", index: number, value: string) {
    setDraft((prev) => ({
      ...prev,
      [field]: prev[field].map((item, i) => (i === index ? value : item)),
    }));
  }

  function removeRelated(field: "synonyms" | "antonyms", index: number) {
    setDraft((prev) => ({ ...prev, [field]: prev[field].filter((_, i) => i !== index) }));
  }

  async function handleSave() {
    if (saving) return;
    setSaving(true);
    try {
      const patch = buildPatch(draft);
      await storage.updateWord(word.id, patch);
      const fresh = await storage.getWordById(word.id);
      showToast("已保存 AI 补充内容", "success");
      onSaved(fresh ?? { ...word, ...patch });
    } catch {
      showToast("保存失败，请重试", "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card p-4 space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="section-title">编辑 AI 补充</p>
          <p className="mt-1 text-[0.75rem] leading-relaxed text-ink-faint">
            只修改例句、词族、短语与同反义词；留空即删除该项。
          </p>
        </div>
        <Icon name="edit" size={16} className="mt-0.5 flex-shrink-0 text-ink-faint" />
      </div>

      <fieldset disabled={saving} className="space-y-5">
        {/* 例句 */}
        <div className="space-y-2">
          <SectionHeader
            title="例句"
            count={draft.examples.length}
            max={MAX_EXAMPLES}
            addLabel="添加例句"
            onAdd={() =>
              updateDraft({
                examples: [...draft.examples, { en: "", cn: "", sceneTag: "" }],
              })
            }
          />
          {draft.examples.map((item, index) => (
            <div key={`example-${index}`} className="flex items-start gap-1.5">
              <div className="min-w-0 flex-1 space-y-1.5">
                <input
                  value={item.en}
                  onChange={(event) => updateExample(index, { en: event.target.value })}
                  placeholder="英文例句（必填）"
                  aria-label={`第 ${index + 1} 条例句英文`}
                  className={ROW_INPUT}
                  suppressHydrationWarning
                />
                <input
                  value={item.cn}
                  onChange={(event) => updateExample(index, { cn: event.target.value })}
                  placeholder="中文翻译（可选）"
                  aria-label={`第 ${index + 1} 条例句中文`}
                  className={ROW_INPUT}
                  suppressHydrationWarning
                />
              </div>
              <button
                type="button"
                onClick={() =>
                  updateDraft({ examples: draft.examples.filter((_, i) => i !== index) })
                }
                aria-label={`删除第 ${index + 1} 条例句`}
                title="删除这条例句"
                className={`${REMOVE_BUTTON} mt-1`}
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          ))}
        </div>

        {/* 词族 */}
        <div className="space-y-2">
          <SectionHeader
            title="词族"
            count={draft.wordFamily.length}
            max={MAX_WORD_FAMILY}
            addLabel="添加词族"
            onAdd={() =>
              updateDraft({
                wordFamily: [...draft.wordFamily, { word: "", pos: "", meaningCn: "" }],
              })
            }
          />
          {draft.wordFamily.map((item, index) => (
            <div key={`family-${index}`} className="flex items-start gap-1.5">
              <div className="min-w-0 flex-1 space-y-1.5">
                <input
                  value={item.word}
                  onChange={(event) => updateFamily(index, { word: event.target.value })}
                  placeholder="派生词（必填）"
                  aria-label={`第 ${index + 1} 个词族拼写`}
                  className={`${ROW_INPUT} font-display`}
                  suppressHydrationWarning
                />
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    value={item.pos}
                    onChange={(event) => updateFamily(index, { pos: event.target.value })}
                    placeholder="词性"
                    aria-label={`第 ${index + 1} 个词族词性`}
                    className={ROW_INPUT}
                    suppressHydrationWarning
                  />
                  <input
                    value={item.meaningCn}
                    onChange={(event) => updateFamily(index, { meaningCn: event.target.value })}
                    placeholder="中文"
                    aria-label={`第 ${index + 1} 个词族中文`}
                    className={ROW_INPUT}
                    suppressHydrationWarning
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  updateDraft({ wordFamily: draft.wordFamily.filter((_, i) => i !== index) })
                }
                aria-label={`删除第 ${index + 1} 个词族`}
                title="删除这个词族"
                className={`${REMOVE_BUTTON} mt-1`}
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          ))}
        </div>

        {/* 短语 */}
        <div className="space-y-2">
          <SectionHeader
            title="短语"
            count={draft.phrases.length}
            max={MAX_PHRASES}
            addLabel="添加短语"
            onAdd={() => updateDraft({ phrases: [...draft.phrases, { en: "", cn: "" }] })}
          />
          {draft.phrases.map((item, index) => (
            <div key={`phrase-${index}`} className="flex items-start gap-1.5">
              <div className="min-w-0 flex-1 space-y-1.5">
                <input
                  value={item.en}
                  onChange={(event) => updatePhrase(index, { en: event.target.value })}
                  placeholder="英文短语（必填）"
                  aria-label={`第 ${index + 1} 个短语英文`}
                  className={`${ROW_INPUT} font-display`}
                  suppressHydrationWarning
                />
                <input
                  value={item.cn}
                  onChange={(event) => updatePhrase(index, { cn: event.target.value })}
                  placeholder="中文（可选）"
                  aria-label={`第 ${index + 1} 个短语中文`}
                  className={ROW_INPUT}
                  suppressHydrationWarning
                />
              </div>
              <button
                type="button"
                onClick={() =>
                  updateDraft({ phrases: draft.phrases.filter((_, i) => i !== index) })
                }
                aria-label={`删除第 ${index + 1} 个短语`}
                title="删除这个短语"
                className={`${REMOVE_BUTTON} mt-1`}
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          ))}
        </div>

        {/* 同义词 / 反义词 */}
        {(["synonyms", "antonyms"] as const).map((field) => (
          <div key={field} className="space-y-2">
            <SectionHeader
              title={field === "synonyms" ? "同义词" : "反义词"}
              count={draft[field].length}
              max={MAX_RELATED_WORDS}
              addLabel="添加"
              onAdd={() => updateDraft({ [field]: [...draft[field], ""] })}
            />
            {draft[field].map((item, index) => (
              <div key={`${field}-${index}`} className="flex items-center gap-1.5">
                <input
                  value={item}
                  onChange={(event) => updateRelated(field, index, event.target.value)}
                  placeholder={field === "synonyms" ? "同义词（英文）" : "反义词（英文）"}
                  aria-label={`第 ${index + 1} 个${field === "synonyms" ? "同义词" : "反义词"}`}
                  className={`${ROW_INPUT} min-w-0 flex-1`}
                  suppressHydrationWarning
                />
                <button
                  type="button"
                  onClick={() => removeRelated(field, index)}
                  aria-label={`删除第 ${index + 1} 个${field === "synonyms" ? "同义词" : "反义词"}`}
                  title="删除这一项"
                  className={REMOVE_BUTTON}
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
            ))}
          </div>
        ))}
      </fieldset>

      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="btn-primary px-3.5 py-2 text-sm disabled:opacity-50"
        >
          {saving ? "保存中..." : "保存"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="btn-secondary px-3.5 py-2 text-sm disabled:opacity-50"
        >
          取消
        </button>
        <span className="text-[0.6875rem] text-ink-faint">取消不会写入任何修改</span>
      </div>
    </section>
  );
}
