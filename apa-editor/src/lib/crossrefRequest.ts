/** Configure a real contact address to use Crossref's polite pool. */
export function buildCrossrefRequest(input: string): { url: string; headers: Record<string, string> } {
    const url = new URL(input);
    const contact = process.env.CROSSREF_CONTACT_EMAIL?.trim();
    const hasContact = Boolean(contact && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact));
    if (hasContact) url.searchParams.set('mailto', contact!);
    const userAgent = `APA-Editor/1.0${hasContact ? ` (mailto:${contact})` : ''}`;
    return { url: url.toString(), headers: { 'User-Agent': userAgent } };
}
