import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router";
import { I18nProvider } from "@heroui/react";
import App from "./app/App";
import "./styles.css";
import { FeedbackProvider } from "./components/ui";
import { ThemeProvider } from "./hooks/theme";
import { getManifest } from "./data/api";
import { setSemester, type PastCourse } from "./domain/semester";

// React Aria's built-in announcements ("N results available", date/number
// formatting, collator-based filtering) default to English. HeroUI v3 needs no
// provider of its own, but it does need this one. Plan R11.
//
// `zh-TW`, NOT `zh-Hant-TW`, and this is load-bearing. React Aria ships exactly
// two Chinese bundles, keyed `zh-CN` and `zh-TW`, and resolves a locale in
// LocalizedStringDictionary by: exact key -> `<lang>-<script>` -> `<lang>` ->
// **the first key that starts with `<lang>-`** -> English. `zh-Hant-TW` misses
// the first three (there is no `zh-Hant` or `zh` bundle) and lands on that
// fourth rule, which returns `zh-CN` because it is emitted first — so every
// built-in announcement came out in Simplified Chinese. Measured on
// /onboarding: the department ComboBox announced 「有 67 个选项可用。」.
// `zh-TW` hits the exact key. Both canonicalise to the same Intl locale
// (`zh-TW`.maximize() === `zh-Hant-TW`), so number/date/collation are unchanged.
const root = ReactDOM.createRoot(document.getElementById("root")!);
async function start() {
  root.render(<p role="status">正在載入本學期課程…</p>);
  try {
    const manifest = await getManifest();
    let past: Record<string, PastCourse> = {};
    if ("history_available" in manifest && manifest.history_available) {
      const res = await fetch("/api/v1/catalog/history");
      if (res.ok) past = await res.json();
    }
    setSemester(manifest, past);
  } catch {
    root.render(<main><p role="alert">無法確認目前學期，已保留本機資料。</p><button onClick={() => void start()}>重新載入</button></main>);
    return;
  }
  root.render(
  <React.StrictMode>
    <I18nProvider locale="zh-TW">
      {/* Outside FeedbackProvider: the theme is document-level state that every
          overlay portal inherits through `data-theme` on <html>, and it must
          resolve whether or not anything below it renders. */}
      <ThemeProvider>
        <FeedbackProvider>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </FeedbackProvider>
      </ThemeProvider>
    </I18nProvider>
  </React.StrictMode>,
  );
}
void start();
