import * as Dropdown from "@radix-ui/react-dropdown-menu"
import * as SelectPrimitive from "@radix-ui/react-select"
import * as TabsPrimitive from "@radix-ui/react-tabs"
import * as AccordionPrimitive from "@radix-ui/react-accordion"
import * as SwitchPrimitive from "@radix-ui/react-switch"
import * as TooltipPrimitive from "@radix-ui/react-tooltip"
import { Check, ChevronDown } from "lucide-react"
import * as React from "react"
import { AgentAvatar } from "@/components/agent-avatar"
import { cn } from "@/lib/utils"

interface MenuGuard {
  open: boolean
  setOpen: (open: boolean) => void
  triggerRef: React.RefObject<HTMLElement | null>
  contentRef: React.RefObject<HTMLElement | null>
  blockUntil: React.MutableRefObject<number>
}

const DropdownGuardContext = React.createContext<MenuGuard | null>(null)

function blockFollowingClick() {
  const block = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
    document.removeEventListener("pointerup", block, true)
    document.removeEventListener("click", block, true)
  }
  document.addEventListener("pointerup", block, true)
  document.addEventListener("click", block, true)
}

function useOutsideClose(guard: MenuGuard) {
  const { open, setOpen, triggerRef, contentRef, blockUntil } = guard
  React.useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (triggerRef.current?.contains(target) || contentRef.current?.contains(target)) return
      event.preventDefault()
      event.stopPropagation()
      blockUntil.current = Date.now() + 450
      blockFollowingClick()
      setOpen(false)
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    return () => document.removeEventListener("pointerdown", onPointerDown, true)
  }, [open, setOpen, triggerRef, contentRef, blockUntil])
}

export function DropdownMenu({ modal = false, open: openProp, onOpenChange, ...props }: React.ComponentProps<typeof Dropdown.Root>) {
  const [uncontrolled, setUncontrolled] = React.useState(false)
  const open = openProp ?? uncontrolled
  const setOpen = React.useCallback(
    (next: boolean) => {
      onOpenChange?.(next)
      if (openProp === undefined) setUncontrolled(next)
    },
    [onOpenChange, openProp],
  )
  const triggerRef = React.useRef<HTMLElement | null>(null)
  const contentRef = React.useRef<HTMLElement | null>(null)
  const blockUntil = React.useRef(0)
  const guard = React.useMemo<MenuGuard>(() => ({ open, setOpen, triggerRef, contentRef, blockUntil }), [open, setOpen])
  useOutsideClose(guard)
  return (
    <DropdownGuardContext.Provider value={guard}>
      <Dropdown.Root modal={modal} open={open} onOpenChange={setOpen} {...props} />
    </DropdownGuardContext.Provider>
  )
}

export const DropdownMenuTrigger = React.forwardRef<HTMLButtonElement, React.ComponentProps<typeof Dropdown.Trigger>>(function DropdownMenuTrigger(props, forwardedRef) {
  const guard = React.useContext(DropdownGuardContext)
  return (
    <Dropdown.Trigger
      {...props}
      ref={(node) => {
        if (guard) guard.triggerRef.current = node
        if (typeof forwardedRef === "function") forwardedRef(node)
        else if (forwardedRef) forwardedRef.current = node
      }}
      onPointerDown={(event) => {
        props.onPointerDown?.(event)
        if (event.defaultPrevented || !guard) return
        if (Date.now() < guard.blockUntil.current || guard.open) {
          event.preventDefault()
          event.stopPropagation()
          if (guard.open) {
            guard.blockUntil.current = Date.now() + 450
            guard.setOpen(false)
          }
        }
      }}
    />
  )
})
DropdownMenuTrigger.displayName = "DropdownMenuTrigger"

export function DropdownMenuContent({ className, ...props }: React.ComponentProps<typeof Dropdown.Content>) {
  const guard = React.useContext(DropdownGuardContext)
  return (
    <Dropdown.Portal>
      <Dropdown.Content
        sideOffset={6}
        className={cn("z-50 min-w-48 overflow-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md", className)}
        {...props}
        ref={(node) => {
          if (guard) guard.contentRef.current = node
        }}
      />
    </Dropdown.Portal>
  )
}

export function DropdownMenuItem({ className, ...props }: React.ComponentProps<typeof Dropdown.Item>) {
  return <Dropdown.Item className={cn("flex min-h-11 cursor-pointer items-center rounded-sm px-3 text-sm outline-none select-none data-[highlighted]:bg-accent", className)} {...props} />
}

export const TooltipProvider = TooltipPrimitive.Provider

export function Tooltip({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content sideOffset={6} className="z-50 rounded-md bg-foreground px-2 py-1 text-xs text-background">
          {label}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}

export const Tabs = TabsPrimitive.Root

export function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List className={cn("grid h-11 w-full grid-cols-2 rounded-md bg-muted p-1 text-sm", className)} {...props} />
}

export function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn("inline-flex h-full items-center justify-center rounded-sm px-3 font-medium text-muted-foreground data-[state=active]:bg-background data-[state=active]:text-foreground", className)}
      {...props}
    />
  )
}

export const Accordion = AccordionPrimitive.Root

export function AccordionItem({ className, ...props }: React.ComponentProps<typeof AccordionPrimitive.Item>) {
  return <AccordionPrimitive.Item className={cn("border-b", className)} {...props} />
}

export function AccordionTrigger({ className, children, ...props }: React.ComponentProps<typeof AccordionPrimitive.Trigger>) {
  return (
    <AccordionPrimitive.Header>
      <AccordionPrimitive.Trigger className={cn("group flex min-h-11 w-full items-center justify-between gap-3 py-3 text-left text-sm font-medium", className)} {...props}>
        {children}
        <ChevronDown className="size-4 shrink-0 transition-transform group-data-[state=open]:rotate-180" />
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  )
}

export function AccordionContent({ className, ...props }: React.ComponentProps<typeof AccordionPrimitive.Content>) {
  return <AccordionPrimitive.Content className={cn("pb-3 text-sm text-muted-foreground", className)} {...props} />
}

export const Switch = React.forwardRef<HTMLButtonElement, React.ComponentProps<typeof SwitchPrimitive.Root>>(({ className, ...props }, ref) => (
  <SwitchPrimitive.Root
    ref={ref}
    className={cn("inline-flex h-6 w-11 shrink-0 items-center rounded-full border bg-muted data-[state=checked]:bg-primary", className)}
    {...props}
  >
    <SwitchPrimitive.Thumb className="block size-5 translate-x-0.5 rounded-full bg-background transition-transform data-[state=checked]:translate-x-5" />
  </SwitchPrimitive.Root>
))
Switch.displayName = "Switch"

export interface SelectOption {
  value: string
  label: string
  group?: string
  avatar?: { name: string; url?: string | null; seed?: string }
}

function SelectOverflowBar({
  viewportRef,
  active,
}: {
  viewportRef: React.RefObject<HTMLDivElement | null>
  active: boolean
}) {
  const [thumb, setThumb] = React.useState({ top: 0, height: 28 })
  const update = React.useCallback(() => {
    const el = viewportRef.current
    if (!el) return
    const track = el.clientHeight
    const height = Math.max(28, Math.round(track * (el.clientHeight / Math.max(el.scrollHeight, 1))))
    const maxTop = Math.max(0, track - height)
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight)
    setThumb({ top: Math.round((el.scrollTop / maxScroll) * maxTop), height })
  }, [viewportRef])
  React.useLayoutEffect(() => {
    if (!active) return
    const el = viewportRef.current
    if (!el) return
    update()
    el.addEventListener("scroll", update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => {
      el.removeEventListener("scroll", update)
      observer.disconnect()
    }
  }, [active, update, viewportRef])
  if (!active) return null
  return (
    <div className="pointer-events-none absolute inset-y-1 right-1 w-2 rounded-full bg-muted" aria-hidden data-select-scrollbar="">
      <div className="absolute inset-x-0 rounded-full bg-muted-foreground/75" style={{ top: thumb.top, height: thumb.height }} />
    </div>
  )
}

export function Select({
  value,
  onValueChange,
  options,
  placeholder = "Choose",
  id,
  disabled,
}: {
  value: string
  onValueChange: (value: string) => void
  options: SelectOption[]
  placeholder?: string
  id?: string
  disabled?: boolean
}) {
  const [open, setOpen] = React.useState(false)
  const triggerRef = React.useRef<HTMLElement | null>(null)
  const contentRef = React.useRef<HTMLElement | null>(null)
  const viewportRef = React.useRef<HTMLDivElement | null>(null)
  const blockUntil = React.useRef(0)
  const guard = React.useMemo<MenuGuard>(() => ({ open, setOpen, triggerRef, contentRef, blockUntil }), [open])
  const [overflowing, setOverflowing] = React.useState(false)
  useOutsideClose(guard)
  const updateOverflow = React.useCallback(() => {
    const el = viewportRef.current
    setOverflowing(Boolean(el && el.scrollHeight > el.clientHeight + 2))
  }, [])
  const attachViewport = React.useCallback((node: HTMLDivElement | null) => {
    viewportRef.current = node
    if (node) updateOverflow()
  }, [updateOverflow])
  React.useLayoutEffect(() => {
    if (!open) {
      setOverflowing(false)
      return
    }
    const el = viewportRef.current
    if (!el) return
    updateOverflow()
    const frame = requestAnimationFrame(updateOverflow)
    const observer = new ResizeObserver(updateOverflow)
    observer.observe(el)
    for (const child of el.children) observer.observe(child)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [open, options.length, updateOverflow])
  const groups = new Map<string, SelectOption[]>()
  for (const option of options) {
    const key = option.group ?? ""
    groups.set(key, [...(groups.get(key) ?? []), option])
  }
  const selected = options.find((option) => option.value === value)
  const showAvatars = options.some((option) => option.avatar)
  return (
    <SelectPrimitive.Root
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      open={open}
      onOpenChange={(next) => {
        if (next && Date.now() < blockUntil.current) return
        setOpen(next)
      }}
    >
      <SelectPrimitive.Trigger
        id={id}
        ref={(node) => {
          triggerRef.current = node
        }}
        className="flex h-11 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-left text-base md:text-sm"
        onPointerDown={(event) => {
          if (event.button !== 0) return
          if (Date.now() < blockUntil.current || open) {
            event.preventDefault()
            event.stopPropagation()
            if (open) {
              blockUntil.current = Date.now() + 450
              setOpen(false)
            }
          }
        }}
        onClick={(event) => {
          if (Date.now() < blockUntil.current) {
            event.preventDefault()
            event.stopPropagation()
          }
        }}
      >
          <span className="flex min-w-0 flex-1 items-center gap-2 truncate">
          {selected?.avatar ? <AgentAvatar name={selected.avatar.name} avatarUrl={selected.avatar.url} seed={selected.avatar.seed} size="sm" /> : null}
          <SelectPrimitive.Value placeholder={placeholder} />
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          ref={(node) => {
            contentRef.current = node
          }}
          position="popper"
          sideOffset={4}
          collisionPadding={8}
          className="relative z-50 flex max-h-[min(20rem,70vh)] w-[var(--radix-select-trigger-width)] max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-md border bg-popover p-1 shadow-md"
        >
          <div className="relative min-h-0 flex-1 overflow-hidden">
            <SelectPrimitive.Viewport ref={attachViewport} className={cn("select-options-list max-h-[min(19.5rem,calc(70vh-0.5rem))]", overflowing && "pr-3")}>
              {[...groups.entries()].map(([group, items]) => (
                <SelectPrimitive.Group key={group || "default"}>
                  {group ? <SelectPrimitive.Label className="px-3 py-1 text-xs text-muted-foreground">{group}</SelectPrimitive.Label> : null}
                  {items.map((option) => (
                    <SelectPrimitive.Item key={option.value} value={option.value} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-3 text-sm outline-none data-[highlighted]:bg-accent">
                      {option.avatar ? <AgentAvatar name={option.avatar.name} avatarUrl={option.avatar.url} seed={option.avatar.seed} size="sm" /> : showAvatars ? <span className="size-5 shrink-0" /> : null}
                      <SelectPrimitive.ItemText className="min-w-0 flex-1 whitespace-normal text-left">{option.label}</SelectPrimitive.ItemText>
                      <SelectPrimitive.ItemIndicator className="ml-auto">
                        <Check className="size-4" />
                      </SelectPrimitive.ItemIndicator>
                    </SelectPrimitive.Item>
                  ))}
                </SelectPrimitive.Group>
              ))}
            </SelectPrimitive.Viewport>
            <SelectOverflowBar viewportRef={viewportRef} active={overflowing} />
          </div>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}
