import { NavLink } from "react-router";
import type { DictKey } from "../i18n/dict.ts";
import { useI18n } from "../i18n/index.tsx";
import { useTheme } from "../theme.tsx";
import { Logo } from "./Logo.tsx";
import { StatusPopover } from "./StatusPopover.tsx";

const NAV: { to: string; key: DictKey; end?: boolean }[] = [
  { to: "/", key: "nav.dashboard", end: true },
  { to: "/new", key: "nav.newTask" },
  { to: "/experiments", key: "nav.experiments" },
  { to: "/knowledge-base", key: "nav.knowledgeBase" },
  { to: "/ml-rl", key: "nav.mlRl" },
  { to: "/about", key: "nav.about" },
];

function LangToggle() {
  const { lang, setLang, t } = useI18n();
  const options = [
    { id: "uk", label: t("lang.ukShort"), name: t("lang.uk") },
    { id: "en", label: t("lang.enShort"), name: t("lang.en") },
  ] as const;
  return (
    <fieldset className="m-0 flex items-center gap-0 rounded-[10px] border-0 bg-surface p-[3px] shadow-card">
      <legend className="sr-only">{t("lang.label")}</legend>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          lang={o.id}
          aria-pressed={lang === o.id}
          // WCAG 2.5.3 (label in name): the accessible name starts with the visible text ("UA", "EN").
          aria-label={`${o.label} — ${o.name}`}
          title={o.name}
          onClick={() => setLang(o.id)}
          className={`min-h-8 min-w-10 cursor-pointer rounded-[7px] px-2.5 py-1.5 text-xs font-semibold tracking-wide transition-[background-color,color,scale] duration-150 active:scale-[0.96] ${
            lang === o.id ? "bg-accent text-accent-fg" : "text-muted hover:bg-sunken hover:text-fg"
          }`}
        >
          {o.label}
        </button>
      ))}
    </fieldset>
  );
}

const ICON =
  "absolute size-[18px] transition-[opacity,scale,filter] duration-300 [transition-timing-function:cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none";
const ICON_ON = "scale-100 opacity-100 blur-0";
const ICON_OFF = "scale-[0.25] opacity-0 blur-[4px]";

function ThemeToggle() {
  const { theme, toggle } = useTheme();
  const { t } = useI18n();
  const label = theme === "dark" ? t("theme.toLight") : t("theme.toDark");
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={label}
      title={label}
      className="relative grid size-9 cursor-pointer place-items-center rounded-[10px] bg-surface text-muted shadow-card transition-[background-color,color,box-shadow,scale] duration-150 hover:bg-sunken hover:text-fg hover:shadow-card-hover active:scale-[0.96]"
    >
      {/* Both icons stay in the DOM and cross-fade (opacity, scale 0.25 → 1, blur 4px → 0). */}
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className={`${ICON} ${theme === "dark" ? ICON_ON : ICON_OFF}`}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </svg>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className={`${ICON} ${theme === "dark" ? ICON_OFF : ICON_ON}`}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
      </svg>
    </button>
  );
}

export function Header() {
  const { t } = useI18n();
  return (
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-3 sm:px-6">
        <NavLink to="/" className="group flex min-w-0 items-center gap-2.5 no-underline">
          {/* The mark's frame sits 2px inside its box: -ml-0.5 puts the frame's edge on the page's left edge. */}
          <Logo className="-ml-0.5 size-9 shrink-0" />
          <span className="min-w-0 text-[15px] font-semibold leading-snug text-fg sm:text-base">
            {t("app.name")}
          </span>
        </NavLink>
        <div className="flex items-center gap-2">
          <LangToggle />
          <StatusPopover />
          <ThemeToggle />
        </div>
      </div>
      <nav aria-label={t("a11y.mainNav")} className="border-t border-line">
        <ul className="mx-auto m-0 flex max-w-6xl list-none gap-1 overflow-x-auto px-3 py-1.5 sm:px-5">
          {NAV.map((item) => (
            <li key={item.to} className="shrink-0">
              <NavLink
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `block rounded-md px-3 py-2 text-sm font-medium no-underline transition-colors ${
                    isActive
                      ? "bg-accent-soft text-accent"
                      : "text-muted hover:bg-sunken hover:text-fg"
                  }`
                }
              >
                {t(item.key)}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </header>
  );
}
