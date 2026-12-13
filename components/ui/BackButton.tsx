"use client";

import { useRouter } from "next/navigation";
import { Icon } from "@/components/ui/Icon";

interface BackButtonProps {
  /** 没有可回退的历史时去哪（默认首页） */
  fallbackHref?: string;
  className?: string;
  iconSize?: number;
  label?: string;
}

/**
 * 页头返回：优先使用浏览器/应用历史回退（例如词云 → 词条 → 返回统计页），
 * 没有历史时回退到 fallbackHref，避免"点返回却离开应用"。
 */
export function BackButton({
  fallbackHref = "/",
  className = "btn-ghost flex-shrink-0 px-1.5 text-ink-soft",
  iconSize = 19,
  label = "返回上一页",
}: BackButtonProps) {
  const router = useRouter();

  function handleBack() {
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
      return;
    }
    router.push(fallbackHref);
  }

  return (
    <button
      type="button"
      onClick={handleBack}
      aria-label={label}
      title={label}
      className={className}
    >
      <Icon name="arrow-left" size={iconSize} />
    </button>
  );
}
