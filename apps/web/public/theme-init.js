// Applies the persisted language / theme before first paint (no flash). A separate same-origin file, not an
// inline <script>, so the Content-Security-Policy can forbid inline script (see worker/lib/security-headers.ts).
(() => {
  try {
    const lang = localStorage.getItem("ams.lang");
    document.documentElement.lang = lang === "en" ? "en" : "uk";
    // Localised <title> before first paint (no flash of the other language).
    document.title =
      lang === "en"
        ? "AMS — Intelligent Adaptive Numerical Modeling System"
        : "AMS — Інтелектуальна система адаптивного чисельного моделювання";
    const theme = localStorage.getItem("ams.theme");
    const dark = theme ? theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.classList.toggle("dark", dark);
  } catch {
    /* storage unavailable: fall back to defaults */
  }
})();
