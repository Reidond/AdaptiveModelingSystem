import { Tabs as SdkTabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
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
        "relative flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]",
        className,
      )}
    >
      {children}
      {/* The underline slides between tabs (position/width from the SDK's --active-tab-* variables). */}
      <TabsIndicator className="pointer-events-none absolute bottom-0 left-(--active-tab-left) h-0.5 w-(--active-tab-width) rounded-full bg-accent transition-[left,width] duration-200 ease-out-strong not-data-visible:hidden data-[activation-direction=none]:transition-none motion-reduce:transition-none" />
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
      className="relative shrink-0 cursor-pointer whitespace-nowrap rounded-t-lg px-3.5 py-2.5 text-sm font-medium text-muted transition-colors duration-150 hover:text-fg data-selected:text-accent"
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
