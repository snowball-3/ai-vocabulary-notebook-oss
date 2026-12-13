"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { WordEntry } from "@/lib/types";
import { storage } from "@/lib/storage/indexeddb";
import { buildQuiz, type QuizQuestion } from "@/lib/quiz";
import { LoadingState } from "@/components/LoadingState";
import { EmptyState } from "@/components/EmptyState";
import { QuizQuestionCard } from "@/components/quiz/QuizQuestionCard";
import { QuizResult, type QuizAnswerRecord } from "@/components/quiz/QuizResult";
import { Icon } from "@/components/ui/Icon";
import { BackButton } from "@/components/ui/BackButton";

const QUESTIONS_PER_ROUND = 10;

export default function QuizPage() {
  const [words, setWords] = useState<WordEntry[]>([]);
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [index, setIndex] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [answers, setAnswers] = useState<QuizAnswerRecord[]>([]);
  const [finished, setFinished] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const startedAtRef = useRef(0);

  useEffect(() => {
    void (async () => {
      let all: WordEntry[] = [];
      try {
        all = await storage.getAllWords();
      } catch {
        all = [];
      }
      // 只读词库出题：不调用 updateReview、不写 review_events，避免污染复习统计
      const roundQuestions = buildQuiz(all, QUESTIONS_PER_ROUND, { preferWrong: true });
      setWords(all);
      setQuestions(roundQuestions);
      startedAtRef.current = Date.now();
      setLoading(false);
    })();
  }, []);

  const meaningfulCount = useMemo(
    () => words.filter((word) => word.meaningCn && word.meaningCn.trim().length > 0).length,
    [words]
  );
  const distinctMeaningCount = useMemo(() => {
    const meanings = new Set<string>();
    for (const word of words) {
      const meaning = word.meaningCn?.trim();
      if (meaning) meanings.add(meaning);
    }
    return meanings.size;
  }, [words]);

  const correctCount = answers.filter((answer) => answer.correct).length;
  const question = questions[index] ?? null;

  function startRound() {
    setQuestions(buildQuiz(words, QUESTIONS_PER_ROUND, { preferWrong: true }));
    setIndex(0);
    setSelectedIndex(null);
    setAnswers([]);
    setFinished(false);
    setElapsedMs(0);
    startedAtRef.current = Date.now();
  }

  function handleSelect(optionIndex: number) {
    if (selectedIndex !== null) return;
    const current = questions[index];
    if (!current) return;
    setSelectedIndex(optionIndex);
    setAnswers((prev) => [
      ...prev,
      {
        questionIndex: index,
        chosenIndex: optionIndex,
        correct: optionIndex === current.correctIndex,
      },
    ]);
  }

  function handleNext() {
    if (index + 1 >= questions.length) {
      setElapsedMs(Math.max(0, Date.now() - startedAtRef.current));
      setFinished(true);
      return;
    }
    setIndex((current) => current + 1);
    setSelectedIndex(null);
  }

  return (
    <div className="flex flex-col min-h-screen bg-shimmer">
      <header className="sticky top-0 z-20 glass">
        <div className="flex items-center gap-3 px-5 py-3">
          <BackButton className="btn-ghost flex-shrink-0 px-1.5 text-ink-soft" iconSize={20} />
          <div className="min-w-0 flex-1">
            <p className="section-title">Quiz</p>
            <h1 className="font-display text-lg font-semibold leading-tight text-ink">猜词</h1>
          </div>
          {!loading && questions.length > 0 && !finished && (
            <span className="flex-shrink-0 text-xs tabular-nums text-ink-faint">
              第 {index + 1}/{questions.length} 题
            </span>
          )}
        </div>
      </header>

      <main className="flex-1 px-4 py-4">
        {loading ? (
          <LoadingState message="正在出题..." />
        ) : questions.length === 0 ? (
          <EmptyState
            title="还不够出题"
            description={`猜词需要至少 4 个有中文释义、且释义互不相同的单词。当前有 ${meaningfulCount} 个有释义的词（${distinctMeaningCount} 种释义），先去收几个词吧。`}
            icon="quiz"
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Link href="/capture" className="btn-primary">
                  <Icon name="pen" size={15} />
                  去收词
                </Link>
                <Link href="/add" className="btn-secondary">
                  添加单词
                </Link>
                <Link href="/" className="btn-secondary">
                  返回首页
                </Link>
              </div>
            }
          />
        ) : finished ? (
          <QuizResult
            questions={questions}
            answers={answers}
            elapsedMs={elapsedMs}
            onRestart={startRound}
          />
        ) : question ? (
          <div className="animate-fade-in">
            <QuizQuestionCard
              key={`${index}-${question.word.id}`}
              question={question}
              index={index}
              total={questions.length}
              correctCount={correctCount}
              answered={selectedIndex !== null}
              selectedIndex={selectedIndex}
              onSelect={handleSelect}
              onNext={handleNext}
            />
          </div>
        ) : null}
      </main>
    </div>
  );
}
