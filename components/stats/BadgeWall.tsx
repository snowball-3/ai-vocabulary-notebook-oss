import type { Badge } from "@/lib/stats";
import { Icon, type IconName } from "@/components/ui/Icon";

interface BadgeWallProps {
  badges: Badge[];
}

/** 按徽章分组选一枚线性图标：收录 / 掌握 / 复习 / 坚持 */
function badgeIcon(id: string): IconName {
  if (id.startsWith("words")) return "book";
  if (id.startsWith("mastered")) return "target";
  if (id.startsWith("reviews")) return "refresh";
  return "flame";
}

/** 里程碑徽章墙：已解锁像印章/书签，未解锁是纸上的虚线格 */
export function BadgeWall({ badges }: BadgeWallProps) {
  const unlockedCount = badges.filter((badge) => badge.unlocked).length;

  return (
    <div className="space-y-2.5">
      <p className="flex items-center gap-1.5 text-[0.75rem] tabular-nums text-ink-faint">
        <Icon name="spark" size={13} className="text-amber" />
        已解锁 <span className="text-amber">{unlockedCount}</span>/{badges.length}
      </p>
      <div className="grid grid-cols-2 gap-2">
        {badges.map((badge) => {
          const percent =
            badge.target > 0
              ? Math.max(0, Math.min(100, Math.round((badge.progress / badge.target) * 100)))
              : badge.unlocked
                ? 100
                : 0;
          const icon = badgeIcon(badge.id);
          return (
            <div
              key={badge.id}
              className={`relative min-w-0 overflow-hidden rounded-paper border p-2.5 ${
                badge.unlocked
                  ? "border-amber/40 bg-amber-soft/70"
                  : "border-dashed border-line bg-card/60"
              }`}
            >
              {/* 已解锁：左侧书签条 */}
              {badge.unlocked && (
                <span className="absolute inset-y-0 left-0 w-1 bg-amber/70" aria-hidden />
              )}
              <div className="flex min-w-0 items-start gap-1.5">
                <span
                  className={`mt-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full border ${
                    badge.unlocked
                      ? "border-amber/50 bg-card text-amber"
                      : "border-line bg-paper-deep/50 text-ink-faint"
                  }`}
                >
                  <Icon name={badge.unlocked ? "check" : icon} size={13} />
                </span>
                <div className="min-w-0 flex-1">
                  <p
                    className={`truncate font-display text-[0.875rem] font-semibold ${
                      badge.unlocked ? "text-ink" : "text-ink-soft"
                    }`}
                    title={badge.title}
                  >
                    {badge.title}
                  </p>
                  <p className="mt-0.5 line-clamp-2 text-[0.75rem] leading-snug text-ink-faint">
                    {badge.description}
                  </p>
                </div>
              </div>

              {badge.unlocked ? (
                <p className="mt-1.5 text-[0.75rem] font-medium tracking-[0.14em] text-amber">
                  已解锁
                </p>
              ) : (
                <div className="mt-2 space-y-1">
                  <div className="h-1 overflow-hidden rounded-full bg-line/60">
                    <div
                      className="h-full rounded-full bg-ink-faint/60"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                  <p className="text-right text-[0.75rem] tabular-nums text-ink-faint">
                    {badge.progress}/{badge.target}
                  </p>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
