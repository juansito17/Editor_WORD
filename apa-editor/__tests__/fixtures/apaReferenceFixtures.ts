export type ApaReferenceFixture = {
    id: string;
    raw: string;
    xmlContains?: string[];
    expected: {
        type: 'Book' | 'BookSection' | 'JournalArticle' | 'InternetSite' | 'Report' | 'ConferenceProceedings' | 'Patent' | 'Case' | 'ElectronicSource' | 'Film' | 'Art';
        author?: string;
        year?: string;
        title?: string;
        publisher?: string;
        journal?: string;
        volume?: string;
        issue?: string;
        pages?: string;
        doi?: string;
        url?: string;
        conferenceName?: string;
        patentNumber?: string;
        court?: string;
        caseNumber?: string;
        version?: string;
        productionCompany?: string;
        medium?: string;
        institution?: string;
    };
};

export const apaReferenceFixtures: ApaReferenceFixture[] = [
    {
        id: 'book-apa-manual',
        raw: 'American Psychological Association. (2020). Publication manual of the American Psychological Association (7th ed.). American Psychological Association.',
        expected: {
            type: 'Book',
            author: 'American Psychological Association.',
            year: '2020',
            title: 'Publication manual of the American Psychological Association (7th ed.)',
            publisher: 'American Psychological Association',
        },
        xmlContains: ['<b:SourceType>Book</b:SourceType>', '<b:Publisher>American Psychological Association</b:Publisher>'],
    },
    {
        id: 'journal-article-doi',
        raw: 'Grady, J. S., Her, M., Moreno, G., Perez, C., & Yelinek, J. (2019). Emotions in storybooks: A comparison of storybooks that represent ethnic and racial groups in the United States. Psychology of Aesthetics, Creativity, and the Arts, 13(3), 235-253. https://doi.org/10.1037/aca0000228',
        expected: {
            type: 'JournalArticle',
            author: 'Grady, J. S., Her, M., Moreno, G., Perez, C., & Yelinek, J.',
            year: '2019',
            title: 'Emotions in storybooks: A comparison of storybooks that represent ethnic and racial groups in the United States',
            journal: 'Psychology of Aesthetics, Creativity, and the Arts',
            volume: '13',
            issue: '3',
            pages: '235-253',
            doi: '10.1037/aca0000228',
            url: 'https://doi.org/10.1037/aca0000228',
        },
        xmlContains: ['<b:SourceType>JournalArticle</b:SourceType>', '<b:JournalName>Psychology of Aesthetics, Creativity, and the Arts</b:JournalName>', '<b:Volume>13</b:Volume>', '<b:Issue>3</b:Issue>', '<b:Pages>235-253</b:Pages>'],
    },
    {
        id: 'website-who',
        raw: 'World Health Organization. (2023). Climate change and health. World Health Organization. https://www.who.int/news-room/fact-sheets/detail/climate-change-and-health',
        expected: {
            type: 'InternetSite',
            author: 'World Health Organization.',
            year: '2023',
            title: 'Climate change and health',
            publisher: 'World Health Organization',
            url: 'https://www.who.int/news-room/fact-sheets/detail/climate-change-and-health',
        },
        xmlContains: ['<b:SourceType>InternetSite</b:SourceType>', '<b:URL>https://www.who.int/news-room/fact-sheets/detail/climate-change-and-health</b:URL>'],
    },
    {
        id: 'website-nimh-corporate-author',
        raw: 'National Institute of Mental Health. (2022). Helping children and adolescents cope with violence and disasters. https://www.nimh.nih.gov/health/publications/helping-children-and-adolescents-cope-with-violence-and-disasters',
        expected: {
            type: 'InternetSite',
            author: 'National Institute of Mental Health.',
            year: '2022',
            title: 'Helping children and adolescents cope with violence and disasters',
            url: 'https://www.nimh.nih.gov/health/publications/helping-children-and-adolescents-cope-with-violence-and-disasters',
        },
        xmlContains: ['<b:SourceType>InternetSite</b:SourceType>', '<b:URL>https://www.nimh.nih.gov/health/publications/helping-children-and-adolescents-cope-with-violence-and-disasters</b:URL>'],
    },
    {
        id: 'report-unep',
        raw: 'United Nations Environment Programme. (2023). Emissions Gap Report 2023. United Nations Environment Programme. https://www.unep.org/resources/emissions-gap-report-2023',
        expected: {
            type: 'Report',
            author: 'United Nations Environment Programme.',
            year: '2023',
            title: 'Emissions Gap Report 2023',
            publisher: 'United Nations Environment Programme',
            url: 'https://www.unep.org/resources/emissions-gap-report-2023',
        },
        xmlContains: ['<b:SourceType>Report</b:SourceType>', '<b:Publisher>United Nations Environment Programme</b:Publisher>'],
    },
    {
        id: 'journal-article-no-doi',
        raw: 'Brown, L. S. (2018). Identity and the life cycle. Journal of Clinical Psychology, 74(11), 1839-1848.',
        expected: {
            type: 'JournalArticle',
            author: 'Brown, L. S.',
            year: '2018',
            title: 'Identity and the life cycle',
            journal: 'Journal of Clinical Psychology',
            volume: '74',
            issue: '11',
            pages: '1839-1848',
        },
        xmlContains: ['<b:SourceType>JournalArticle</b:SourceType>', '<b:JournalName>Journal of Clinical Psychology</b:JournalName>', '<b:Pages>1839-1848</b:Pages>'],
    },
    {
        id: 'book-chapter-basic',
        raw: 'Aron, L., Botella, M., & Torralba, A. (2015). Scene understanding and retrieval. In L. Nadel (Ed.), Encyclopedia of cognitive science (pp. 1-8). Wiley.',
        expected: {
            type: 'BookSection',
            author: 'Aron, L., Botella, M., & Torralba, A.',
            year: '2015',
            title: 'Scene understanding and retrieval',
            publisher: 'Wiley',
            pages: '1-8',
        },
        xmlContains: ['<b:SourceType>BookSection</b:SourceType>', '<b:Publisher>Wiley</b:Publisher>', '<b:Pages>1-8</b:Pages>'],
    },
    {
        id: 'website-no-date',
        raw: 'Centers for Disease Control and Prevention. (n.d.). About CDC. https://www.cdc.gov/about/',
        expected: {
            type: 'InternetSite',
            author: 'Centers for Disease Control and Prevention.',
            year: 'n.d.',
            title: 'About CDC',
            url: 'https://www.cdc.gov/about/',
        },
        xmlContains: ['<b:SourceType>InternetSite</b:SourceType>', '<b:URL>https://www.cdc.gov/about/</b:URL>'],
    },
    {
        id: 'conference-proceedings',
        raw: 'Garcia, M. (2024). AI in learning. In International Education Conference. Academic Press. https://example.com/conference',
        expected: {
            type: 'ConferenceProceedings',
            author: 'Garcia, M.',
            year: '2024',
            title: 'AI in learning',
            conferenceName: 'International Education Conference',
            publisher: 'Academic Press',
            url: 'https://example.com/conference',
        },
        xmlContains: ['<b:SourceType>ConferenceProceedings</b:SourceType>', '<b:ConferenceName>International Education Conference</b:ConferenceName>'],
    },
    {
        id: 'patent-basic',
        raw: 'Perez, A. (2022). Adaptive document editor. U.S. Patent US1234567.',
        expected: {
            type: 'Patent',
            author: 'Perez, A.',
            year: '2022',
            title: 'Adaptive document editor',
            patentNumber: 'US1234567',
        },
        xmlContains: ['<b:SourceType>Patent</b:SourceType>', '<b:PatentNumber>US1234567</b:PatentNumber>'],
    },
    {
        id: 'legal-case',
        raw: 'Example v. Sample. (2020). Supreme Court. Case No. 123.',
        expected: {
            type: 'Case',
            author: 'Example v. Sample.',
            year: '2020',
            title: 'Supreme Court',
            caseNumber: '123',
        },
        xmlContains: ['<b:SourceType>Case</b:SourceType>', '<b:CaseNumber>123</b:CaseNumber>'],
    },
    {
        id: 'software-electronic-source',
        raw: 'OpenAI. (2024). Whisper (Version 3) [Computer software]. GitHub. https://github.com/openai/whisper',
        expected: {
            type: 'ElectronicSource',
            author: 'OpenAI.',
            year: '2024',
            title: 'Whisper (Version 3) [Computer software]',
            publisher: 'GitHub',
            version: '3',
            url: 'https://github.com/openai/whisper',
        },
        xmlContains: ['<b:SourceType>ElectronicSource</b:SourceType>', '<b:Version>3</b:Version>'],
    },
    {
        id: 'film-basic',
        raw: 'Lopez, C. (2021). Research methods [Film]. Academic Films.',
        expected: {
            type: 'Film',
            author: 'Lopez, C.',
            year: '2021',
            title: 'Research methods [Film]',
            publisher: 'Academic Films',
            productionCompany: 'Academic Films',
        },
        xmlContains: ['<b:SourceType>Film</b:SourceType>', '<b:ProductionCompany>Academic Films</b:ProductionCompany>'],
    },
    {
        id: 'art-basic',
        raw: 'Rivera, D. (1931). Mural study [Painting]. Museum of Modern Art.',
        expected: {
            type: 'Art',
            author: 'Rivera, D.',
            year: '1931',
            title: 'Mural study [Painting]',
            publisher: 'Museum of Modern Art',
            medium: 'Painting',
            institution: 'Museum of Modern Art',
        },
        xmlContains: ['<b:SourceType>Art</b:SourceType>', '<b:Medium>Painting</b:Medium>'],
    },
];
