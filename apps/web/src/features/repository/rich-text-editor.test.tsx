// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { Editor } from '@tiptap/core';
import type { EntryTypeDefinition } from '@playbook/contracts';
import { loadIndustries, loadUnits } from '@playbook/contracts/data';
import { SchemaForm } from '../../ui';
import { MarkdownEditor, markdownExtensions, needsTextEditing } from './rich-text-editor';

afterEach(cleanup);

// jsdom has no layout. ProseMirror measures the selection to scroll it into view; give it
// empty boxes, as a browser would for text that is not on screen.
beforeAll(() => {
  const noRects = () => [] as unknown as DOMRectList;
  const emptyRect = () => new DOMRect(0, 0, 0, 0);
  Range.prototype.getClientRects = noRects;
  Range.prototype.getBoundingClientRect = emptyRect;
  if (!('getClientRects' in Text.prototype))
    Object.assign(Text.prototype, { getClientRects: noRects, getBoundingClientRect: emptyRect });
  document.elementFromPoint ??= () => null;
});

const units = loadUnits();
const industries = loadIndustries();

const NOTE_TYPE: EntryTypeDefinition = {
  id: 'test.note',
  version: 1,
  label: 'Note',
  pluralLabel: 'Notes',
  description: 'A note.',
  category: 'knowledge',
  sharingClass: 'knowledge',
  allowedIn: ['knowledge'],
  titleField: 'name',
  fields: [
    { key: 'name', label: 'Name', kind: 'text', required: true },
    {
      key: 'body',
      label: 'Explanation',
      kind: 'richText',
      required: true,
      description: 'Why it matters.',
    },
    { key: 'points', label: 'Key points', kind: 'richText', many: true },
  ],
};

function renderForm(defaultValue: Record<string, unknown>, issues = false) {
  const onSubmit = vi.fn();
  document.documentElement.lang = 'en-GB';
  document.title = 'New note';
  render(
    <SchemaForm
      type={NOTE_TYPE}
      units={units}
      industries={industries}
      defaultValue={defaultValue}
      onSubmit={onSubmit}
      richTextEditor={MarkdownEditor}
      {...(issues
        ? { issues: [{ field: '/body', code: 'required', message: 'This is required.' }] }
        : {})}
    />,
    {
      wrapper: ({ children }) => (
        <main>
          <h1>New note</h1>
          {children}
        </main>
      ),
    },
  );
  return onSubmit;
}

async function editorNamed(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const box = screen.getByRole('textbox', { name });
    expect(box.getAttribute('contenteditable')).toBe('true');
    return box;
  });
}

/** Markdown after the editor has read it and written it back. */
function roundTrip(markdown: string): string {
  const editor = new Editor({
    extensions: markdownExtensions(),
    content: markdown,
    contentType: 'markdown',
  });
  try {
    return editor.getMarkdown();
  } finally {
    editor.destroy();
  }
}

describe('Markdown rich-text editor', () => {
  it('reads and writes Markdown without changing what it can show', () => {
    for (const markdown of [
      'Plain text.',
      'Some **bold** and *italic* text, with `code`.',
      '### A heading\n\nA paragraph.',
      '- one\n- two\n- three',
      '1. first\n2. second',
      '> Quoted words.',
      'See [the survey](https://example.test/survey).',
      'First paragraph.\n\nSecond paragraph.',
    ])
      expect(roundTrip(markdown)).toBe(markdown);
  });

  it('is the labelled, described text box of its field, showing the Markdown formatted', async () => {
    renderForm({ name: 'Cash', body: 'Fix the **cash** cycle.\n\n- first\n- second' });
    const box = await editorNamed('Explanation');
    expect(box.getAttribute('role')).toBe('textbox');
    expect(box.getAttribute('aria-multiline')).toBe('true');
    const described = (box.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent)
      .join(' ');
    expect(described).toContain('Why it matters.');
    expect(within(box).getByText('cash').tagName).toBe('STRONG');
    expect(within(box).getAllByRole('listitem')).toHaveLength(2);
    // The label moves focus to it, as it would for a text area.
    await userEvent.click(screen.getByText('Explanation'));
    await waitFor(() => expect(box.contains(document.activeElement)).toBe(true));
  });

  it('hands back the stored Markdown exactly when nothing was changed', async () => {
    const body = '* starred list item\n* another\n\n__underscored bold__';
    const onSubmit = renderForm({ name: 'Cash', body });
    await editorNamed('Explanation');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledWith({ name: 'Cash', body });
  });

  it('has a toolbar that is one tab stop, moved through with the arrow keys, with pressed states', async () => {
    renderForm({ name: 'Cash', body: '**All bold**' });
    const box = await editorNamed('Explanation');
    const toolbar = screen.getAllByRole('toolbar', { name: 'Formatting' })[0]!;
    expect(toolbar.getAttribute('aria-controls')).toBe(box.id);
    const buttons = within(toolbar).getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Bold',
      'Italic',
      'Heading',
      'Bulleted list',
      'Numbered list',
      'Quotation',
      'Code',
      'Edit as text',
    ]);
    await waitFor(() => expect(buttons.filter((b) => b.tabIndex === 0)).toHaveLength(1));

    buttons[0]!.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(buttons[1]);
    await userEvent.keyboard('{End}');
    expect(document.activeElement).toBe(buttons[7]);
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(buttons[0]);
    await waitFor(() => expect(buttons[0]!.tabIndex).toBe(0));
    expect(buttons.filter((b) => b.tabIndex === 0)).toHaveLength(1);

    // The cursor is in bold text, so Bold shows as pressed.
    box.focus();
    await waitFor(() => expect(buttons[0]!.getAttribute('aria-pressed')).toBe('true'));
    expect(buttons[1]!.getAttribute('aria-pressed')).toBe('false');
  });

  it('formats from the toolbar and hands back Markdown', async () => {
    const onSubmit = renderForm({ name: 'Cash', body: 'Collect cash first' });
    await editorNamed('Explanation');
    const toolbar = screen.getAllByRole('toolbar', { name: 'Formatting' })[0]!;
    await userEvent.click(within(toolbar).getByRole('button', { name: 'Bulleted list' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledWith({ name: 'Cash', body: '- Collect cash first' });
  });

  it('can show the Markdown as text, and edits made there are kept', async () => {
    const onSubmit = renderForm({ name: 'Cash', body: 'Old words' });
    await editorNamed('Explanation');
    const toolbar = screen.getAllByRole('toolbar', { name: 'Formatting' })[0]!;
    await userEvent.click(within(toolbar).getByRole('button', { name: 'Edit as text' }));
    const text = screen.getByRole('textbox', { name: 'Explanation' });
    expect(text.tagName).toBe('TEXTAREA');
    expect(within(toolbar).getByRole('button', { name: 'Bold' })).toHaveProperty('disabled', true);
    await userEvent.clear(text);
    await userEvent.type(text, 'New **words**');
    await userEvent.click(within(toolbar).getByRole('button', { name: 'Edit as text' }));
    const box = await editorNamed('Explanation');
    expect(within(box).getByText('words').tagName).toBe('STRONG');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledWith({ name: 'Cash', body: 'New **words**' });
  });

  it('opens Markdown it cannot show formatted (tables, images, HTML) as text', async () => {
    expect(needsTextEditing('| a | b |\n| - | - |\n| 1 | 2 |')).toBe(true);
    expect(needsTextEditing('![chart](chart.png)')).toBe(true);
    expect(needsTextEditing('Line<br>break')).toBe(true);
    expect(needsTextEditing('Plain **text** and a [link](https://example.test).')).toBe(false);
    renderForm({ name: 'Cash', body: '| a | b |\n| - | - |\n| 1 | 2 |' });
    expect(screen.getByRole('textbox', { name: 'Explanation' }).tagName).toBe('TEXTAREA');
  });

  it('is named by the item inside lists, and shows problems as the text area did', async () => {
    renderForm({ name: 'Cash', points: ['First point'] }, true);
    const box = await editorNamed('Explanation');
    expect(box.getAttribute('aria-invalid')).toBe('true');
    const issues = (box.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent)
      .join(' ');
    expect(issues).toContain('This is required.');
    const item = await waitFor(() => {
      const found = screen
        .getAllByRole('textbox')
        .find((el) => el.getAttribute('contenteditable') === 'true' && el !== box);
      expect(found).toBeTruthy();
      return found!;
    });
    expect(item.getAttribute('aria-label')).toMatch(/Key points/);
  });

  it('has no accessibility problems', async () => {
    renderForm({ name: 'Cash', body: 'Fix the **cash** cycle.', points: ['One'] });
    await editorNamed('Explanation');
    const result = await axe.run(document, { rules: { 'color-contrast': { enabled: false } } });
    expect(
      result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`),
    ).toEqual([]);
  });
});
