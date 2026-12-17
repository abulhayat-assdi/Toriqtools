import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import * as React from 'react';

const nativeRequire = createRequire(import.meta.url);
const testDir = path.dirname(fileURLToPath(import.meta.url));

// Load the real components with a small hook harness; no browser or database writes.
function harness(products) {
  const modules = new Map();
  const effects = [];
  const state = [];
  const react = {
    ...React,
    useState(initial) {
      const index = state.length;
      state.push(initial);
      return [initial, value => { state[index] = value; }];
    },
    useEffect(effect) { effects.push(effect); },
    useMemo(factory) { return factory(); },
  };
  function load(filename) {
    if (modules.has(filename)) return modules.get(filename);
    const output = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    const compiledModule = { exports: {} };
    modules.set(filename, compiledModule.exports);
    vm.runInNewContext(output, {
      module: compiledModule, exports: compiledModule.exports,
      require(id) {
        if (id === 'react') return react;
        if (id.startsWith('@/')) return load(path.resolve(testDir, '../src', id.slice(2) + '.ts'));
        return nativeRequire(id);
      },
      fetch: async url => {
        assert.equal(url, '/api/admin/products');
        return { json: async () => ({ data: products }) };
      },
    }, { filename });
    return compiledModule.exports;
  }
  const tools = load(path.resolve(testDir, '../src/app/admin/(dashboard)/orders/order-tools.tsx'));
  return {
    tools,
    async catalog() {
      tools.useCatalog();
      effects[0]();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(state[1], false);
      return state[0];
    },
  };
}

function findElement(node, predicate) {
  if (!node || typeof node !== 'object') return undefined;
  if (predicate(node)) return node;
  for (const child of [node.props?.children].flat(Infinity)) {
    const match = findElement(child, predicate);
    if (match) return match;
  }
}

const product = (price, sizes) => ({
  id: 'cable', name: 'Cable Puller', price, sizes,
  media_urls: [], colors: [], is_available: true,
});

for (const [label, raw] of [
  ['explicit size prices', product('650', [
    { size: '5 MITER', available: true, price: '650' },
    { size: '10 MITER', available: true, price: '950' },
  ])],
  ['legacy price lists', product('650 / 950', ['5 MITER', '10 MITER'])],
]) {
  test(`${label}: catalog → selection → totals`, async () => {
    const { tools, catalog } = harness([raw]);
    const [p] = await catalog();
    let line = tools.lineFromProduct(p);
    assert.equal(line.price, 650);
    const render = () => tools.LineEditor({
      line, product: p, onChange: patch => { line = { ...line, ...patch }; },
      onRemove() {}, canRemove: true,
    });
    findElement(render(), el => el.type === 'select').props.onChange({ target: { value: '10 MITER' } });
    assert.equal(line.size, '10 MITER');
    assert.equal(line.price, 950);
    findElement(render(), el => el.props?.['aria-label'] === 'Increase').props.onClick();
    assert.equal(tools.linesSubtotal([line]), 1900);
    assert.equal(tools.linesSubtotal([line]) + 120 - 50, 1970);
    findElement(render(), el => el.type === 'select').props.onChange({ target: { value: '5 MITER' } });
    assert.equal(line.price, 650);
  });
}

test('first available size uses its own price; empty overrides fall back to base', async () => {
  const { tools, catalog } = harness([product('650', [
    { size: '5 MITER', available: false, price: '500' },
    { size: '10 MITER', available: true, price: '950' },
    { size: '15 MITER', available: true },
  ])]);
  const [p] = await catalog();
  let line = tools.lineFromProduct(p);
  assert.equal(line.size, '10 MITER');
  assert.equal(line.price, 950);
  const tree = tools.LineEditor({ line, product: p, onChange: patch => { line = { ...line, ...patch }; }, onRemove() {}, canRemove: true });
  findElement(tree, el => el.type === 'select').props.onChange({ target: { value: '15 MITER' } });
  assert.equal(line.price, 950); // Same fallback as storefront resolveProductPricing.
});

test('single-price products and manual price overrides stay editable', async () => {
  const { tools, catalog } = harness([product('1,050', []), product('650', ['M', 'L'])]);
  const [noSizes, legacySizes] = await catalog();
  assert.equal(tools.lineFromProduct(noSizes).price, 1050);
  let line = tools.lineFromProduct(legacySizes);
  const render = () => tools.LineEditor({ line, product: legacySizes, onChange: patch => { line = { ...line, ...patch }; }, onRemove() {}, canRemove: true });
  findElement(render(), el => el.type === 'select').props.onChange({ target: { value: 'L' } });
  assert.equal(line.price, 650);
  findElement(render(), el => el.type === 'input' && el.props.min === '0').props.onChange({ target: { value: '600' } });
  findElement(render(), el => el.props?.['aria-label'] === 'Increase').props.onClick();
  assert.equal(line.price, 600);
  assert.equal(tools.linesSubtotal([line]), 1200);
});
