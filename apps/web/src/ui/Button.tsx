import { Button as SdkButton } from "@ui-sdk/react/button";
import type { ComponentProps } from "react";
import { Link, type LinkProps } from "react-router";
import { cn } from "./cn.ts";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md";

const BASE =
  "relative inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-2 whitespace-nowrap rounded-lg font-medium no-underline transition-[background-color,color,box-shadow,transform,opacity] duration-150 ease-out-strong active:scale-[0.96] motion-reduce:transform-none data-disabled:cursor-not-allowed data-disabled:opacity-50 data-disabled:active:scale-100 data-pending:cursor-progress";

const VARIANT: Record<ButtonVariant, string> = {
  primary:
    "bg-accent text-accent-fg shadow-[inset_0_1px_0_rgb(255_255_255/0.18)] hover:brightness-110 data-disabled:hover:brightness-100",
  secondary:
    "bg-raised text-fg shadow-card hover:bg-sunken hover:shadow-card-hover data-disabled:hover:bg-raised",
  ghost: "text-muted hover:bg-sunken hover:text-fg",
  danger:
    "bg-bad-soft text-bad shadow-[0_0_0_1px_color-mix(in_srgb,var(--bad)_40%,transparent)] hover:shadow-[0_0_0_1px_color-mix(in_srgb,var(--bad)_70%,transparent)]",
};

const SIZE: Record<ButtonSize, string> = {
  sm: "h-8 px-3 text-[13px]",
  md: "h-9 px-4 text-sm",
};

export function buttonClass(variant: ButtonVariant = "secondary", size: ButtonSize = "md"): string {
  return cn(BASE, VARIANT[variant], SIZE[size]);
}

export function Button({
  variant = "secondary",
  size = "md",
  className,
  ...props
}: ComponentProps<typeof SdkButton> & { variant?: ButtonVariant; size?: ButtonSize }) {
  return (
    <SdkButton
      type="button"
      {...props}
      className={(state) =>
        cn(
          buttonClass(variant, size),
          typeof className === "function" ? className(state) : className,
        )
      }
    />
  );
}

/** A router link that looks like a button. */
export function ButtonLink({
  variant = "secondary",
  size = "md",
  className,
  ...props
}: LinkProps & { variant?: ButtonVariant; size?: ButtonSize }) {
  return <Link {...props} className={cn(buttonClass(variant, size), className)} />;
}
