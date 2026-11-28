import { Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Tooltip } from "@/components/ui/menu"

export function DeleteIconButton({ label, onClick }: { label: "Delete task" | "Delete agent"; onClick: () => void }) {
  return (
    <Tooltip label={label}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={label}
        className="size-11 shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
        onClick={onClick}
      >
        <Trash2 />
      </Button>
    </Tooltip>
  )
}
