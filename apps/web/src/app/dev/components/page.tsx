import { notFound } from 'next/navigation';
import {
  loadBaseTypes,
  loadIndustries,
  loadTypeExamples,
  loadUnits,
} from '@playbook/contracts/data';
import { PageHeader } from '../../../ui';
import { Gallery } from './gallery';

export const metadata = { title: 'Components' };

/** The component gallery. Development only: in production it does not exist. */
export default function ComponentGalleryPage() {
  if (process.env.NODE_ENV !== 'development') notFound();
  const examples = loadTypeExamples().map((e) => ({ typeId: e.typeId, valid: e.valid }));
  return (
    <>
      <PageHeader
        title="Components"
        description="Every part of the design system, with demonstration data. Visible only while developing."
        breadcrumbs={[{ label: 'Development' }]}
      />
      <Gallery
        baseTypes={loadBaseTypes()}
        examples={examples}
        units={loadUnits()}
        industries={loadIndustries()}
      />
    </>
  );
}
