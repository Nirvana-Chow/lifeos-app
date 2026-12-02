# xunji-log source reuse

Upstream: [imklayhu/xunji-log](https://github.com/imklayhu/xunji-log), fixed commit `267c02e96f7b18fcaf14d742f54253f55cb42dd8`, MIT, Copyright (c)2026 xunji-log contributors. The complete original license is retained in [LICENSE](LICENSE). Exact upstream URLs, source paths and SHA-256 values are recorded in [provenance.json](provenance.json).

The unmodified `web/src/pages/Calendar.tsx` and `web/src/components/Chart.tsx` are preserved under `source/` as reviewable source snapshots. Runtime derivatives live under `src/personal-health/xunji-log/`; source snapshots are not compiled or served as another application.

`calendar.tsx` adapts the upstream Calendar's date ranges, metric controls, daily grouping, record drilldown, and recent-record table. The adapter supplies validated owner health snapshots, and the existing record-ID callback opens details in LifeOS.

Necessary semantic changes: only completed activity contributes to the calendar; dates not in the snapshot are not filled with zero or described as rest; missing duration/distance remains unknown; explicit zero is retained; distances stay in their original km/mi buckets; unsupported volume/tonnage/calories/heart rate are omitted. General activity titles, including ultimate frisbee, are retained. A day containing several records offers their actual titles rather than arbitrarily selecting one. All open actions use the same existing record-id callback.

`chart.tsx` renders the calendar heatmap with native date buttons and the LifeOS theme. Dates with multiple records reveal the original titles, and closing that list returns focus to the date button. The legend distinguishes relative intensity, an unavailable metric and a date with no known activity record.

This reuse is a presentation slice. Xunji source ingestion, source coverage, complete exercise/set/food/plan semantics, owner API authorization, production integration and actual owner acceptance remain separate gates. The UI does not claim that Xunji synchronization is connected.
