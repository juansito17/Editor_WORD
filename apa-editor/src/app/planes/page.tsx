import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { isCommercialEdition } from '@/lib/edition';
import { PlansClient } from './PlansClient';

export const metadata: Metadata = { title: 'Planes y créditos', robots: { index: false } };

export default function PlansPage() {
  if (!isCommercialEdition()) redirect('/');
  return <PlansClient />;
}
