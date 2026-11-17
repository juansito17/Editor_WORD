/**
 * Conversion funnel of the commercial edition, by traffic source and campaign
 * (src/lib/marketing/conversions.ts): sign-ups, first Word exports, checkouts, purchases and revenue.
 *
 *   npm run report:funnel                  last 30 days
 *   npm run report:funnel -- --days=7      last 7 days
 *
 * Reads DATABASE_URL (the commercial database).
 */
import { formatFunnelReport, funnelReport } from '../src/lib/marketing/conversions';

const DAY_MS = 24 * 60 * 60 * 1000;

async function main() {
    const arg = process.argv.find(value => value.startsWith('--days='));
    const days = arg ? Number(arg.slice('--days='.length)) : 30;
    if (!Number.isInteger(days) || days <= 0) throw new Error('--days debe ser un número entero positivo.');
    const rows = await funnelReport(Date.now() - days * DAY_MS);
    console.log(rows.length ? formatFunnelReport(rows, days) : `Sin conversiones en los últimos ${days} días.`);
}

main().then(() => process.exit(0), error => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
});
