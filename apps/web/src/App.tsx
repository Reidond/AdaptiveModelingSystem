import { Navigate, Route, Routes } from "react-router";
import { Layout } from "./components/Layout.tsx";
import { About } from "./pages/About.tsx";
import { Dashboard } from "./pages/Dashboard.tsx";
import { DebugRun } from "./pages/DebugRun.tsx";
import { NewTask } from "./pages/NewTask.tsx";
import { ExperimentsPage, KnowledgeBasePage, MlRlPage } from "./pages/PlaceholderPage.tsx";

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="new" element={<NewTask />} />
        <Route path="experiments" element={<ExperimentsPage />} />
        <Route path="knowledge-base" element={<KnowledgeBasePage />} />
        <Route path="ml-rl" element={<MlRlPage />} />
        <Route path="about" element={<About />} />
        <Route path="debug/run" element={<DebugRun />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
