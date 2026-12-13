"use client";

import { useState } from "react";
import type { WordEntry } from "@/lib/types";

interface WordFormProps {
  initial: Partial<WordEntry>;
  onSave: (patch: Partial<WordEntry>) => Promise<void>;
  onCancel: () => void;
}

export function WordForm({ initial, onSave, onCancel }: WordFormProps) {
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    word: initial.word ?? "",
    partOfSpeech: initial.partOfSpeech ?? "",
    phoneticUs: initial.phoneticUs ?? "",
    phoneticUk: initial.phoneticUk ?? "",
    meaningCn: initial.meaningCn ?? "",
    meaningEn: initial.meaningEn ?? "",
    exampleEn: initial.exampleEn ?? "",
    exampleCn: initial.exampleCn ?? "",
    collocations: (initial.collocations ?? []).join(", "),
    memoryTip: initial.memoryTip ?? "",
    tags: (initial.tags ?? []).join(", "),
    uncertain: initial.uncertain ?? false,
  });

  function set(field: string, value: string | boolean) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave({
        word: form.word.trim(),
        partOfSpeech: form.partOfSpeech.trim() || null,
        phoneticUs: form.phoneticUs.trim() || null,
        phoneticUk: form.phoneticUk.trim() || null,
        meaningCn: form.meaningCn.trim(),
        meaningEn: form.meaningEn.trim() || null,
        exampleEn: form.exampleEn.trim() || null,
        exampleCn: form.exampleCn.trim() || null,
        collocations: form.collocations
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        memoryTip: form.memoryTip.trim() || null,
        tags: form.tags
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        uncertain: form.uncertain,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="card p-5 space-y-4">
        <div className="flex items-baseline justify-between gap-3 border-b border-line pb-3">
          <h2 className="font-display text-lg font-semibold text-ink">编辑词条</h2>
          <span className="text-[0.75rem] text-ink-faint">带 * 为必填</span>
        </div>
        <Field label="单词 *">
          <input
            required
            value={form.word}
            onChange={(e) => set("word", e.target.value)}
            className="input"
            placeholder="e.g. abandon"
            suppressHydrationWarning
          />
        </Field>
        <Field label="词性">
          <input
            value={form.partOfSpeech}
            onChange={(e) => set("partOfSpeech", e.target.value)}
            className="input"
            placeholder="e.g. verb"
            suppressHydrationWarning
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="美式音标">
            <input
              value={form.phoneticUs}
              onChange={(e) => set("phoneticUs", e.target.value)}
              className="input"
              placeholder="əˈbændən"
              suppressHydrationWarning
            />
          </Field>
          <Field label="英式音标">
            <input
              value={form.phoneticUk}
              onChange={(e) => set("phoneticUk", e.target.value)}
              className="input"
              placeholder="əˈbændən"
              suppressHydrationWarning
            />
          </Field>
        </div>
        <Field label="中文释义 *">
          <input
            required
            value={form.meaningCn}
            onChange={(e) => set("meaningCn", e.target.value)}
            className="input"
            placeholder="放弃；抛弃"
            suppressHydrationWarning
          />
        </Field>
        <Field label="英文释义">
          <input
            value={form.meaningEn}
            onChange={(e) => set("meaningEn", e.target.value)}
            className="input"
            placeholder="to leave someone or something permanently"
            suppressHydrationWarning
          />
        </Field>
        <Field label="英文例句">
          <textarea
            value={form.exampleEn}
            onChange={(e) => set("exampleEn", e.target.value)}
            className="input min-h-[60px] resize-none"
            placeholder="He abandoned the plan after the meeting."
          />
        </Field>
        <Field label="例句翻译">
          <input
            value={form.exampleCn}
            onChange={(e) => set("exampleCn", e.target.value)}
            className="input"
            placeholder="会议后他放弃了这个计划。"
            suppressHydrationWarning
          />
        </Field>
        <Field label="常见搭配（逗号分隔）">
          <input
            value={form.collocations}
            onChange={(e) => set("collocations", e.target.value)}
            className="input"
            placeholder="abandon a plan, abandon hope"
            suppressHydrationWarning
          />
        </Field>
        <Field label="记忆提示">
          <textarea
            value={form.memoryTip}
            onChange={(e) => set("memoryTip", e.target.value)}
            className="input min-h-[60px] resize-none"
            placeholder="联想记忆..."
          />
        </Field>
        <Field label="标签（逗号分隔，如：IELTS, 工作, 高频）">
          <input
            value={form.tags}
            onChange={(e) => set("tags", e.target.value)}
            className="input"
            placeholder="IELTS, 商务"
            suppressHydrationWarning
          />
        </Field>
        <label className="flex items-center gap-2 text-sm text-ink-soft">
          <input
            type="checkbox"
            checked={form.uncertain}
            onChange={(e) => set("uncertain", e.target.checked)}
            className="h-4 w-4 rounded border-line-strong accent-forest"
            suppressHydrationWarning
          />
          标记为待确认
        </label>
      </div>

      <div className="flex gap-3">
        <button
          type="submit"
          disabled={saving}
          className="flex-1 btn-primary disabled:opacity-50"
        >
          {saving ? "保存中..." : "保存"}
        </button>
        <button type="button" onClick={onCancel} className="flex-1 btn-secondary">
          取消
        </button>
      </div>
    </form>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="mb-1.5 block text-[0.75rem] font-medium tracking-wide text-ink-faint">
        {label}
      </label>
      {children}
    </div>
  );
}
