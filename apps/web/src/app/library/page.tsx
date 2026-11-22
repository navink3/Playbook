import { LibraryScreen } from '../../features/library/screens';

export const metadata = { title: 'Library' };

export default async function LibraryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <LibraryScreen searchParams={await searchParams} />;
}
