import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/ui/Icon";

interface EmptyStateProps {
  title: string;
  description?: string;
  action?: ReactNode;
  icon?: IconName;
}

/** 空态：纸面上的一枚书签，而不是 Emoji。 */
export function EmptyState({ title, description, action, icon = "bookmark" }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-line bg-card text-forest shadow-paper">
        <Icon name={icon} size={24} />
      </div>
      <h3 className="font-display text-lg font-semibold text-ink mb-1.5">{title}</h3>
      {description && (
        <p className="max-w-xs text-sm leading-relaxed text-ink-soft mb-4">{description}</p>
      )}
      {action}
    </div>
  );
}
