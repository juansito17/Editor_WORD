import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { isCommercialEdition } from '@/lib/edition';
import { PaymentResult } from './PaymentResult';

export const metadata: Metadata = { title: 'Resultado del pago', robots: { index: false } };

/** Wompi sends the customer back here with `?id=<transaction id>` after a one-time payment. */
export default async function PaymentPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isCommercialEdition()) redirect('/');
  const params = await searchParams;
  const id = typeof params.id === 'string' && /^[\w-]{1,80}$/.test(params.id) ? params.id : null;
  return <PaymentResult transactionId={id} />;
}
