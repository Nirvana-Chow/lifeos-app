import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const nativeRequire = createRequire(import.meta.url);

function load(file: string, imports: Record<string, unknown> = {}) {
  const module = { exports: {} };
  const source = readFileSync(file, 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  new Function('require', 'module', 'exports', code)(
    (name: string) => imports[name] ?? nativeRequire(name), module, module.exports,
  );
  return module.exports;
}

const container = load('src/ui-review/reui/chart.tsx');
const { RecordStatusChart } = load('src/personal-candidate/record-status-chart.tsx', {
  '../ui-review/reui/chart': container,
}) as { RecordStatusChart: (props: {stats: {total: number; done: number; open: number; cancelled: number}}) => React.ReactNode };

test('the record chart inherits the workbench theme and keeps an accessible label', () => {
  const stats = { total: 3, done: 1, open: 1, cancelled: 1 };
  for (const theme of ['light', 'dark']) {
    const html = renderToStaticMarkup(
      createElement('main', { 'data-lifeos-theme': theme }, createElement(RecordStatusChart, { stats })),
    );
    assert.match(html, /aria-label="待办状态统计"/);
    assert.match(html, /--color-open:var\(--primary\)/);
    assert.match(html, /--color-done:var\(--muted-foreground\)/);
    assert.match(html, /--color-cancelled:var\(--danger\)/);
    assert.doesNotMatch(html, /ECharts|data-chart-theme/);
  }
});

test('the record chart does not mount a visualization for zero tasks', () => {
  const stats = { total: 0, done: 0, open: 0, cancelled: 0 };
  assert.equal(renderToStaticMarkup(createElement(RecordStatusChart, { stats })), '');
});
