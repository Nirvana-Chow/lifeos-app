'use client';

// Adapted from ReUI commit 067aa0dc7f8bbfec1cd76fc5ad31f842be5f569a,
// registry-reui/bases/radix/components/chart/c-chart-20.tsx.
// Copyright (c) 2025 Keenthemes Inc. Full MIT license: third-party/reui/LICENSE.
import { Label, Legend, Pie, PieChart, Tooltip } from 'recharts';
import type { taskStats } from './projection';
import { ChartContainer } from '../ui-review/reui/chart';

const colors = {
  open: 'var(--primary)',
  done: 'var(--muted-foreground)',
  cancelled: 'var(--danger)',
};

export function RecordStatusChart({
  stats,
  className,
}: {
  stats: ReturnType<typeof taskStats>;
  className?: string;
}) {
  if (!stats.total) return null;

  const data = [
    { name: '已完成', count: stats.done, fill: 'var(--color-done)' },
    { name: '未完成', count: stats.open, fill: 'var(--color-open)' },
    { name: '已取消', count: stats.cancelled, fill: 'var(--color-cancelled)' },
  ];

  return (
    <ChartContainer
      aria-label="待办状态统计"
      role="group"
      colors={colors}
      className={className}
    >
      <PieChart accessibilityLayer>
        <Tooltip
          contentStyle={{
            background: 'var(--card)',
            borderColor: 'var(--border)',
            color: 'var(--foreground)',
            borderRadius: 'var(--lo-radius-surface)',
          }}
          itemStyle={{ color: 'var(--foreground)' }}
        />
        <Legend iconType="circle" iconSize={8} formatter={value => (
          <span style={{color:'var(--foreground)'}}>{value}</span>
        )}/>
        <Pie
          data={data}
          dataKey="count"
          nameKey="name"
          innerRadius="54%"
          outerRadius="78%"
          cornerRadius={4}
          paddingAngle={2}
          stroke="var(--card)"
          isAnimationActive={false}
        >
          <Label content={({ viewBox }) => {
            if (!viewBox || !('cx' in viewBox) || !('cy' in viewBox)) return null;
            return (
              <text
                x={viewBox.cx}
                y={viewBox.cy}
                textAnchor="middle"
                dominantBaseline="middle"
                fill="var(--foreground)"
                className="text-xl font-semibold tabular-nums"
              >
                <tspan x={viewBox.cx} y={(viewBox.cy ?? 0) - 8}>
                  {Math.round(stats.done / stats.total * 100)}%
                </tspan>
                <tspan x={viewBox.cx} y={(viewBox.cy ?? 0) + 12} fill="var(--muted-foreground)" className="text-xs">
                  已完成
                </tspan>
              </text>
            );
          }}/>
        </Pie>
      </PieChart>
    </ChartContainer>
  );
}
