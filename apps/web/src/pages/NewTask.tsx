import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Card, PageHeading } from "../components/ui.tsx";
import { useI18n } from "../i18n/index.tsx";
import { ApiError, api } from "../lib/api.ts";
import { useTitle } from "./useTitle.ts";

export function NewTask() {
  const { t, lang } = useI18n();
  useTitle(t("nav.newTask"));
  const groupId = useId();
  const problems = useQuery({ queryKey: ["problems"], queryFn: api.problems });
  const [selected, setSelected] = useState("P1");
  const validate = useMutation({ mutationFn: api.validate });

  const current = problems.data?.find((p) => p.id === selected) ?? problems.data?.[0];

  return (
    <>
      <PageHeading title={t("newTask.title")} lead={t("newTask.lead")} />

      {problems.isPending && <p className="text-sm text-muted">{t("common.loading")}</p>}
      {problems.isError && (
        <p role="alert" className="text-sm text-bad">
          {t("newTask.loadError")}
        </p>
      )}

      {problems.data && current && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <Card title={t("newTask.problem")}>
            <fieldset className="m-0 grid gap-2 border-0 p-0">
              <legend className="sr-only">{t("newTask.problem")}</legend>
              {problems.data.map((p) => (
                <label
                  key={p.id}
                  htmlFor={`${groupId}-${p.id}`}
                  className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${
                    p.id === current.id
                      ? "border-accent bg-accent-soft"
                      : "border-line hover:bg-sunken"
                  }`}
                >
                  <input
                    id={`${groupId}-${p.id}`}
                    type="radio"
                    name={groupId}
                    value={p.id}
                    checked={p.id === current.id}
                    onChange={() => {
                      setSelected(p.id);
                      validate.reset();
                    }}
                    className="mt-1 accent-[var(--accent)]"
                  />
                  <span className="min-w-0">
                    <span className="font-mono text-sm font-semibold text-accent">{p.id}</span>{" "}
                    <span className="text-[15px] font-medium">{p.name[lang]}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          </Card>

          <Card title={`${current.id} — ${current.name[lang]}`}>
            <p className="mb-3 mt-0 text-sm leading-relaxed text-muted">
              {current.description[lang]}
            </p>
            <ul className="m-0 mb-4 list-none space-y-1 p-0 text-sm">
              <li>{t("newTask.dimension", { d: current.dimension })}</li>
              <li>{t("newTask.thesisRef", { ref: current.thesisRef })}</li>
              <li>{t("newTask.methods", { methods: current.methods.join(", ") })}</li>
            </ul>
            <h3 className="m-0 mb-2 text-sm font-semibold">{t("newTask.params")}</h3>
            <section
              aria-label={t("newTask.params")}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be keyboard-focusable (WCAG 2.1.1)
              tabIndex={0}
              className="max-h-64 overflow-auto rounded-lg bg-sunken p-3"
            >
              <pre className="m-0 font-mono text-xs leading-relaxed">
                {JSON.stringify(current.defaultSpec.params, null, 2)}
              </pre>
            </section>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={validate.isPending}
                onClick={() => validate.mutate(current.defaultSpec)}
                className="cursor-pointer rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-fg transition-opacity hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
              >
                {validate.isPending ? t("newTask.validating") : t("newTask.validate")}
              </button>
              <span role="status" data-testid="validate-result" className="text-sm">
                {validate.isSuccess && <span className="text-ok">{t("newTask.valid")}</span>}
                {validate.isError && (
                  <span className="text-bad">
                    {t("newTask.invalid")}{" "}
                    {validate.error instanceof ApiError ? validate.error.message : ""}
                  </span>
                )}
              </span>
            </div>
            <p className="mb-0 mt-4 text-xs text-muted">{t("newTask.runDisabled")}</p>
          </Card>
        </div>
      )}
    </>
  );
}
