export type ApaAmbiguousReferenceFixture = {
    id: string;
    raw: string;
    expectedSignals: {
        missingAuthor?: boolean;
        missingYear?: boolean;
        missingSourceContainer?: boolean;
        genericFallbackType?: boolean;
    };
};

export const apaAmbiguousReferenceFixtures: ApaAmbiguousReferenceFixture[] = [
    {
        id: 'doi-only',
        raw: '10.1037/aca0000228',
        expectedSignals: {
            missingAuthor: true,
            missingYear: true,
            missingSourceContainer: true,
            genericFallbackType: true,
        },
    },
    {
        id: 'website-missing-year',
        raw: 'Climate change and health. World Health Organization. https://www.who.int/news-room/fact-sheets/detail/climate-change-and-health',
        expectedSignals: {
            missingAuthor: true,
            missingYear: true,
        },
    },
    {
        id: 'incomplete-book-chapter',
        raw: 'Aron, L. (2015). Scene understanding and retrieval. In Encyclopedia of cognitive science.',
        expectedSignals: {
            missingSourceContainer: true,
        },
    },
];