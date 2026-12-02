import { useI18n } from "../../i18n/index.tsx";
import { Card } from "../../ui/Page.tsx";
import { EmptyState } from "../../ui/States.tsx";

/**
 * Fig. 4.6 — how the local step Δx changes during integration. The P3 solver does record the series
 * (`nodes(t)`, `dx(x) at T`), but no API endpoint returns them (`/api/experiments/t4.3` carries the
 * table only), so there is nothing real to plot here yet: an honest empty state instead of a mock-up.
 */
export function RlDynamics() {
  const { t } = useI18n();
  return (
    <div id="rl-dynamics" className="scroll-mt-28">
      <Card title={t("mlrl.rl.title")} subtitle={t("mlrl.rl.subtitle")} testId="rl-dynamics-card">
        <EmptyState title={t("mlrl.rl.empty.title")} className="py-8">
          <p className="m-0">{t("mlrl.rl.empty.body")}</p>
          <p className="mt-2 mb-0">
            <code className="font-mono text-xs">ams solve P3 --variant adaptive</code>
          </p>
        </EmptyState>
      </Card>
    </div>
  );
}
