import Link from "next/link";
import { ChevronLeft, ChevronRight, Trophy } from "lucide-react";
import { PageHeader } from "@/components/app/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { db } from "@/lib/server/supabase";
import { fetchAll } from "@/lib/server/fetch-all";
import { getSettings } from "@/lib/server/settings";
import {
  currentRaceWeek,
  weekContribution,
  type ContributionPoint,
} from "@/lib/engine/race";
import { WEEK_MS } from "@/lib/engine/week";
import { fmtDateTime, fmtNum } from "@/lib/format";
import { cn } from "@/lib/utils";
import { levenshtein } from "@/lib/engine/parse";

function nowMs() {
  return Date.now();
}

export const metadata = { title: "Kết quả tuần · Crew Manager" };

interface Row {
  id: string;
  username: string;
  display_name: string | null;
  role: string | null;
  left: boolean;
  km: number | null;
  donate: number | null;
  donateApprox: boolean;
  lastAt: string | null;
  pass: number;
  fail: number;
}

function hoursLabel(ms: number) {
  const h = ms / 3600_000;
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} phút`;
  if (h < 48) return `${fmtNum(h, h < 10 ? 1 : 0)} giờ`;
  return `${fmtNum(h / 24, 1)} ngày`;
}

export default async function WeeklyPage({
  searchParams,
}: {
  searchParams: Promise<{ week?: string }>;
}) {
  const sp = await searchParams;
  const [members, values, settings, lastReset, firstSnap] = await Promise.all([
    fetchAll<{
      id: string;
      username: string;
      display_name: string | null;
      role: string | null;
      left_at: string | null;
    }>(
      (a, b) =>
        db()
          .from("members")
          .select("id, username, display_name, role, left_at")
          .order("username")
          .range(a, b),
      "Load members",
    ),
    fetchAll<{
      member_id: string;
      weekly_km: number | null;
      donated: number | null;
      snapshots: { captured_at: string; donate_type: string };
    }>(
      (a, b) =>
        db()
          .from("snapshot_entries")
          .select(
            "member_id, weekly_km, donated, snapshots!inner(captured_at, donate_type)",
          )
          .eq("verified", true)
          .order("id")
          .range(a, b),
      "Load values",
    ),
    getSettings(),
    db()
      .from("snapshots")
      .select("next_reset_at")
      .not("next_reset_at", "is", null)
      .order("captured_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    db()
      .from("snapshots")
      .select("captured_at")
      .order("captured_at")
      .limit(1)
      .maybeSingle(),
  ]);

  // ---- which race week: 1 = the week that just ended (default), 0 = the running week, 2 = two weeks ago … ----
  const now = nowMs();
  const thisWeek = currentRaceWeek(
    now,
    (lastReset.data?.next_reset_at as string | undefined) ?? null,
    settings,
  );
  const firstMs = firstSnap.data?.captured_at
    ? new Date(firstSnap.data.captured_at as string).getTime()
    : now;
  const maxBack = Math.max(0, Math.ceil((thisWeek.start - firstMs) / WEEK_MS));
  const back = Math.min(
    maxBack,
    Math.max(0, sp.week === undefined ? 1 : Math.floor(Number(sp.week) || 0)),
  );
  const week = {
    start: thisWeek.start - back * WEEK_MS,
    end: thisWeek.end - back * WEEK_MS,
  };
  const running = back === 0;
  const startIso = new Date(week.start).toISOString();
  const endIso = new Date(week.end).toISOString();

  // ---- the last value each member reached in that week (weekly KM counter right before the reset) ----
  const pointsBy = new Map<string, ContributionPoint[]>();
  for (const v of values) {
    if (new Date(v.snapshots.captured_at).getTime() >= week.end) continue;
    const list = pointsBy.get(v.member_id) ?? [];
    list.push({
      captured_at: v.snapshots.captured_at,
      weekly_km: v.weekly_km === null ? null : Number(v.weekly_km),
      donated: v.donated === null ? null : Number(v.donated),
      donate_type:
        v.snapshots.donate_type === "weekly" ? "weekly" : "cumulative",
    });
    pointsBy.set(v.member_id, list);
  }

  // ---- days passed / failed in that week (a day belongs to the week in which it ends) ----
  const dayResults = await fetchAll<{ member_id: string; status: string }>(
    (a, b) =>
      db()
        .from("evaluation_results")
        .select(
          "member_id, status, evaluations!inner(superseded, period_kind, is_final, period_end)",
        )
        .eq("evaluations.superseded", false)
        .eq("evaluations.period_kind", "daily")
        .eq("evaluations.is_final", true)
        .gt("evaluations.period_end", startIso)
        .lte("evaluations.period_end", endIso)
        .order("id")
        .range(a, b),
    "Load daily results",
  );
  const days = new Map<string, { pass: number; fail: number }>();
  for (const d of dayResults) {
    const cur = days.get(d.member_id) ?? { pass: 0, fail: 0 };
    if (d.status === "PASS" || d.status === "EXEMPT") cur.pass++;
    if (d.status === "FAIL" || d.status === "WARNING") cur.fail++;
    days.set(d.member_id, cur);
  }

  const rows: Row[] = [];
  for (const m of members) {
    const pts = pointsBy.get(m.id);
    if (!pts?.length) continue;
    const c = weekContribution(pts, week.start);
    if (c.newWeekNoData) continue; // no screenshot of this member inside that week
    rows.push({
      id: m.id,
      username: m.username,
      display_name: m.display_name,
      role: m.role,
      left: !!m.left_at && new Date(m.left_at).getTime() < week.end,
      km: c.km,
      donate: c.donate,
      donateApprox: c.donateApprox || c.donateSinceFirst,
      lastAt: c.lastAt,
      pass: days.get(m.id)?.pass ?? 0,
      fail: days.get(m.id)?.fail ?? 0,
    });
  }
  // Who was in the crew when the week ended = who is on the last screenshot of the week (every screenshot set is the
  // full member list). Someone missing from it left during the week — even if they re-joined later (left_at is then
  // cleared, so it cannot be used for past weeks).
  const finalAt = rows.reduce<string | null>(
    (x, r) => (r.lastAt && (!x || r.lastAt > x) ? r.lastAt : x),
    null,
  );
  for (const r of rows) r.left = r.lastAt !== finalAt;
  const byKm = (a: Row, b: Row) =>
    (b.km ?? -1) - (a.km ?? -1) || a.username.localeCompare(b.username);
  // members still in the crew when the week ended are ranked; those who left during the week are listed apart.
  // A "left" record whose username or display name is a near-copy (≤ 2 typos) of a member listed later is an old OCR
  // misreading of that member (e.g. RoidAldevaro → RoiddAldevaro): hide it.
  const ranked = rows.filter((r) => !r.left).sort(byKm);
  const norm = (s: string | null) =>
    (s ?? "").replace(/\s+/g, "").toLowerCase();
  const near = (a: string, b: string) =>
    a.length >= 5 && b.length >= 5 && levenshtein(a, b) <= 2;
  const sameAs = (r: Row, o: Row) =>
    near(norm(r.username), norm(o.username)) ||
    (!!norm(r.display_name) &&
      near(norm(r.display_name), norm(o.display_name)));
  const leftAll = rows.filter((r) => r.left);
  const leftRows = leftAll
    .filter(
      (r) =>
        !ranked.some((o) => sameAs(r, o)) &&
        !leftAll.some(
          (o) => o !== r && (o.lastAt ?? "") > (r.lastAt ?? "") && sameAs(r, o),
        ),
    )
    .sort(byKm);
  const counted = [...ranked, ...leftRows];

  const totalKm = counted.reduce((n, r) => n + (r.km ?? 0), 0);
  const totalDonate = counted.reduce((n, r) => n + (r.donate ?? 0), 0);
  const lastShot = ranked.reduce<string | null>(
    (x, r) => (r.lastAt && (!x || r.lastAt > x) ? r.lastAt : x),
    null,
  );
  const gapMs = lastShot ? week.end - new Date(lastShot).getTime() : null;
  const label = running
    ? "Tuần đang chạy (tạm tính)"
    : back === 1
      ? "Tuần vừa rồi"
      : `${back} tuần trước`;

  return (
    <>
      <PageHeader
        title="Kết quả tuần"
        description="Mỗi người chạy được bao nhiêu KM trong một tuần đua — lấy số “This week” ở ảnh cuối cùng trước khi reset."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/weekly?week=${back + 1}`}
              aria-disabled={back >= maxBack}
              className={cn(
                buttonVariants({ variant: "outline", size: "icon" }),
                back >= maxBack && "pointer-events-none opacity-40",
              )}
              title="Tuần trước"
            >
              <ChevronLeft />
            </Link>
            <div className="rounded-lg border bg-card px-3 py-2 text-xs">
              <div className="text-muted-foreground">{label}</div>
              <div className="font-medium">
                {fmtDateTime(startIso)} → {fmtDateTime(endIso)}
              </div>
            </div>
            <Link
              href={`/weekly?week=${back - 1}`}
              aria-disabled={running}
              className={cn(
                buttonVariants({ variant: "outline", size: "icon" }),
                running && "pointer-events-none opacity-40",
              )}
              title="Tuần sau"
            >
              <ChevronRight />
            </Link>
          </div>
        }
      />

      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Card className="p-4">
          <div className="text-xs text-muted-foreground">Tổng KM cả crew</div>
          <div className="mt-1 text-xl font-semibold tabular-nums">
            {fmtNum(totalKm)}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-muted-foreground">
            Số người có dữ liệu
          </div>
          <div className="mt-1 text-xl font-semibold tabular-nums">
            {ranked.length}
            {leftRows.length ? (
              <span className="ml-1 text-sm font-normal text-muted-foreground">
                + {leftRows.length} đã rời
              </span>
            ) : null}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-muted-foreground">
            Trung bình / người
          </div>
          <div className="mt-1 text-xl font-semibold tabular-nums">
            {counted.length ? fmtNum(totalKm / counted.length) : "—"}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-muted-foreground">
            Tổng donate trong tuần
          </div>
          <div className="mt-1 text-xl font-semibold tabular-nums">
            {fmtNum(totalDonate)}
          </div>
        </Card>
      </div>

      {lastShot && (
        <p
          className={cn(
            "mb-3 text-sm",
            !running && gapMs !== null && gapMs > 3 * 3600_000
              ? "text-amber-600 dark:text-amber-400"
              : "text-muted-foreground",
          )}
        >
          Ảnh cuối của tuần chụp lúc <b>{fmtDateTime(lastShot)}</b>
          {running
            ? ` — tuần chưa kết thúc, số liệu còn tăng (reset lúc ${fmtDateTime(endIso)}).`
            : gapMs !== null && gapMs > 3 * 3600_000
              ? ` — sớm hơn giờ reset ${hoursLabel(gapMs)}, KM chạy trong khoảng đó không được tính. Lần sau nên chụp ngay trước khi reset.`
              : ` — ${hoursLabel(gapMs ?? 0)} trước khi reset.`}
        </p>
      )}

      <WeekTable
        rows={ranked}
        rank
        empty="Không có ảnh nào được chụp trong tuần này."
      />
      {leftRows.length > 0 && (
        <>
          <h2 className="mt-6 mb-2 text-sm font-semibold text-muted-foreground">
            Rời crew trong tuần (không có trong ảnh cuối tuần) — KM tới lần chụp
            cuối cùng còn trong crew
          </h2>
          <WeekTable rows={leftRows} empty="" />
        </>
      )}
    </>
  );
}

function WeekTable({
  rows,
  rank = false,
  empty,
}: {
  rows: Row[];
  rank?: boolean;
  empty: string;
}) {
  return (
    <Card className="overflow-hidden p-0">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="w-14 px-4 py-2.5 text-left font-medium">#</th>
              <th className="px-4 py-2.5 text-left font-medium">Thành viên</th>
              <th className="px-4 py-2.5 text-right font-medium">KM cả tuần</th>
              <th className="px-4 py-2.5 text-right font-medium">
                Donate trong tuần
              </th>
              <th className="px-4 py-2.5 text-right font-medium">
                Ngày đạt / trượt
              </th>
              <th className="px-4 py-2.5 text-right font-medium">Ảnh cuối</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && empty && (
              <tr>
                <td
                  colSpan={6}
                  className="px-4 py-10 text-center text-muted-foreground"
                >
                  {empty}
                </td>
              </tr>
            )}
            {rows.map((r, i) => (
              <tr key={r.id} className={cn("border-t", r.left && "opacity-60")}>
                <td className="px-4 py-2.5 tabular-nums">
                  {rank && i < 3 && (r.km ?? 0) > 0 ? (
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 font-semibold",
                        ["text-amber-500", "text-slate-400", "text-orange-700"][
                          i
                        ],
                      )}
                    >
                      <Trophy className="size-3.5" />
                      {i + 1}
                    </span>
                  ) : (
                    i + 1
                  )}
                </td>
                <td className="px-4 py-2.5">
                  <Link
                    href={`/members/${encodeURIComponent(r.username)}`}
                    className="font-medium hover:underline"
                  >
                    {r.display_name || r.username}
                  </Link>
                  <div className="text-xs text-muted-foreground">
                    @{r.username}
                    {r.role ? ` · ${r.role}` : ""}
                    {r.left ? " · không có trong ảnh cuối tuần" : ""}
                  </div>
                </td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                  {r.km === null ? "Chưa rõ" : fmtNum(r.km)}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {r.donate === null
                    ? "—"
                    : `${r.donateApprox ? "≈ " : ""}${fmtNum(r.donate)}`}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  <span className="text-emerald-600 dark:text-emerald-400">
                    {r.pass}
                  </span>
                  {" / "}
                  <span
                    className={r.fail ? "text-red-600 dark:text-red-400" : ""}
                  >
                    {r.fail}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-right text-xs text-muted-foreground">
                  {fmtDateTime(r.lastAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
