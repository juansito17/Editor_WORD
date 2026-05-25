export type LegacyToolResultBucket =
    | 'web'
    | 'verify'
    | 'referenceContent'
    | 'doi'
    | 'longForm'
    | 'skill'
    | 'none';

export function getLegacyToolResultBucket(toolName: string): LegacyToolResultBucket {
    if (toolName === 'web_search') return 'web';
    if (toolName === 'check_link_connectivity' || toolName === 'audit_all_links') return 'verify';
    if (toolName === 'verify_reference_content_APA7' || toolName === 'fetch_batch_references') return 'referenceContent';
    if (toolName === 'resolve_doi') return 'doi';
    if (toolName === 'plan_long_form_writing') return 'longForm';
    if (toolName === 'add_comments' || toolName === 'edit_comments' || toolName.startsWith('skill_')) return 'skill';
    return 'none';
}
