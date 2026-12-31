"use client";

import { useOptimistic, useTransition } from "react";
import { Star } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { setWatched } from "./actions";

/** Star toggle: full button on the profile page, icon only in the Members list. */
export function WatchButton({ memberId, watched, compact = false }: { memberId: string; watched: boolean; compact?: boolean }) {
  const [pending, start] = useTransition();
  const [on, setOn] = useOptimistic(watched);

  function toggle(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    start(async () => {
      setOn(!on);
      const r = await setWatched(memberId, !on);
      if (!r.ok) toast.error(r.error);
      else if (!compact) toast.success(!on ? "Đã đánh dấu theo dõi — sẽ hiện đầu danh sách Members" : "Đã bỏ theo dõi");
    });
  }

  const icon = <Star className={cn("size-4", on ? "fill-amber-400 text-amber-400" : "text-muted-foreground")} />;
  if (compact) {
    return (
      <button
        type="button"
        onClick={toggle}
        disabled={pending}
        title={on ? "Bỏ theo dõi" : "Đánh dấu theo dõi"}
        aria-label={on ? "Bỏ theo dõi" : "Đánh dấu theo dõi"}
        className="rounded p-1 hover:bg-muted disabled:opacity-50"
      >
        {icon}
      </button>
    );
  }
  return (
    <Button variant={on ? "secondary" : "outline"} onClick={toggle} disabled={pending}>
      {icon}
      {on ? "Đang theo dõi" : "Đánh dấu theo dõi"}
    </Button>
  );
}
