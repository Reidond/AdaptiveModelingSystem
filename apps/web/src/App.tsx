import { type ComponentType, lazy } from "react";
import { Navigate, Route, Routes } from "react-router";
import { Layout } from "./components/Layout.tsx";

/** Every page is its own chunk: the initial route only ships the shell. */
function page<K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) {
  return lazy(() => load().then((m) => ({ default: m[name] })));
}

const Dashboard = page(() => import("./pages/Dashboard.tsx"), "Dashboard");
const NewTask = page(() => import("./pages/NewTask.tsx"), "NewTask");
const RunPage = page(() => import("./pages/RunPage.tsx"), "RunPage");
const ExperimentsIndexPage = page(
  () => import("./pages/experiments/Index.tsx"),
  "ExperimentsIndexPage",
);
const ExperimentPage = page(() => import("./pages/experiments/Experiment.tsx"), "ExperimentPage");
const KnowledgeBasePage = page(() => import("./pages/kb/KnowledgeBase.tsx"), "KnowledgeBasePage");
const KbRecordPage = page(() => import("./pages/kb/Record.tsx"), "KbRecordPage");
const MlRlPage = page(() => import("./pages/mlrl/MlRl.tsx"), "MlRlPage");
const About = page(() => import("./pages/About.tsx"), "About");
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
