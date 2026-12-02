'use client';

// Adapted from ReUI commit 067aa0dc7f8bbfec1cd76fc5ad31f842be5f569a,
// registry/bases/radix/ui/chart.tsx. Copyright (c) 2025 Keenthemes Inc.
// Full MIT license: third-party/reui/LICENSE.
import type { ComponentProps, CSSProperties } from 'react';
import { ResponsiveContainer } from 'recharts';

const initialDimension = { width: 320, height: 224 };

export function ChartContainer({
  colors,
  children,
  ...props
}: Omit<ComponentProps<'div'>, 'children' | 'style'> & {
  colors: Readonly<Record<string, string>>;
  children: ComponentProps<typeof ResponsiveContainer>['children'];
}) {
  const style = Object.fromEntries(
    Object.entries(colors).map(([key, color]) => ['--color-' + key, color]),
  ) as CSSProperties;

  return (
    <div data-slot="chart" style={style} {...props}>
      <ResponsiveContainer initialDimension={initialDimension}>
        {children}
      </ResponsiveContainer>
    </div>
  );
}
