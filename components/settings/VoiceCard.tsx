"use client";

import { useEffect, useRef, useState } from "react";
import type { SpeechAccent, SpeechPurpose, VoiceSlot } from "@/lib/speech";
import {
  ARTICLE_GAP_OPTIONS,
  DEFAULT_ARTICLE_GAP_MS,
  SPEECH_RATE_RANGES,
  getAllEnglishVoices,
  getArticleGapMs,
  getAvailableEnglishVoices,
  getRateFor,
  getVoicePreference,
  isSpeechVoicesLoaded,
  refreshSpeechVoicesNow,
  setArticleGapMs,
  setRateFor,
  setVoicePreference,
  speakText,
  useSpeechVoices,
} from "@/lib/speech";
import { Icon } from "@/components/ui/Icon";
import { showToast } from "@/components/Toast";
import { SettingsCard } from "@/components/settings/SettingsCard";

/**
 * 「语音与发音」卡：美/英/文章音色 + 三档语速 + 文章句间停顿 + 试听。
 * 全部偏好只存本设备 localStorage（不参与同步/备份）。
 */

const PREVIEW_TEXT: Record<"us" | "uk" | "article", string> = {
  us: "Reading a little every day is the simplest way to grow.",
  uk: "A calm voice makes long articles easier to follow.",
  article:
    "Reading in a steady, natural voice helps you stay focused. Try to follow the rhythm of each sentence.",
};

const PREVIEW_LABELS: Record<"us" | "uk" | "article", string> = {
  us: "试听美式",
  uk: "试听英式",
  article: "试听文章",
};

const RATE_ROWS: { purpose: SpeechPurpose; label: string }[] = [
  { purpose: "word", label: "单词语速" },
  { purpose: "example", label: "例句语速" },
  { purpose: "article", label: "文章语速" },
];

function voiceOptionLabel(voice: SpeechSynthesisVoice): string {
  return `${voice.name} · ${voice.lang} · ${voice.localService ? "本地" : "在线"}`;
}

/** 文章音色候选：美式在前，其余英文音色按名字排序 */
function getArticleVoiceOptions(): SpeechSynthesisVoice[] {
  return [...getAllEnglishVoices()].sort((a, b) => {
    const aUs = a.lang.toLowerCase().startsWith("en-us") ? 0 : 1;
    const bUs = b.lang.toLowerCase().startsWith("en-us") ? 0 : 1;
    if (aUs !== bUs) return aUs - bUs;
    return a.name.localeCompare(b.name);
  });
}

interface RateRowProps {
  label: string;
  purpose: SpeechPurpose;
  value: number;
  onChange: (value: number) => void;
}

function RateRow({ label, purpose, value, onChange }: RateRowProps) {
  const range = SPEECH_RATE_RANGES[purpose];
  return (
    <div className="flex items-center gap-3">
      <span className="w-14 flex-shrink-0 text-[0.75rem] text-ink-soft">{label}</span>
      <input
        type="range"
        min={range.min}
        max={range.max}
        step={range.step}
        value={value}
        onChange={(event) => onChange(Number.parseFloat(event.target.value))}
        aria-label={label}
        className="min-w-0 flex-1 accent-forest"
      />
      <span className="w-10 flex-shrink-0 text-right font-mono text-xs tabular-nums text-ink-soft">
        {value.toFixed(2)}×
      </span>
    </div>
  );
}

interface VoiceSelectProps {
  id: string;
  label: string;
  value: string;
  voices: SpeechSynthesisVoice[];
  autoLabel: string;
  onChange: (value: string) => void;
}

function VoiceSelect({ id, label, value, voices, autoLabel, onChange }: VoiceSelectProps) {
  const selected = voices.some((voice) => voice.voiceURI === value) ? value : "";
  return (
    <div>
      <label
        htmlFor={id}
        className="text-[0.75rem] font-medium text-ink-soft"
      >
        {label}
      </label>
      <select
        id={id}
        value={selected}
        onChange={(event) => onChange(event.target.value)}
        className="input mt-1 py-1.5 text-sm"
      >
        <option value="">{autoLabel}</option>
        {voices.map((voice) => (
          <option key={voice.voiceURI} value={voice.voiceURI}>
            {voiceOptionLabel(voice)}
          </option>
        ))}
      </select>
    </div>
  );
}

export function VoiceCard() {
  // 订阅音色列表：voiceschanged 后自动刷新下拉
  const voices = useSpeechVoices();

  const [voiceUs, setVoiceUs] = useState<string>(() => getVoicePreference("us"));
  const [voiceUk, setVoiceUk] = useState<string>(() => getVoicePreference("uk"));
  const [voiceArticle, setVoiceArticle] = useState<string>(() =>
    getVoicePreference("article")
  );

  const [wordRate, setWordRate] = useState<number>(() => getRateFor("word"));
  const [exampleRate, setExampleRate] = useState<number>(() => getRateFor("example"));
  const [articleRate, setArticleRate] = useState<number>(() => getRateFor("article"));
  const [gapMs, setGapMs] = useState<number>(() => getArticleGapMs());

  const [previewing, setPreviewing] = useState<"us" | "uk" | "article" | null>(null);
  const previewCancelRef = useRef<(() => void) | null>(null);

  const englishVoices = getAllEnglishVoices();
  // voices hook 变化时组件会重渲染，这里直接取最新列表（列表很小，无需 memo）
  const usVoices = getAvailableEnglishVoices("us");
  const ukVoices = getAvailableEnglishVoices("uk");
  const articleVoices = getArticleVoiceOptions();

  const loaded = isSpeechVoicesLoaded() || voices.length > 0;
  const hasEnglishVoices = englishVoices.length > 0;

  useEffect(() => {
    return () => {
      previewCancelRef.current?.();
      previewCancelRef.current = null;
    };
  }, []);

  function stopPreview() {
    previewCancelRef.current?.();
    previewCancelRef.current = null;
    setPreviewing(null);
  }

  function handlePreview(key: "us" | "uk" | "article") {
    // 再点正在试听的按钮 = 停止
    if (previewing === key) {
      stopPreview();
      return;
    }
    stopPreview();
    const accent: SpeechAccent = key === "uk" ? "uk" : "us";
    const purpose: SpeechPurpose = key === "article" ? "article" : "word";
    const result = speakText(PREVIEW_TEXT[key], accent, {
      purpose,
      onEnd: () => {
        previewCancelRef.current = null;
        setPreviewing(null);
      },
      onError: () => {
        previewCancelRef.current = null;
        setPreviewing(null);
        showToast("语音合成失败，请检查系统语音包", "error");
      },
    });
    if (!result.supported) {
      showToast("当前浏览器不支持语音合成", "error");
      return;
    }
    previewCancelRef.current = result.cancel;
    setPreviewing(key);
  }

  function handleVoiceChange(slot: VoiceSlot, value: string) {
    setVoicePreference(slot, value);
    if (slot === "us") setVoiceUs(value);
    else if (slot === "uk") setVoiceUk(value);
    else setVoiceArticle(value);
  }

  function handleRateChange(purpose: SpeechPurpose, value: number) {
    setRateFor(purpose, value);
    if (purpose === "word") setWordRate(value);
    else if (purpose === "example") setExampleRate(value);
    else setArticleRate(value);
  }

  function handleGapChange(value: number) {
    setArticleGapMs(value);
    setGapMs(value);
  }

  const rateValues: Record<SpeechPurpose, number> = {
    word: wordRate,
    example: exampleRate,
    article: articleRate,
  };
  const gapValue = ARTICLE_GAP_OPTIONS.includes(gapMs) ? gapMs : DEFAULT_ARTICLE_GAP_MS;

  return (
    <SettingsCard
      title="语音与发音"
      description="美式 / 英式 / 文章音色、三档语速与文章停顿（仅本设备生效）"
      icon="volume"
    >
      <div className="space-y-4">
        {!loaded ? (
          <p className="text-[0.75rem] text-ink-faint">正在读取本机语音…</p>
        ) : !hasEnglishVoices ? (
          <div className="space-y-1.5 rounded-lg border border-amber/30 bg-amber-soft/60 p-3">
            <p className="flex items-center gap-1.5 text-xs font-medium text-amber">
              <Icon name="volume" size={14} className="flex-shrink-0" />
              当前设备没有可用英文语音
            </p>
            <p className="text-[0.6875rem] leading-relaxed text-ink-soft">
              iPhone / iPad 可在「设置 → 辅助功能 → 朗读内容 → 声音 → 英语」下载音色；
              下载后回到本页点「重新读取」。桌面 Chrome / Edge 一般自带英文语音。
            </p>
            <button
              type="button"
              onClick={refreshSpeechVoicesNow}
              className="btn-secondary mt-1 px-2.5 py-1 text-xs"
            >
              <Icon name="refresh" size={13} />
              重新读取
            </button>
          </div>
        ) : (
          <div className="space-y-2.5">
            <VoiceSelect
              id="voice-us"
              label="美式音色"
              value={voiceUs}
              voices={usVoices}
              autoLabel="自动（推荐女声）"
              onChange={(value) => handleVoiceChange("us", value)}
            />
            <VoiceSelect
              id="voice-uk"
              label="英式音色"
              value={voiceUk}
              voices={ukVoices}
              autoLabel="自动（推荐女声）"
              onChange={(value) => handleVoiceChange("uk", value)}
            />
            <VoiceSelect
              id="voice-article"
              label="文章音色"
              value={voiceArticle}
              voices={articleVoices}
              autoLabel="跟随美式"
              onChange={(value) => handleVoiceChange("article", value)}
            />
          </div>
        )}

        <div className="space-y-2.5 border-t border-line pt-3">
          {RATE_ROWS.map((row) => (
            <RateRow
              key={row.purpose}
              label={row.label}
              purpose={row.purpose}
              value={rateValues[row.purpose]}
              onChange={(value) => handleRateChange(row.purpose, value)}
            />
          ))}

          <div className="flex items-center justify-between gap-3">
            <label htmlFor="article-gap" className="text-[0.75rem] text-ink-soft">
              文章句间停顿
            </label>
            <select
              id="article-gap"
              value={gapValue}
              onChange={(event) => handleGapChange(Number.parseInt(event.target.value, 10))}
              className="input w-28 py-1.5 text-sm"
            >
              {ARTICLE_GAP_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {(option / 1000).toFixed(1)} 秒
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          {(["us", "uk", "article"] as const).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => handlePreview(key)}
              className="btn-secondary px-3 py-1.5 text-xs"
            >
              <Icon name={previewing === key ? "pause" : "volume"} size={14} />
              {previewing === key ? "停止试听" : PREVIEW_LABELS[key]}
            </button>
          ))}
        </div>

        <p className="text-[0.6875rem] leading-relaxed text-ink-faint">
          语音偏好只在本设备生效（不参与同步/备份）；文章默认 0.9×、句间 0.8 秒，更接近正常真人朗读速度。
          设备没有合适音色时，会自动回退到推荐女声或该语言第一个可用音色。
        </p>
      </div>
    </SettingsCard>
  );
}
