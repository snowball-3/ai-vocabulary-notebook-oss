interface LoadingStateProps {
  message?: string;
}

/** 加载态：墨绿色描边转圈 + 手写感提示。 */
export function LoadingState({ message = "加载中..." }: LoadingStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
      <div className="mb-4 h-8 w-8 animate-spin rounded-full border-2 border-line-strong border-t-forest" />
      <p className="text-sm tracking-wide text-ink-faint">{message}</p>
    </div>
  );
}
