// @vitest-environment jsdom
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import ts from 'typescript';
import { ERROR_CODES, STATUS_LABELS, STEP_KIND_LABELS, findBannedTerms } from '@playbook/contracts';
import {
  loadBaseTypes,
  loadIndustries,
  loadTypeExamples,
  loadUnits,
} from '@playbook/contracts/data';
import { AppShell, EntryView, SchemaForm, ToastProvider } from '../../../ui';
import { Gallery } from './gallery';

const units = loadUnits();
const industries = loadIndustries();
const baseTypes = loadBaseTypes();
const examples = loadTypeExamples().map((e) => ({ typeId: e.typeId, valid: e.valid }));
const WEB_SOURCE = join(import.meta.dirname, '..', '..', '..');

afterEach(cleanup);

// The root layout sets these on the real page.
document.documentElement.lang = 'en-GB';
document.title = 'Components · Playbook';

function renderGalleryInShell(pathname = '/dev/components') {
  return render(
    <ToastProvider>
      <AppShell
        organisations={[
          { id: 'one', name: 'Northwind Holdings' },
          { id: 'two', name: 'Contoso Foods' },
        ]}
        currentOrganisationId="one"
        pathname={pathname}
      >
        <h1>Components</h1>
        <Gallery baseTypes={baseTypes} examples={examples} units={units} industries={industries} />
      </AppShell>
    </ToastProvider>,
  );
}

async function violations(): Promise<string[]> {
  const result = await axe.run(document, {
    // Colour contrast needs real layout; the browser test checks it.
    rules: { 'color-contrast': { enabled: false } },
  });
  return result.violations.map(
    (v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`,
  );
}

/** Product text on the page: visible text and the attributes people hear or see. */
function productText(): string {
  const clone = document.body.cloneNode(true) as HTMLElement;
  // What people wrote (entry content, excerpts, typed values) is not product text.
  clone.querySelectorAll('[data-user-content], textarea, script, style').forEach((n) => n.remove());
  const attributes = [...clone.querySelectorAll('*')].flatMap((el) =>
    ['aria-label', 'title', 'placeholder', 'alt', 'aria-description']
      .map((a) => el.getAttribute(a) ?? '')
      .filter(Boolean),
  );
  return [clone.textContent ?? '', ...attributes].join('\n');
}

async function openEverything() {
  const user = userEvent.setup();
  await user.click(screen.getByLabelText('Show problems from a failed save'));
  await user.click(screen.getByRole('button', { name: 'Show notification' }));
  await user.click(screen.getByRole('button', { name: 'Show problem notification' }));
  return user;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/**
 * Internal names from the contracts that code compares against, such as the step kind "branch"
 * or the status "merged". They are never shown: screens show their labels instead.
 */
const INTERNAL_NAMES = new Set<string>([
  ...Object.keys(STEP_KIND_LABELS),
  ...Object.keys(ERROR_CODES),
  ...Object.values(STATUS_LABELS).flatMap((group) =>
    typeof group === 'object' ? Object.keys(group) : [],
  ),
]);

/** Every string literal and piece of JSX text in a file that could reach a screen. */
function stringsIn(file: string): { text: string; line: number }[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out: { text: string; line: number }[] = [];
  const visit = (node: ts.Node) => {
    const skip =
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      ts.isLiteralTypeNode(node) ||
      ts.isExternalModuleReference(node);
    if (skip) return;
    let text: string | undefined;
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    )
      text = node.text;
    else if (ts.isJsxText(node)) text = node.text;
    if (text && text.trim() && !INTERNAL_NAMES.has(text))
      out.push({ text, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

describe('design system gallery', () => {
  it('axe-core finds no violations on the shell and on every component in the gallery', async () => {
    renderGalleryInShell();
    expect(await violations()).toEqual([]);

    const user = await openEverything();
    expect(await violations()).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Open dialog' }));
    expect(screen.getByRole('dialog', { name: 'Publish a release' })).toBeTruthy();
    expect(await violations()).toEqual([]);
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Open side panel' }));
    expect(screen.getByRole('dialog', { name: 'Sources' })).toBeTruthy();
    expect(await violations()).toEqual([]);
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: /Switch organisation/ }));
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(await violations()).toEqual([]);
    await user.keyboard('{Escape}');

    // Every base type's form and entry view.
    cleanup();
    for (const type of baseTypes) {
      const example = examples.find((e) => e.typeId === type.id)?.valid[0] ?? {};
      render(
        <main>
          <h1>{type.label}</h1>
          <SchemaForm type={type} units={units} industries={industries} defaultValue={example} />
          <EntryView type={type} data={example} units={units} industries={industries} />
        </main>,
      );
      expect(await violations(), type.id).toEqual([]);
      cleanup();
    }
  });

  it('No banned term appears in any product text in apps/web/src (a test that scans the rendered gallery and the source strings)', async () => {
    // The rendered shell and gallery, with everything open.
    renderGalleryInShell();
    const user = await openEverything();
    const rendered: string[] = [productText()];
    await user.click(screen.getByRole('button', { name: 'Open dialog' }));
    rendered.push(productText());
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Open side panel' }));
    rendered.push(productText());
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: /Switch organisation/ }));
    rendered.push(productText());
    cleanup();

    // Every base type in the form and the entry view, since their labels are product text.
    for (const type of baseTypes) {
      const example = examples.find((e) => e.typeId === type.id)?.valid[0] ?? {};
      render(
        <>
          <SchemaForm type={type} units={units} industries={industries} defaultValue={example} />
          <EntryView type={type} data={example} units={units} industries={industries} />
        </>,
      );
      rendered.push(productText());
      cleanup();
    }
    for (const text of rendered) expect(findBannedTerms(text)).toEqual([]);

    // Every string in the source of apps/web/src.
    const files = sourceFiles(WEB_SOURCE);
    expect(files.length).toBeGreaterThan(10);
    const found: string[] = [];
    for (const file of files)
      for (const { text, line } of stringsIn(file)) {
        const banned = findBannedTerms(text);
        if (banned.length > 0)
          found.push(`${relative(WEB_SOURCE, file)}:${line} "${text}" uses ${banned.join(', ')}`);
      }
    expect(found).toEqual([]);
  });

  it('the banned-term scan catches banned words in source strings', () => {
    const file = join(import.meta.dirname, 'gallery.test.tsx');
    const strings = stringsIn(file).map((s) => s.text);
    expect(strings.some((s) => findBannedTerms(s).includes('branch'))).toBe(true);
    expect(stringsIn(file).some((s) => s.text === 'Show problem notification')).toBe(true);
  });

  it('shows notifications in the corner', async () => {
    renderGalleryInShell();
    await act(async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Show notification' }));
    });
    expect(screen.getAllByText('Draft saved').length).toBeGreaterThan(0);
  });
});

// Used by the scan self-check above: a source string with a banned word in it.
export const SCAN_SELF_CHECK = 'Create a branch';
