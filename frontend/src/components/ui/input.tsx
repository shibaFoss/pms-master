import { forwardRef } from "react"
import { Search } from "lucide-react"
import { cn } from "../../lib/utils"
import type { InputHTMLAttributes, SelectHTMLAttributes, TextareaHTMLAttributes } from "react"

/** The one look for every form control (UI system: docs/ui-system.md).
 *  Sizes: sm (dense grids), md (default forms), lg (desk dialogs on
 *  tablets, the old BookingDialog inputCls look). */

export type ControlSize = "sm" | "md" | "lg"

const sizeCls: Record<ControlSize, string> = {
  sm: "px-2.5 py-1.5 text-sm",
  md: "px-3 py-2 text-sm",
  lg: "px-3.5 py-2.5 text-base",
}

function controlCls(size: ControlSize, error?: boolean, fluid?: boolean) {
  return cn(
    fluid ? "min-w-0" : "w-full min-w-0",
    "rounded-lg border bg-white text-ink placeholder:text-zinc-400",
    "focus:outline-2 focus:outline-offset-0 disabled:opacity-50",
    error
      ? "border-danger focus:border-danger focus:outline-danger"
      : "border-zinc-300 focus:border-brand-600 focus:outline-brand-600",
    sizeCls[size],
  )
}

/** Class string for custom controls that wrap a native input/select
 *  (TimeSelect, CountInput): same look without the element primitive. */
export function controlClass(density: ControlSize = "md", error?: boolean, fluid?: boolean) {
  return controlCls(density, error, fluid)
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & {
  density?: ControlSize; error?: boolean; fluid?: boolean
}>(function Input({ className, density = "md", error, fluid, ...props }, ref) {
  return <input ref={ref} className={cn(controlCls(density, error, fluid), className)} {...props} />
})

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement> & {
  density?: ControlSize; error?: boolean; fluid?: boolean
}>(function Select({ className, density = "md", error, fluid, ...props }, ref) {
  return <select ref={ref} className={cn(controlCls(density, error, fluid), className)} {...props} />
})

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & {
  density?: ControlSize; error?: boolean; fluid?: boolean
}>(function Textarea({ className, density = "md", error, fluid, ...props }, ref) {
  return (
    <textarea
      ref={ref}
      className={cn(controlCls(density, error, fluid), "resize-y", className)}
      {...props}
    />
  )
})

/** Search box with the loupe inside, sized like Input. */
export function SearchInput(props: InputHTMLAttributes<HTMLInputElement> & {
  density?: ControlSize; error?: boolean
}) {
  const { className, density = "md", error, ...rest } = props
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-zinc-400" aria-hidden />
      <Input {...rest} density={density} error={error} className={cn("ps-9", className)} />
    </div>
  )
}
