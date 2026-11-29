import { BookOpen, Brain, Workflow } from 'lucide-react';
import type { ReactNode } from 'react';
import { TERMS } from '@playbook/contracts';
import { EmptyState, PageHeader, Panel, Section } from '../ui';

export const metadata = { title: 'Home' };

const HOW_IT_WORKS: { icon: ReactNode; title: string; text: string }[] = [
  {
    icon: <BookOpen aria-hidden />,
    title: TERMS.repository.plural,
    text: TERMS.repository.explanation,
  },
  { icon: <Brain aria-hidden />, title: TERMS.brain.label, text: TERMS.brain.explanation },
  {
    icon: <Workflow aria-hidden />,
    title: TERMS.automation.plural,
    text: TERMS.automation.explanation,
  },
];

/** Home: what needs your attention, and how Playbook fits together. */
export default function HomePage() {
  return (
    <>
      <PageHeader
        title="Welcome to Playbook"
        description="Business knowledge, versioned, adapted to your company and put to work."
      />
      <div className="space-y-8">
        <Section title="Needs your attention">
          <EmptyState
            title="Nothing needs your attention"
            explanation="Reviews, approvals and updates from sources will appear here."
          />
        </Section>
        <Section title="How it works">
          <div className="grid gap-3 md:grid-cols-3">
            {HOW_IT_WORKS.map((item) => (
              <Panel key={item.title} className="space-y-1.5">
                <div className="flex items-center gap-2 text-accent [&_svg]:size-4">
                  {item.icon}
                  <h3 className="text-base font-semibold text-ink">{item.title}</h3>
                </div>
                <p className="text-sm text-ink-muted">{item.text}</p>
              </Panel>
            ))}
          </div>
        </Section>
      </div>
    </>
  );
}
