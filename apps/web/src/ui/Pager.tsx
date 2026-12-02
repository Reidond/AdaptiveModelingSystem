import {
  Pagination,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationList,
  PaginationNext,
  PaginationPrevious,
} from "@ui-sdk/react/pagination";
import { useI18n } from "../i18n/index.tsx";

const BTN =
  "grid h-9 min-w-9 cursor-pointer place-items-center rounded-lg px-2.5 text-sm font-medium text-muted transition-colors hover:bg-sunken hover:text-fg data-current:bg-accent data-current:text-accent-fg data-disabled:cursor-not-allowed data-disabled:opacity-40 data-disabled:hover:bg-transparent";

/** Numbered pagination (1-based). */
export function Pager({
  page,
  pageCount,
  onPageChange,
  disabled,
}: {
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  return (
    <Pagination
      aria-label={t("common.pageNav")}
      page={page}
      pageCount={pageCount}
      onPageChange={(p) => onPageChange(p)}
      {...(disabled ? { disabled } : {})}
    >
      <PaginationList className="m-0 flex list-none flex-wrap items-center gap-1 p-0">
        {({ items }) => (
          <>
            <PaginationItem>
              <PaginationPrevious className={BTN}>{t("common.prev")}</PaginationPrevious>
            </PaginationItem>
            {items.map((item) => (
              <PaginationItem key={item}>
                {typeof item === "number" ? (
                  <PaginationLink page={item} className={BTN} />
                ) : (
                  <PaginationEllipsis className="px-1 text-muted" />
                )}
              </PaginationItem>
            ))}
            <PaginationItem>
              <PaginationNext className={BTN}>{t("common.next")}</PaginationNext>
            </PaginationItem>
          </>
        )}
      </PaginationList>
    </Pagination>
  );
}
