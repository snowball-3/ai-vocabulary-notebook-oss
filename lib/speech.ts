"use client";

import { useSyncExternalStore } from "react";

/**
 * 语音（TTS）偏好与朗读入口。
 *
 * - 音色：美式 / 英式 / 文章各自存 voiceURI（文章空 = 跟随美式）；
 * - 语速：单词（沿用旧 key ai-vocab-speech-rate）、例句、文章分开；
 * - 文章句间停顿可调（默认 800ms，文章默认语速 0.9× 更接近真人）。
 * 全部偏好只存在本设备 localStorage，不参与同步/备份。
 */

export type SpeechAccent = "us" | "uk";
export type VoiceSlot = SpeechAccent | "article";
export type SpeechPurpose = "word" | "example" | "article";

type Accent = SpeechAccent;

// ─────────────────────────────────────────────────────────────
// 常量
// ─────────────────────────────────────────────────────────────

const WORD_RATE_KEY = "ai-vocab-speech-rate";
const EXAMPLE_RATE_KEY = "ai-vocab-example-rate";
const ARTICLE_RATE_KEY = "ai-vocab-article-rate";
const ARTICLE_GAP_KEY = "ai-vocab-article-gap-ms";

const VOICE_KEYS: Record<VoiceSlot, string> = {
  us: "ai-vocab-voice-us",
  uk: "ai-vocab-voice-uk",
  article: "ai-vocab-voice-article",
};

const RATE_KEYS: Record<SpeechPurpose, string> = {
  word: WORD_RATE_KEY,
  example: EXAMPLE_RATE_KEY,
  article: ARTICLE_RATE_KEY,
};

export const DEFAULT_SPEECH_RATES: Record<SpeechPurpose, number> = {
  word: 1,
  example: 0.95,
  article: 0.9,
};

export const SPEECH_RATE_RANGES: Record<
  SpeechPurpose,
  { min: number; max: number; step: number }
> = {
  word: { min: 0.6, max: 1.3, step: 0.05 },
  example: { min: 0.6, max: 1.3, step: 0.05 },
  article: { min: 0.6, max: 1.2, step: 0.05 },
};

export const DEFAULT_ARTICLE_GAP_MS = 800;
export const ARTICLE_GAP_OPTIONS: readonly number[] = [500, 800, 1200];
const ARTICLE_GAP_MIN = 300;
const ARTICLE_GAP_MAX = 3000;

/** 偏好女声名单：先按列表顺序在「同口音」音色里找，再退到任意英文音色 */
const FEMALE_VOICE_NAMES: Record<Accent, readonly string[]> = {
  us: ["Samantha", "Ava", "Zoe", "Jenny", "Aria", "Michelle", "Alli", "Zira"],
  uk: ["Sonia", "Karen", "Moira", "Tessa", "Kate", "Serena"],
};

// ─────────────────────────────────────────────────────────────
// localStorage 小工具（SSR / 隐私模式安全）
// ─────────────────────────────────────────────────────────────

function readRaw(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // 写不进去只影响当前会话（隐私模式）
  }
}

function readNumber(key: string): number | null {
  const raw = readRaw(key);
  if (raw === null) return null;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

// ─────────────────────────────────────────────────────────────
// 语速
// ─────────────────────────────────────────────────────────────

/** 取某用途的语速（非法/越界自动回退默认并夹到范围内） */
export function getRateFor(purpose: SpeechPurpose = "word"): number {
  const range = SPEECH_RATE_RANGES[purpose];
  const fallback = DEFAULT_SPEECH_RATES[purpose];
  const stored = readNumber(RATE_KEYS[purpose]);
  if (stored === null) return fallback;
  return clamp(stored, range.min, range.max);
}

export function setRateFor(purpose: SpeechPurpose, rate: number): void {
  const range = SPEECH_RATE_RANGES[purpose];
  writeRaw(RATE_KEYS[purpose], String(clamp(rate, range.min, range.max)));
}

/** 兼容旧 API：备份导出用单词语速 */
export function getSpeechRate(): number {
  return getRateFor("word");
}

export function setSpeechRate(rate: number): void {
  setRateFor("word", rate);
}

// ─────────────────────────────────────────────────────────────
// 文章句间停顿
// ─────────────────────────────────────────────────────────────

export function getArticleGapMs(): number {
  const stored = readNumber(ARTICLE_GAP_KEY);
  if (stored === null) return DEFAULT_ARTICLE_GAP_MS;
  return clamp(Math.round(stored), ARTICLE_GAP_MIN, ARTICLE_GAP_MAX);
}

export function setArticleGapMs(ms: number): void {
  writeRaw(ARTICLE_GAP_KEY, String(clamp(Math.round(ms), ARTICLE_GAP_MIN, ARTICLE_GAP_MAX)));
}

// ─────────────────────────────────────────────────────────────
// 音色偏好
// ─────────────────────────────────────────────────────────────

/** 读取音色偏好（voiceURI）；article 返回空串表示"跟随美式" */
export function getVoicePreference(slot: VoiceSlot): string {
  return (readRaw(VOICE_KEYS[slot]) ?? "").trim();
}

export function setVoicePreference(slot: VoiceSlot, voiceURI: string): void {
  writeRaw(VOICE_KEYS[slot], voiceURI.trim());
}

// ─────────────────────────────────────────────────────────────
// 音色列表 / 选择
// ─────────────────────────────────────────────────────────────

function normalizeLang(lang: string): string {
  return (lang || "").toLowerCase().replace(/_/g, "-");
}

function isEnglishVoice(voice: SpeechSynthesisVoice): boolean {
  return normalizeLang(voice.lang).startsWith("en");
}

function voiceMatchesAccent(voice: SpeechSynthesisVoice, accent: Accent): boolean {
  const lang = normalizeLang(voice.lang);
  return accent === "uk" ? lang.startsWith("en-gb") : lang.startsWith("en-us");
}

function getVoicesLive(): SpeechSynthesisVoice[] {
  if (typeof window === "undefined" || !window.speechSynthesis) return [];
  try {
    return window.speechSynthesis.getVoices();
  } catch {
    return [];
  }
}

/** 所有英文音色（英文语言前缀） */
export function getAllEnglishVoices(): SpeechSynthesisVoice[] {
  return getVoicesLive().filter(isEnglishVoice);
}

/**
 * 某口音可用的英文音色；该口音一个都没有时退回全部英文音色
 * （避免下拉框为空，用户仍可选择并看到 lang 标注）。
 */
export function getAvailableEnglishVoices(accent: Accent): SpeechSynthesisVoice[] {
  const english = getAllEnglishVoices();
  const sameAccent = english.filter((voice) => voiceMatchesAccent(voice, accent));
  return sameAccent.length > 0 ? sameAccent : english;
}

function findVoiceByName(
  voices: SpeechSynthesisVoice[],
  names: readonly string[]
): SpeechSynthesisVoice | null {
  for (const name of names) {
    const needle = name.toLowerCase();
    const match = voices.find((voice) => voice.name.toLowerCase().includes(needle));
    if (match) return match;
  }
  return null;
}

/**
 * 选音色：用户保存的 voiceURI → 偏好女声名单 → 该口音第一个 → 另一口音 → 任意英文。
 * 文章目的未单独设置音色时跟随美式。
 */
function resolveVoice(accent: Accent, purpose: SpeechPurpose): SpeechSynthesisVoice | null {
  const english = getAllEnglishVoices();
  if (english.length === 0) return null;

  const effectiveAccent: Accent = purpose === "article" ? "us" : accent;

  // 1) 用户保存的音色
  let savedUri = "";
  if (purpose === "article") savedUri = getVoicePreference("article");
  if (!savedUri) savedUri = getVoicePreference(effectiveAccent);
  if (savedUri) {
    const saved = english.find((voice) => voice.voiceURI === savedUri);
    if (saved) return saved;
  }

  // 2) 偏好女声：先同口音，再任意英文
  const sameAccent = english.filter((voice) => voiceMatchesAccent(voice, effectiveAccent));
  const byName =
    findVoiceByName(sameAccent, FEMALE_VOICE_NAMES[effectiveAccent]) ??
    findVoiceByName(english, FEMALE_VOICE_NAMES[effectiveAccent]);
  if (byName) return byName;

  // 3) 该口音第一个可用音色
  if (sameAccent.length > 0) return sameAccent[0];

  // 4) 另一口音 / 任意英文
  const otherAccent: Accent = effectiveAccent === "us" ? "uk" : "us";
  const other = english.filter((voice) => voiceMatchesAccent(voice, otherAccent));
  return other[0] ?? english[0] ?? null;
}

// ─────────────────────────────────────────────────────────────
// 音色列表订阅（useSyncExternalStore）
// ─────────────────────────────────────────────────────────────

const EMPTY_VOICES: SpeechSynthesisVoice[] = [];
let cachedVoices: SpeechSynthesisVoice[] = EMPTY_VOICES;
let voicesLoaded = false;
let voicesBound = false;
const voiceListeners = new Set<() => void>();

function emitVoicesChange(): void {
  for (const listener of voiceListeners) {
    try {
      listener();
    } catch {
      // 单个订阅者异常不影响其它订阅者
    }
  }
}

function refreshSpeechVoices(notify = true): void {
  const next = getVoicesLive();
  const changed =
    next.length !== cachedVoices.length ||
    next.some((voice, index) => voice.voiceURI !== cachedVoices[index]?.voiceURI);
  cachedVoices = next;
  voicesLoaded = true;
  if (changed && notify) emitVoicesChange();
}

function bindVoicesListener(): void {
  if (voicesBound || typeof window === "undefined" || !window.speechSynthesis) return;
  voicesBound = true;
  try {
    window.speechSynthesis.addEventListener("voiceschanged", () => {
      refreshSpeechVoices();
    });
  } catch {
    // ignore
  }
  // 部分浏览器首次 getVoices() 为空且不触发 voiceschanged：几次重试兜底
  [0, 250, 1000].forEach((delay) => {
    window.setTimeout(() => {
      if (cachedVoices.length === 0) refreshSpeechVoices();
    }, delay);
  });
}

function subscribeVoices(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || !window.speechSynthesis) {
    return () => {};
  }
  bindVoicesListener();
  voiceListeners.add(onStoreChange);
  refreshSpeechVoices();
  return () => {
    voiceListeners.delete(onStoreChange);
  };
}

function getVoicesSnapshot(): SpeechSynthesisVoice[] {
  return cachedVoices;
}

function getServerVoicesSnapshot(): SpeechSynthesisVoice[] {
  return EMPTY_VOICES;
}

/** 订阅系统音色列表（voiceschanged 后自动刷新；SSR 返回空数组） */
export function useSpeechVoices(): SpeechSynthesisVoice[] {
  return useSyncExternalStore(subscribeVoices, getVoicesSnapshot, getServerVoicesSnapshot);
}

/** 是否已经尝试读取过音色列表（用于区分"尚未加载"和"设备没有英文语音"） */
export function isSpeechVoicesLoaded(): boolean {
  return voicesLoaded;
}

/** 手动重新读取音色（iOS 下载新语音后可点一下，不必重启浏览器） */
export function refreshSpeechVoicesNow(): void {
  bindVoicesListener();
  refreshSpeechVoices();
}

// ─────────────────────────────────────────────────────────────
// 朗读
// ─────────────────────────────────────────────────────────────

function doSpeak(text: string, voice: SpeechSynthesisVoice, rate: number): void {
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  utterance.rate = rate;
  window.speechSynthesis.speak(utterance);
}

export interface SpeakTextOptions {
  /** word = 单词音色/语速；example = 例句；article = 文章（默认 word） */
  purpose?: SpeechPurpose;
  rate?: number;
  onEnd?: () => void;
  onError?: () => void;
}

/**
 * 朗读一段文本：按 purpose 选音色与默认语速。
 * 返回 supported 与 cancel；voices 尚未加载时会等待 voiceschanged 再读。
 */
export function speakText(
  text: string,
  accent: Accent,
  options: SpeakTextOptions = {}
): { supported: boolean; cancel: () => void } {
  const noop = () => {};
  if (typeof window === "undefined" || !window.speechSynthesis) {
    return { supported: false, cancel: noop };
  }

  const purpose = options.purpose ?? "word";
  const synth = window.speechSynthesis;
  let cancelled = false;
  let utterance: SpeechSynthesisUtterance | null = null;
  let voicesHandler: (() => void) | null = null;

  const cancel = () => {
    cancelled = true;
    if (voicesHandler) {
      synth.removeEventListener("voiceschanged", voicesHandler);
      voicesHandler = null;
    }
    try {
      if (utterance) synth.cancel();
    } catch {
      // ignore
    }
  };

  const start = () => {
    if (cancelled) return;
    const voice = resolveVoice(accent, purpose);
    if (!voice) {
      options.onError?.();
      return;
    }
    utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = options.rate ?? getRateFor(purpose);
    utterance.onend = () => {
      if (!cancelled) options.onEnd?.();
    };
    utterance.onerror = () => {
      if (!cancelled) options.onError?.();
    };
    synth.cancel();
    synth.speak(utterance);
  };

  if (synth.getVoices().length === 0) {
    voicesHandler = () => {
      voicesHandler = null;
      start();
    };
    synth.addEventListener("voiceschanged", voicesHandler);
  } else {
    start();
  }

  return { supported: true, cancel };
}

/** 读单词：走 word 音色与单词语速（SpeakButton / ReviewCard 用） */
export function speakWord(word: string, accent: Accent): { supported: boolean } {
  if (typeof window === "undefined" || !window.speechSynthesis) {
    return { supported: false };
  }

  const start = (): boolean => {
    const voice = resolveVoice(accent, "word");
    if (!voice) return false;
    doSpeak(word, voice, getRateFor("word"));
    return true;
  };

  if (getVoicesLive().length === 0) {
    // Voices may not be loaded yet; try once after voiceschanged
    window.speechSynthesis.addEventListener(
      "voiceschanged",
      () => {
        start();
      },
      { once: true }
    );
    return { supported: true };
  }

  return { supported: start() };
}

export function isTTSSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}
