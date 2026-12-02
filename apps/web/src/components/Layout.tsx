import {
  Component,
  type ErrorInfo,
  type ReactNode,
  Suspense,
  useEffect,
  useRef,
  useState,
} from "react";
import { Outlet, useLocation } from "react-router";
import { useI18n } from "../i18n/index.tsx";
import { Button } from "../ui/Button.tsx";
import { Skeleton } from "../ui/States.tsx";
import { Toaster } from "../ui/toast.tsx";
import { Footer } from "./Footer.tsx";
import { Header } from "./Header.tsx";

/** Skeleton shown while a route chunk loads: same rhythm as a page (heading + cards), so nothing jumps. */
export function PageSkeleton() {
  const { t } = useI18n();
  return (
    <div role="status" aria-label={t("a11y.loading")} className="space-y-6">
      <div className="space-y-3">
        <Skeleton className="h-8 w-64 max-w-full" />
        <Skeleton className="h-4 w-full max-w-xl" />
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <Skeleton className="h-52" />
        <Skeleton className="h-52" />
        <Skeleton className="h-52" />
      </div>
      <Skeleton className="h-72" />
    </div>
  );
}

function Crash({ onReset }: { onReset: () => void }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="rounded-xl border border-bad/30 bg-bad-soft p-5">
      <p className="m-0 font-semibold text-bad">{t("common.error")}</p>
      <p className="mt-1 mb-3 text-sm text-muted">{t("common.loadError")}</p>
      <Button onClick={onReset}>{t("common.retry")}</Button>
    </div>
  );
}

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("page crashed", error, info.componentStack);
  }
  override render() {
    return this.state.failed ? (
      <Crash onReset={() => this.setState({ failed: false })} />
    ) : (
      this.props.children
    );
  }
}

export function Layout() {
  const { t } = useI18n();
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  const previousPath = useRef(pathname);

  // After a client-side route change move focus to the page (keyboard / screen-reader users).
  // Not on first load: focus must start at the top so the skip link is the first Tab stop.
  // The first render is not animated (no delay before first content); later route changes fade in.
  const [animate, setAnimate] = useState(false);
  useEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    setAnimate(true);
    main.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-accent focus:px-4 focus:py-2 focus:text-accent-fg"
      >
        {t("a11y.skip")}
      </a>
      <Header />
      <main
        id="main"
        ref={main}
        tabIndex={-1}
        className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 outline-none sm:px-6"
      >
        <Boundary key={pathname}>
          <Suspense fallback={<PageSkeleton />}>
            <div className={animate ? "ams-enter" : undefined}>
              <Outlet />
            </div>
          </Suspense>
        </Boundary>
      </main>
      <Footer />
      <Toaster />
    </div>
  );
}
