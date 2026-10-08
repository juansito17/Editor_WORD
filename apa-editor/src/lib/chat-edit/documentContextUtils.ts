export function getDocumentTitle(blocks: any[] | undefined): string {
    return blocks?.find((block: any) => block.type === 'TitlePage')?.metadata?.title?.trim()
        ?? blocks?.find((block: any) => ['Title', 'Heading1'].includes(block.type))?.text?.trim()
        ?? '';
}
