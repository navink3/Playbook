'use client';

/**
 * The rich-text editor for entries' rich-text fields (change request 008 A), given to SchemaForm
 * through its richTextEditor slot. It reads and writes Markdown, so what is stored does not change:
 * Tiptap (ProseMirror) with its Markdown extension. A toolbar offers the common formatting, and
 * "Edit as text" shows the Markdown itself, for anything the toolbar does not cover.
 *
 * Keyboard: Tab always moves on (lists do not capture it); the toolbar is one stop, with the arrow
 * keys moving between its buttons; Ctrl or Cmd with B and I make text bold and italic.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  Bold,
  Code,
  Heading,
  Italic,
  List,
  ListOrdered,
  Quote,
  type LucideIcon,
} from 'lucide-react';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { ListItem } from '@tiptap/extension-list';
import { Markdown } from '@tiptap/markdown';
import { Textarea, cn } from '../../ui';
import type { RichTextEditorProps } from '../../ui/schema-form/schema-form';

/** List items without Tab and Shift+Tab, so Tab always moves to the next control. */
const KeyboardFriendlyListItem = ListItem.extend({
  addKeyboardShortcuts() {
    return { Enter: () => this.editor.commands.splitListItem(this.name) };
  },
});

/** The editor's extensions: everything Markdown can say that the toolbar or typing can make. */
export function markdownExtensions() {
  return [
    StarterKit.configure({
      // Underline has no Markdown; a trailing empty paragraph would change the text on opening.
      underline: false,
      trailingNode: false,
      listItem: false,
      link: { openOnClick: false, autolink: false },
    }),
    KeyboardFriendlyListItem,
    Markdown,
  ];
}

/**
 * Markdown the editor cannot show without losing part of it (tables, images, raw HTML).
 * Such text opens as text, so nothing is dropped when someone edits it.
 */
export function needsTextEditing(markdown: string): boolean {
  return (
    /!\[[^\]]*\]\(/.test(markdown) ||
    /^\s*\|.*\|\s*$/m.test(markdown) ||
    /<\/?[a-z][a-z0-9-]*(\s[^>]*)?>/i.test(markdown)
  );
}

/** How the formatted text looks while it is edited. */
const RICH_TEXT_CLASSES = [
  'min-h-32 px-2.5 py-2 text-base leading-normal text-ink focus:outline-none',
  '[&_p+*]:mt-2 [&_*+p]:mt-2 [&_h1]:text-xl [&_h2]:text-lg [&_h3]:text-base [&_h1,&_h2,&_h3]:font-semibold',
  '[&_ul]:list-disc [&_ol]:list-decimal [&_ul,&_ol]:pl-6 [&_li+li]:mt-0.5',
  '[&_blockquote]:border-l-2 [&_blockquote]:border-line-strong [&_blockquote]:pl-3 [&_blockquote]:text-ink-muted',
  '[&_code]:rounded [&_code]:bg-surface-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-sm',
  '[&_pre]:rounded [&_pre]:bg-surface-muted [&_pre]:p-2 [&_a]:text-accent [&_a]:underline',
].join(' ');

interface ToolbarAction {
  key: string;
  label: string;
  shortcut?: string;
  icon: LucideIcon;
  isActive: (editor: Editor) => boolean;
  run: (editor: Editor) => void;
}

const ACTIONS: readonly ToolbarAction[] = [
  {
    key: 'bold',
    label: 'Bold',
    shortcut: 'Control+B',
    icon: Bold,
    isActive: (e) => e.isActive('bold'),
    run: (e) => e.chain().focus().toggleBold().run(),
  },
  {
    key: 'italic',
    label: 'Italic',
    shortcut: 'Control+I',
    icon: Italic,
    isActive: (e) => e.isActive('italic'),
    run: (e) => e.chain().focus().toggleItalic().run(),
  },
  {
    key: 'heading',
    label: 'Heading',
    icon: Heading,
    isActive: (e) => e.isActive('heading'),
    run: (e) => e.chain().focus().toggleHeading({ level: 3 }).run(),
  },
  {
    key: 'bulletList',
    label: 'Bulleted list',
    icon: List,
    isActive: (e) => e.isActive('bulletList'),
    run: (e) => e.chain().focus().toggleBulletList().run(),
  },
  {
    key: 'orderedList',
    label: 'Numbered list',
    icon: ListOrdered,
    isActive: (e) => e.isActive('orderedList'),
    run: (e) => e.chain().focus().toggleOrderedList().run(),
  },
  {
    key: 'blockquote',
    label: 'Quotation',
    icon: Quote,
    isActive: (e) => e.isActive('blockquote'),
    run: (e) => e.chain().focus().toggleBlockquote().run(),
  },
  {
    key: 'code',
    label: 'Code',
    icon: Code,
    isActive: (e) => e.isActive('code'),
    run: (e) => e.chain().focus().toggleCode().run(),
  },
];

/** A toolbar with one tab stop; the arrow keys, Home and End move between its buttons. */
function Toolbar({
  label,
  controls,
  children,
}: {
  label: string;
  controls: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);

  const buttons = () => [...(ref.current?.querySelectorAll('button') ?? [])];
  useEffect(() => {
    buttons().forEach((b, i) => (b.tabIndex = i === current ? 0 : -1));
  });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const list = buttons();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const next =
      event.key === 'ArrowRight'
        ? (at + 1) % list.length
        : event.key === 'ArrowLeft'
          ? (at - 1 + list.length) % list.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? list.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    setCurrent(next);
    list[next]?.focus();
  };

  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={label}
      aria-controls={controls}
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        const at = buttons().indexOf(event.target as unknown as HTMLButtonElement);
        if (at >= 0) setCurrent(at);
      }}
      className="flex flex-wrap items-center gap-0.5 border-b border-line bg-surface-muted px-1 py-1"
    >
      {children}
    </div>
  );
}

function ToolbarButton({
  label,
  shortcut,
  pressed,
  disabled,
  onPress,
  children,
}: {
  label: string;
  shortcut?: string;
  pressed: boolean;
  disabled: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      title={shortcut ? `${label} (${shortcut.replace('Control', 'Ctrl')})` : label}
      {...(shortcut ? { 'aria-keyshortcuts': shortcut } : {})}
      disabled={disabled}
      // Keep the selection in the text while the mouse is down.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onPress}
      className={cn(
        'inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded px-1.5 text-sm text-ink',
        'hover:bg-surface focus-visible:outline-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:text-ink-subtle',
        pressed && 'bg-accent-soft text-accent-ink',
      )}
    >
      {children}
    </button>
  );
}

/** The label element SchemaForm drew for this control, given an id so the editor can name itself. */
function useLabelFor(id: string, enabled: boolean, focus: () => void): string | undefined {
  const [labelId, setLabelId] = useState<string>();
  useEffect(() => {
    if (!enabled) return;
    const label = [...document.querySelectorAll('label')].find((l) => l.htmlFor === id);
    if (!label) return;
    if (!label.id) label.id = `${id}-label`;
    setLabelId(label.id);
    // A label points at a form control; the editor is not one, so focus it by hand.
    const onClick = (event: MouseEvent) => {
      event.preventDefault();
      focus();
    };
    label.addEventListener('click', onClick);
    return () => label.removeEventListener('click', onClick);
  }, [id, enabled, focus]);
  return labelId;
}

/**
 * A Markdown rich-text editor for SchemaForm's richText fields: same id, description, problems
 * and label as the text area it replaces, and the same Markdown value.
 */
export function MarkdownEditor({
  id,
  value,
  onChange,
  invalid,
  disabled,
  'aria-describedby': describedBy,
  'aria-label': ariaLabel,
}: RichTextEditorProps) {
  const [asText, setAsText] = useState(() => needsTextEditing(value));
  // The Markdown this editor last handed out, so its own changes are not loaded back in.
  const emitted = useRef(value);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const editor = useEditor({
    extensions: markdownExtensions(),
    content: value,
    contentType: 'markdown',
    editable: !disabled,
    // Rendered in the browser only, so the server and the first render agree.
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    onUpdate: ({ editor: changed }) => {
      const markdown = changed.isEmpty ? '' : changed.getMarkdown();
      emitted.current = markdown;
      onChangeRef.current(markdown);
    },
  });

  const focus = useCallback(() => {
    if (asText) document.getElementById(id)?.focus();
    else editor?.commands.focus();
  }, [asText, editor, id]);
  const labelId = useLabelFor(id, !ariaLabel, focus);

  const active = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      Object.fromEntries(ACTIONS.map((a) => [a.key, e ? a.isActive(e) : false])),
  });

  // A value that changed from outside (not typed here) is loaded into the editor.
  useEffect(() => {
    if (!editor || asText || value === emitted.current) return;
    emitted.current = value;
    editor.commands.setContent(value, { emitUpdate: false, contentType: 'markdown' });
  }, [editor, value, asText]);

  useEffect(() => {
    editor?.setEditable(!disabled, false);
  }, [editor, disabled]);

  // The editable area carries the field's name, description and state, like the text area did.
  useEffect(() => {
    if (!editor) return;
    editor.setOptions({
      editorProps: {
        ...editor.options.editorProps,
        attributes: {
          id,
          role: 'textbox',
          'aria-multiline': 'true',
          ...(ariaLabel
            ? { 'aria-label': ariaLabel }
            : labelId
              ? { 'aria-labelledby': labelId }
              : {}),
          ...(describedBy ? { 'aria-describedby': describedBy } : {}),
          ...(invalid ? { 'aria-invalid': 'true' } : {}),
          ...(disabled ? { 'aria-disabled': 'true' } : {}),
          class: RICH_TEXT_CLASSES,
        },
      },
    });
  }, [editor, id, ariaLabel, labelId, describedBy, invalid, disabled]);

  const showAsText = (next: boolean) => {
    if (!next && editor) {
      // Back to formatted: load the text as it now stands.
      emitted.current = value;
      editor.commands.setContent(value, { emitUpdate: false, contentType: 'markdown' });
    }
    setAsText(next);
    requestAnimationFrame(() => {
      if (next) document.getElementById(id)?.focus();
      else editor?.commands.focus();
    });
  };

  return (
    <div
      className={cn(
        'overflow-hidden rounded-md border border-line-strong bg-surface focus-within:border-accent',
        invalid && 'border-critical focus-within:border-critical',
        disabled && 'bg-surface-muted',
      )}
    >
      <Toolbar label={ariaLabel ? `Formatting for ${ariaLabel}` : 'Formatting'} controls={id}>
        {ACTIONS.map((action) => {
          const Icon = action.icon;
          return (
            <ToolbarButton
              key={action.key}
              label={action.label}
              {...(action.shortcut ? { shortcut: action.shortcut } : {})}
              pressed={!asText && active?.[action.key] === true}
              disabled={disabled || asText || !editor}
              onPress={() => editor && action.run(editor)}
            >
              <Icon aria-hidden className="size-4" />
            </ToolbarButton>
          );
        })}
        <span aria-hidden className="mx-1 h-5 w-px bg-line" />
        <ToolbarButton
          label="Edit as text"
          pressed={asText}
          disabled={disabled}
          onPress={() => showAsText(!asText)}
        >
          <span className="px-0.5">Edit as text</span>
        </ToolbarButton>
      </Toolbar>
      {asText ? (
        <Textarea
          id={id}
          value={value}
          onChange={(event) => {
            emitted.current = event.target.value;
            onChange(event.target.value);
          }}
          rows={6}
          invalid={invalid}
          disabled={disabled}
          {...(describedBy ? { 'aria-describedby': describedBy } : {})}
          {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}
          className="rounded-none border-0 font-mono text-sm"
          data-user-content
        />
      ) : editor ? (
        <EditorContent editor={editor} data-user-content />
      ) : (
        // Until the editor starts in the browser: the same space, so nothing moves.
        <div className="min-h-32" aria-hidden />
      )}
    </div>
  );
}
