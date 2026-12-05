/*
 * Photos for Proton
 * Copyright (C) 2026 Akoos <https://akoos.eu>
 *
 * Source:  https://github.com/gitakoos/photos-desktop
 * Website: https://www.photosforproton.eu
 *
 * This file is part of Photos for Proton.
 *
 * Photos for Proton is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3 as
 * published by the Free Software Foundation.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { useThumbnails } from "../hooks/useThumbnails";
import {
  bucketByDay,
  dayKey,
  monthCells,
  monthKeyOf,
  monthTotals,
  monthsWithPhotos,
  stepMonth,
  weekStart,
  yearSpan,
  type DayBucket,
} from "../lib/calendarDays";
import {
  canStepMonth,
  indexOfMonth,
  monthIndexAt,
  monthOffsets,
  monthsInView,
  scrollMonths,
  weekRows,
  type CalendarLayout,
  type CalendarMonth,
  type MonthMetrics,
} from "../lib/calendarScroll";
import { backToTopShown, monthYearOf, PILL_READ_LINE } from "../lib/scrollPills";
import { locale } from "../lib/format";
import { useLang, useT, useTn } from "../lib/i18n";
import { CalendarViewIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ViewAgendaIcon } from "./icons";
import { MonthPill, ScrollTopPill, usePillLinger } from "./ScrollPills";
import "../styles/Calendar.css";

export type { CalendarMonth } from "../lib/calendarScroll";

/** A date in the reader's locale, for a day's page title and a cell's label. */
export function dayTitle(year: number, month: number, day: number): string {
  return new Date(year, month, day).toLocaleDateString(locale, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

const monthName = (m: number, style: "long" | "short") =>
  new Date(2000, m, 1).toLocaleDateString(locale, { month: style });

/** The newest photo of each day of a month that holds any. */
function monthCovers(days: Map<string, DayBucket>, year: number, month: number): string[] {
  const out: string[] = [];
  for (let d = 1; d <= 31; d++) {
    const b = days.get(`${monthKeyOf(year, month)}-${String(d).padStart(2, "0")}`);
    if (b) out.push(b.cover);
  }
  return out;
}

function useWeekdays(first: number): string[] {
  const { lang } = useLang();
  return useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) =>
        // 2024-01-01 is a Monday; `first` is 1 for Monday.
        new Date(2024, 0, 1 + ((first - 1 + i) % 7)).toLocaleDateString(locale, { weekday: "short" }),
      ),
    [first, lang],
  );
}

/** A month's summary line: its photos and days, or that it has none. */
function useMonthSummary(): (totals: { photos: number; days: number }) => string {
  const t = useT();
  const tn = useTn();
  return (totals) =>
    totals.photos > 0
      ? `${tn("common.photoCount", totals.photos)}, ${tn("calendar.dayCount", totals.days)}`
      : t("calendar.noneThisMonth");
}

/** The weekday row and the days of one month, each day with photos showing its newest one. */
function MonthGrid({
  year,
  month,
  days,
  first,
  today,
  covers,
  onOpenDay,
  gridRef,
}: {
  year: number;
  month: number;
  days: Map<string, DayBucket>;
  first: number;
  today: string;
  covers: Record<string, string | null>;
  onOpenDay: (title: string, uids: string[]) => void;
  gridRef?: Ref<HTMLDivElement>;
}) {
  const tn = useTn();
  const weekdays = useWeekdays(first);
  const cells = useMemo(() => monthCells(year, month, first), [year, month, first]);
  return (
    <>
      <div className="cal-wd" aria-hidden>
        {weekdays.map((w, i) => (
          <div key={i}>{w}</div>
        ))}
      </div>
      <div className="cal-days" ref={gridRef}>
        {cells.map((d, i) => {
          if (d === null) return <div key={`b${i}`} />;
          const key = `${monthKeyOf(year, month)}-${String(d).padStart(2, "0")}`;
          const bucket = days.get(key);
          const future = key > today;
          const cls = `cal-d${bucket ? " has" : ""}${key === today ? " today" : ""}${future ? " future" : ""}`;
          const inner = (
            <>
              <div className="cal-dn">
                <b>{d}</b>
                {bucket && <em>{bucket.uids.length}</em>}
              </div>
              <div className="cal-th">
                {bucket && covers[bucket.cover] ? <img src={covers[bucket.cover]!} alt="" draggable={false} /> : null}
              </div>
            </>
          );
          if (!bucket) return <div key={key} className={cls}>{inner}</div>;
          const title = dayTitle(year, month, d);
          return (
            <button
              key={key}
              className={cls}
              aria-label={`${title}, ${tn("common.photoCount", bucket.uids.length)}`}
              onClick={() => onOpenDay(title, bucket.uids)}
            >
              {inner}
            </button>
          );
        })}
      </div>
    </>
  );
}

/** The switch in the page header between a month at a time and every month in one scroll. */
export function CalendarLayoutSwitch({
  layout,
  onLayout,
}: {
  layout: CalendarLayout;
  onLayout: (layout: CalendarLayout) => void;
}) {
  const t = useT();
  return (
    <div className="cal-seg" role="group">
      <button
        className={layout === "month" ? "on" : ""}
        aria-pressed={layout === "month"}
        title={t("calendar.layoutMonth")}
        aria-label={t("calendar.layoutMonth")}
        onClick={() => onLayout("month")}
      >
        <CalendarViewIcon size={16} />
      </button>
      <button
        className={layout === "scroll" ? "on" : ""}
        aria-pressed={layout === "scroll"}
        title={t("calendar.layoutScroll")}
        aria-label={t("calendar.layoutScroll")}
        onClick={() => onLayout("scroll")}
      >
        <ViewAgendaIcon size={16} />
      </button>
    </div>
  );
}

/**
 * The Calendar: a day that holds photos shows its newest one and how many there are, today is
 * marked, and a day opens as the timeline narrowed to it. `layout` shows a month at a time or
 * every month in one scroll, this month at the top.
 */
export function CalendarView({
  items,
  layout,
  month,
  onMonth,
  onOpenDay,
}: {
  /** The photos the timeline shows, newest first, hidden ones left out. */
  items: { uid: string; captureTime: number }[];
  layout: CalendarLayout;
  /** The month looked at, or null for the default: the newest month with photos, or this month in the scroll. */
  month: CalendarMonth | null;
  onMonth: (month: CalendarMonth) => void;
  onOpenDay: (title: string, uids: string[]) => void;
}) {
  const t = useT();
  const days = useMemo(() => bucketByDay(items), [items]);
  const years = useMemo(() => yearSpan(days), [days]);
  if (items.length === 0) {
    return (
      <div className="g-empty">
        <p className="g-empty-title">{t("calendar.empty")}</p>
      </div>
    );
  }
  return layout === "scroll" ? (
    <ScrollCalendar days={days} oldestYear={years ? years[0] : null} month={month} onMonth={onMonth} onOpenDay={onOpenDay} />
  ) : (
    <MonthPager items={items} days={days} years={years} month={month} onMonth={onMonth} onOpenDay={onOpenDay} />
  );
}

/** A month at a time, stepped with the arrows, Page Up and Page Down; the title jumps to any month that holds photos. */
function MonthPager({
  items,
  days,
  years,
  month,
  onMonth,
  onOpenDay,
}: {
  items: { uid: string; captureTime: number }[];
  days: Map<string, DayBucket>;
  years: [number, number] | null;
  month: CalendarMonth | null;
  onMonth: (month: CalendarMonth) => void;
  onOpenDay: (title: string, uids: string[]) => void;
}) {
  const t = useT();
  const summary = useMonthSummary();
  const withPhotos = useMemo(() => monthsWithPhotos(days), [days]);
  const now = new Date();
  const today = dayKey(now.getTime());
  const shown = useMemo<CalendarMonth>(() => {
    if (month) return month;
    const newest = items[0] ? new Date(items[0].captureTime) : now;
    return { year: newest.getFullYear(), month: newest.getMonth() };
    // `now` only matters while the list is empty, and the month then is this one either way.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, items]);

  // The month shown by default becomes the one looked at, so the scroll opens on it too.
  useEffect(() => {
    if (!month) onMonth(shown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { lang } = useLang();
  const first = useMemo(() => weekStart(locale), [lang]);
  const totals = monthTotals(days, shown.year, shown.month);
  const covers = useThumbnails(useMemo(() => monthCovers(days, shown.year, shown.month), [days, shown]));

  const [jumpOpen, setJumpOpen] = useState(false);
  const [jumpYear, setJumpYear] = useState(shown.year);
  const jumpRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!jumpOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!jumpRef.current?.contains(e.target as Node)) setJumpOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setJumpOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [jumpOpen]);

  const nowMonth = { year: now.getFullYear(), month: now.getMonth() };
  const canPrev = canStepMonth(shown, -1, nowMonth, years ? years[0] : null);
  const canNext = canStepMonth(shown, 1, nowMonth, years ? years[0] : null);
  const step = (by: number) => {
    if (canStepMonth(shown, by, nowMonth, years ? years[0] : null)) onMonth(stepMonth(shown.year, shown.month, by));
  };
  const yearList = useMemo(() => {
    if (!years) return [now.getFullYear()];
    const out: number[] = [];
    for (let y = years[1]; y >= years[0]; y--) out.push(y);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [years]);

  const atToday = shown.year === now.getFullYear() && shown.month === now.getMonth();

  return (
    <div
      className="cal"
      onKeyDown={(e) => {
        if (e.target instanceof HTMLInputElement) return;
        if (e.key === "PageUp") {
          e.preventDefault();
          step(-1);
        } else if (e.key === "PageDown") {
          e.preventDefault();
          step(1);
        }
      }}
    >
      <div className="cal-bar">
        <button className="cal-nav" disabled={!canPrev} onClick={() => step(-1)} title={t("calendar.prev")} aria-label={t("calendar.prev")}>
          <ChevronLeftIcon size={18} />
        </button>
        <div className="cal-titlewrap" ref={jumpRef}>
          <button
            className="cal-title"
            aria-haspopup="dialog"
            aria-expanded={jumpOpen}
            title={t("calendar.jump")}
            onClick={() => {
              setJumpYear(shown.year);
              setJumpOpen((o) => !o);
            }}
          >
            <span>
              {monthYearOf(shown.year, shown.month)}
            </span>
            <ChevronDownIcon size={16} />
          </button>
          {jumpOpen && (
            <div className="cal-jump" role="dialog" aria-label={t("calendar.jump")}>
              <div className="cal-yrs">
                {yearList.map((y) => (
                  <button key={y} className={`cal-chip${y === jumpYear ? " on" : ""}`} onClick={() => setJumpYear(y)}>
                    {y}
                  </button>
                ))}
              </div>
              <div className="cal-mons">
                {Array.from({ length: 12 }, (_, m) => {
                  const has = withPhotos.has(monthKeyOf(jumpYear, m));
                  return (
                    <button
                      key={m}
                      className={`cal-chip${jumpYear === shown.year && m === shown.month ? " on" : ""}`}
                      disabled={!has}
                      onClick={() => {
                        onMonth({ year: jumpYear, month: m });
                        setJumpOpen(false);
                      }}
                    >
                      {monthName(m, "short")}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        <button className="cal-nav" disabled={!canNext} onClick={() => step(1)} title={t("calendar.next")} aria-label={t("calendar.next")}>
          <ChevronRightIcon size={18} />
        </button>
        <button className="cal-today" disabled={atToday} onClick={() => onMonth({ year: now.getFullYear(), month: now.getMonth() })}>
          {t("calendar.today")}
        </button>
        <span className="cal-sum">{summary(totals)}</span>
      </div>
      <MonthGrid
        year={shown.year}
        month={shown.month}
        days={days}
        first={first}
        today={today}
        covers={covers}
        onOpenDay={onOpenDay}
      />
    </div>
  );
}

/** The element that scrolls `el`: the page's own scroll area. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === "auto" || o === "scroll") return p;
  }
  return null;
}
/** Months drawn above and below the view. */
const OVERSCAN = 2;

/**
 * Every month in one scroll, this month at the top and nothing after it. Only the months near
 * the view are drawn and fetch their photos; the rest hold their measured height, so a library
 * of many years stays light and any month can be opened at once.
 */
function ScrollCalendar({
  days,
  oldestYear,
  month,
  onMonth,
  onOpenDay,
}: {
  days: Map<string, DayBucket>;
  oldestYear: number | null;
  month: CalendarMonth | null;
  onMonth: (month: CalendarMonth) => void;
  onOpenDay: (title: string, uids: string[]) => void;
}) {
  const [thisMonth] = useState<CalendarMonth>(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() };
  });
  const today = dayKey(Date.now());
  const { lang } = useLang();
  const first = useMemo(() => weekStart(locale), [lang]);
  const months = useMemo(() => scrollMonths(thisMonth, oldestYear), [thisMonth, oldestYear]);
  const rows = useMemo(() => months.map((m) => weekRows(m.year, m.month, first)), [months, first]);
  const [metrics, setMetrics] = useState<MonthMetrics | null>(null);
  const offsets = useMemo(() => (metrics ? monthOffsets(rows, metrics) : null), [rows, metrics]);
  const [range, setRange] = useState<[number, number]>([0, 0]);

  const listRef = useRef<HTMLDivElement>(null);
  const firstBlockRef = useRef<HTMLElement>(null);
  const firstGridRef = useRef<HTMLDivElement>(null);
  const topIdx = useRef(month ? indexOfMonth(months, month) : 0);
  const [openedOn] = useState(month);
  const placed = useRef(false);
  const within = useRef(0);
  const onMonthRef = useRef(onMonth);
  onMonthRef.current = onMonth;
  const scrollerRef = useRef<HTMLElement | null>(null);
  const [pillIdx, setPillIdx] = useState(topIdx.current);
  const [pillOn, pillScrolled] = usePillLinger();
  const [toTop, setToTop] = useState(false);

  // The first month is always drawn and sets the height of every other: the heading and the
  // weekday row stay the same, and a week row is as tall in every month.
  useLayoutEffect(() => {
    const block = firstBlockRef.current;
    const grid = firstGridRef.current;
    if (!block || !grid) return;
    const measure = () => {
      const gridH = grid.getBoundingClientRect().height;
      const gap = parseFloat(getComputedStyle(grid).rowGap) || 0;
      const blockH = block.getBoundingClientRect().height;
      if (gridH <= 0) return;
      const next = { head: blockH - gridH, pitch: (gridH + gap) / rows[0], gap };
      setMetrics((prev) =>
        prev && Math.abs(prev.head - next.head) < 0.5 && Math.abs(prev.pitch - next.pitch) < 0.5 ? prev : next,
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(grid);
    return () => ro.disconnect();
  }, [rows]);

  useLayoutEffect(() => {
    const list = listRef.current;
    const scroller = list && scrollParent(list);
    if (!list || !scroller || !offsets) return;
    scrollerRef.current = scroller;
    const base = () => list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    // Placing the list moves it without the reader scrolling, so that move does not show the month pill.
    let placing = false;
    const place = (top: number) => {
      if (Math.abs(scroller.scrollTop - top) < 1) return;
      placing = true;
      scroller.scrollTop = top;
    };
    const update = () => {
      const y = scroller.scrollTop - base();
      const next = monthsInView(offsets, y, y + scroller.clientHeight, OVERSCAN);
      setRange((prev) => (prev[0] === next[0] && prev[1] === next[1] ? prev : next));
      const at = monthIndexAt(offsets, y + PILL_READ_LINE);
      setPillIdx(at);
      setToTop(backToTopShown(y, scroller.clientHeight));
      within.current = (y - offsets[at]) / (offsets[at + 1] - offsets[at]);
      if (at !== topIdx.current) {
        topIdx.current = at;
        onMonthRef.current(months[at]);
      }
    };
    // Opening puts the month looked at at the top; a new width keeps it where it was.
    const at = topIdx.current;
    if (!placed.current) {
      place(at > 0 ? base() + offsets[at] : 0);
      // The default month, or one clamped to the list, becomes the one looked at.
      const m = months[at];
      if (!openedOn || openedOn.year !== m.year || openedOn.month !== m.month) onMonthRef.current(m);
    } else place(base() + offsets[at] + within.current * (offsets[at + 1] - offsets[at]));
    placed.current = true;
    update();
    let frame = 0;
    const onScroll = () => {
      if (placing) placing = false;
      else pillScrolled();
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [offsets, months, openedOn, pillScrolled]);

  const pillMonth = months[Math.min(pillIdx, months.length - 1)];
  const shownIdx: number[] = [];
  if (offsets) for (let i = Math.max(1, range[0]); i <= range[1]; i++) shownIdx.push(i);

  return (
    <div className="cal cal-scroll">
      <MonthPill label={monthYearOf(pillMonth.year, pillMonth.month)} on={pillOn} />
      <div className="cal-months" ref={listRef} style={offsets ? { height: offsets[offsets.length - 1] } : undefined}>
        <ScrollMonth
          m={months[0]}
          days={days}
          first={first}
          today={today}
          onOpenDay={onOpenDay}
          blockRef={firstBlockRef}
          gridRef={firstGridRef}
        />
        {offsets &&
          shownIdx.map((i) => (
            <ScrollMonth key={`${months[i].year}-${months[i].month}`} m={months[i]} top={offsets[i]} days={days} first={first} today={today} onOpenDay={onOpenDay} />
          ))}
      </div>
      <ScrollTopPill on={toTop} scroller={() => scrollerRef.current} />
    </div>
  );
}

function ScrollMonth({
  m,
  top,
  days,
  first,
  today,
  onOpenDay,
  blockRef,
  gridRef,
}: {
  m: CalendarMonth;
  /** Where the month sits in the list; the first month is laid out in place. */
  top?: number;
  days: Map<string, DayBucket>;
  first: number;
  today: string;
  onOpenDay: (title: string, uids: string[]) => void;
  blockRef?: Ref<HTMLElement>;
  gridRef?: Ref<HTMLDivElement>;
}) {
  const summary = useMonthSummary();
  const covers = useThumbnails(useMemo(() => monthCovers(days, m.year, m.month), [days, m]));
  return (
    <section className="cal-month" ref={blockRef} style={top === undefined ? undefined : { position: "absolute", top }}>
      <div className="cal-mhead">
        <h2 className="cal-mtitle">
          {monthYearOf(m.year, m.month)}
        </h2>
        <span className="cal-sum">{summary(monthTotals(days, m.year, m.month))}</span>
      </div>
      <MonthGrid year={m.year} month={m.month} days={days} first={first} today={today} covers={covers} onOpenDay={onOpenDay} gridRef={gridRef} />
    </section>
  );
}
