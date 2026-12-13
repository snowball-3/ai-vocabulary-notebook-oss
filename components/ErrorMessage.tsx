import { Icon } from "@/components/ui/Icon";

interface ErrorMessageProps {
  message: string;
  onRetry?: () => void;
}

/** 错误条：陶土红（clay）语义色，不喧宾夺主。 */
export function ErrorMessage({ message, onRetry }: ErrorMessageProps) {
  return (
    <div className="rounded-xl border border-clay/30 bg-clay-soft p-4 text-sm text-clay">
      <div className="flex items-start gap-2">
        <span className="mt-0.5 flex-shrink-0">
          <Icon name="x" size={15} />
        </span>
        <div className="min-w-0">
          <p className="font-medium mb-0.5">出错了</p>
          <p className="break-words text-clay/90">{message}</p>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-clay underline underline-offset-2"
            >
              重试
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
