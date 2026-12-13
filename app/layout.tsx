import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ToastContainer } from "@/components/Toast";
import { SyncProvider } from "@/components/sync/SyncProvider";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";
import { ReminderScheduler } from "@/components/ReminderScheduler";
import { ThemeInit } from "@/components/ThemeInit";

export const metadata: Metadata = {
  title: "AI 生词本",
  description: "个人英语生词本 · 艾宾浩斯间隔复习",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "AI 生词本",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 3,
  userScalable: true,
  themeColor: "#1f5a4a",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" className="h-full" suppressHydrationWarning>
      <head>
        {/* 首屏前同步应用主题，避免深色模式闪白（FOUC）；ThemeInit 只负责后续系统主题变化 */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{var t=localStorage.getItem('ai-vocab-theme');var d=t==='dark'||((t==='system'||!t)&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d){document.documentElement.classList.add('dark');}}catch(e){}})();",
          }}
        />
        {/* 首屏前应用界面字号档位：用户选过优先，否则手机/iPad=大、桌面=标准 */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{var s=localStorage.getItem('ai-vocab-ui-scale');if(s!=='standard'&&s!=='large'&&s!=='xlarge'){s=window.matchMedia('(max-width: 1024px)').matches?'large':'standard';}document.documentElement.setAttribute('data-ui-scale',s);}catch(e){document.documentElement.setAttribute('data-ui-scale','standard');}})();",
          }}
        />
        <ThemeInit />
      </head>
      {/* body 上的 suppressHydrationWarning 只屏蔽「属性不一致」这一层的告警：
          有道词典/划词翻译等浏览器扩展会在 React 加载前往 body 注入自定义属性
          （例如 youdao="bind"），服务端 HTML 不可能有，属于扩展行为而非应用 bug。 */}
      <body
        className="min-h-full bg-paper text-ink antialiased"
        suppressHydrationWarning
      >
        <SyncProvider>
          <div className="max-w-lg mx-auto min-h-screen flex flex-col">
            {children}
          </div>
        </SyncProvider>
        <ToastContainer />
        <ServiceWorkerRegister />
        <ReminderScheduler />
      </body>
    </html>
  );
}
