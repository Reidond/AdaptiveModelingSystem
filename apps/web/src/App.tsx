import { type ComponentType, lazy } from "react";
import { Navigate, Route, Routes } from "react-router";
import { Layout } from "./components/Layout.tsx";
import { type DictModule, loadDicts } from "./i18n/dict.ts";

/**
 * Every page is its own chunk, loaded together with the dictionary modules it uses (`dicts`): the
 * initial route only ships the shell strings. A key used from an unregistered module is logged by
 * `t` (and fails the e2e journeys), never rendered silently.
 */
function page<K extends string>(
  load: () => Promise<Record<K, ComponentType>>,
  name: K,
  dicts: readonly DictModule[] = [],
) {
  return lazy(async () => {
    const [m] = await Promise.all([load(), loadDicts(dicts)]);
    return { default: m[name] };
  });
}

const Dashboard = page(() => import("./pages/Dashboard.tsx"), "Dashboard", ["dashboard", "run"]);
const NewTask = page(() => import("./pages/NewTask.tsx"), "NewTask", [
  "newtask",
  "dashboard",
  "run",
]);
const RunPage = page(() => import("./pages/RunPage.tsx"), "RunPage", ["run", "dashboard"]);
const ExperimentsIndexPage = page(
  () => import("./pages/experiments/Index.tsx"),
  "ExperimentsIndexPage",
  ["experiments"],
);
const ExperimentPage = page(() => import("./pages/experiments/Experiment.tsx"), "ExperimentPage", [
  "experiments",
]);
const KnowledgeBasePage = page(() => import("./pages/kb/KnowledgeBase.tsx"), "KnowledgeBasePage", [
  "kb",
]);
const KbRecordPage = page(() => import("./pages/kb/Record.tsx"), "KbRecordPage", ["kb"]);
const MlRlPage = page(() => import("./pages/mlrl/MlRl.tsx"), "MlRlPage", ["mlrl"]);
const About = page(() => import("./pages/About.tsx"), "About", ["about"]);
const DebugRun = page(() => import("./pages/DebugRun.tsx"), "DebugRun");

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="new" element={<NewTask />} />
        <Route path="runs/:id" element={<RunPage />} />
        <Route path="experiments" element={<ExperimentsIndexPage />} />
        <Route path="experiments/:id" element={<ExperimentPage />} />
        <Route path="knowledge-base" element={<KnowledgeBasePage />} />
        <Route path="knowledge-base/:id" element={<KbRecordPage />} />
        <Route path="ml-rl" element={<MlRlPage />} />
        <Route path="about" element={<About />} />
        <Route path="debug/run" element={<DebugRun />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
