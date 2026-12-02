import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the verified private layout owns a single assistant and exposes the same launcher in each workspace header', () => {
  assert.match(source('app/personal/layout.tsx'), /<PersistentPersonalWorkspace ownerId=\{principal.userId\}/);
  assert.match(source('src/personal-candidate/persistent-workspace.tsx'), /<WebAssistant key=\{ownerId\} ownerId=\{ownerId\}/);
  for (const header of ['src/ui-review/workspace.tsx', 'src/workbench/shell.tsx']) {
    assert.match(source(header), /<WebAssistantHeaderButton\s*\/>/);
  }
  assert.match(source('src/web-assistant/web-assistant.tsx'), /<AssistantButton position="floating"\s*\/>/);
});
