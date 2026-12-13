/** 收录数量 5 档纸格：0 = 纸灰空格，1–4 由纸色过渡到森林绿 */
const ALPHABET_LEVEL_CLASS = [
  "border-line/70 bg-card text-ink-faint",
  "border-forest/20 bg-forest/10 text-forest",
  "border-forest/30 bg-forest/25 text-forest",
  "border-forest/40 bg-forest/45 text-ink",
  "border-forest bg-forest text-paper",
];

interface AlphabetGridProps {
  coverage: { letter: string; count: number }[];
}

/** A–Z 图鉴：26 格纸片，按收录数量分档，空白字母显示「—」 */
export function AlphabetGrid({ coverage }: AlphabetGridProps) {
  const max = coverage.reduce((value, item) => Math.max(value, item.count), 0);
  const coveredLetters = coverage.filter((item) => item.count > 0).length;
  const totalWords = coverage.reduce((sum, item) => sum + item.count, 0);

  return (
    <div className="space-y-2.5">
      <p className="text-[0.75rem] tabular-nums text-ink-faint">
        已收录 <span className="text-forest">{coveredLetters}</span>/26 个首字母 · 共{" "}
        <span className="text-ink">{totalWords}</span> 词
      </p>
      <div className="grid grid-cols-7 gap-1">
        {coverage.map((item) => {
          const level =
            item.count <= 0
              ? 0
              : max <= 1
                ? 4
                : Math.min(4, Math.max(1, Math.ceil((item.count / max) * 4)));
          return (
            <div
              key={item.letter}
              title={`${item.letter}：${item.count} 词`}
              className={`flex aspect-square min-w-0 flex-col items-center justify-center rounded-[3px] border ${ALPHABET_LEVEL_CLASS[level]}`}
            >
              <span className="font-display text-[0.875rem] font-semibold leading-none">
                {item.letter}
              </span>
              <span className="mt-0.5 text-[0.75rem] leading-none tabular-nums">
                {item.count > 0 ? item.count : "—"}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
