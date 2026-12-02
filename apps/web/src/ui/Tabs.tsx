import { Tabs as SdkTabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn.ts";

export function Tabs(props: ComponentProps<typeof SdkTabs>) {
  return <SdkTabs {...props} />;
}

export function TabList({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <TabsList
      aria-label={label}
      className={cn(
        "-mb-px flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]",
        className,
      )}
    >
      {children}
    </TabsList>
  );
}

export function Tab({
  value,
  children,
  testId,
}: {
  value: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <TabsTab
      value={value}
      data-testid={testId}
      className="relative -mb-px shrink-0 cursor-pointer whitespace-nowrap rounded-t-lg border-b-2 border-transparent px-3.5 py-2.5 text-sm font-medium text-muted transition-colors duration-150 hover:text-fg data-selected:border-accent data-selected:text-accent"
    >
      {children}
    </TabsTab>
  );
}

export function TabPanel({
  value,
  children,
  className,
}: {
  value: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <TabsPanel value={value} className={cn("pt-4 outline-none focus-visible:outline-2", className)}>
      {children}
    </TabsPanel>
  );
}
