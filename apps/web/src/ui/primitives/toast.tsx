'use client';

import { Toast as RadixToast } from 'radix-ui';
import { CircleCheck, CircleExclamationPoint, Info, X } from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { PlaybookError } from '@playbook/contracts';
import { cn } from '../cn';

export type ToastTone = 'info' | 'success' | 'error';

export interface ToastMessage {
  title: string;
  description?: string;
  tone?: ToastTone;
}

interface ToastItem extends ToastMessage {
  id: number;
}

const ToastContext = createContext<((message: ToastMessage) => void) | null>(null);

const TONE_STYLES: Record<ToastTone, { icon: ReactNode; className: string }> = {
  info: { icon: <Info aria-hidden className="size-4 text-accent" />, className: '' },
  success: {
    icon: <CircleCheck aria-hidden className="size-4 text-positive" />,
    className: '',
  },
  error: {
    icon: <CircleExclamationPoint aria-hidden className="size-4 text-critical" />,
    className: 'border-critical/40',
  },
};

/** Holds the toasts for the whole app. The root layout renders it once. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const show = useCallback((message: ToastMessage) => {
    setItems((current) => [...current, { ...message, id: Date.now() + Math.random() }]);
  }, []);
  const remove = useCallback((id: number) => {
    setItems((current) => current.filter((t) => t.id !== id));
  }, []);
  const value = useMemo(() => show, [show]);

  return (
    <ToastContext.Provider value={value}>
      <RadixToast.Provider swipeDirection="right" duration={6000} label="Notification">
        {children}
        {items.map((t) => {
          const tone = TONE_STYLES[t.tone ?? 'info'];
          return (
            <RadixToast.Root
              key={t.id}
              type={t.tone === 'error' ? 'foreground' : 'background'}
              onOpenChange={(open) => {
                if (!open) remove(t.id);
              }}
              className={cn(
                'flex items-start gap-2.5 rounded-lg border border-line bg-surface px-3.5 py-3 shadow-overlay',
                tone.className,
              )}
            >
              <span className="mt-0.5">{tone.icon}</span>
              <div className="min-w-0 flex-1 space-y-0.5">
                <RadixToast.Title className="text-base font-medium text-ink">
                  {t.title}
                </RadixToast.Title>
                {t.description ? (
                  <RadixToast.Description className="text-sm text-ink-muted">
                    {t.description}
                  </RadixToast.Description>
                ) : null}
              </div>
              <RadixToast.Close
                aria-label="Dismiss"
                className="rounded-md p-0.5 text-ink-muted hover:bg-surface-muted hover:text-ink"
              >
                <X aria-hidden className="size-4" />
              </RadixToast.Close>
            </RadixToast.Root>
          );
        })}
        <RadixToast.Viewport className="fixed right-4 bottom-4 z-[60] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2 outline-none" />
      </RadixToast.Provider>
    </ToastContext.Provider>
  );
}

/** Returns a function that shows a short message in the corner, such as "Draft saved". */
export function useToast(): (message: ToastMessage) => void {
  const show = useContext(ToastContext);
  if (!show)
    throw new PlaybookError('INTERNAL', { message: 'useToast must be used inside ToastProvider.' });
  return show;
}
