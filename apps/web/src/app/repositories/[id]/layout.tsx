import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { RepositoryFrame } from '../../../features/repository/screens';
import { repositoryContext } from '../../../features/repository/server';

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { repository } = await repositoryContext((await params).id);
  return { title: { default: repository.name, template: `%s · ${repository.name} · Playbook` } };
}

/** The repository frame: name, kind, visibility and the tabs, around every repository screen. */
export default async function RepositoryLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Params;
}) {
  return <RepositoryFrame id={(await params).id}>{children}</RepositoryFrame>;
}
