import type { FeedDefinition, LoadedSectorConfig, SectorProfile } from '../types';

export const GLOBAL_CYBER_FEEDS: FeedDefinition[] = [
  {
    id: 'krebs',
    name: 'Krebs on Security',
    url: 'https://krebsonsecurity.com/feed/',
    category: 'research',
  },
  {
    id: 'bleepingcomputer',
    name: 'BleepingComputer',
    url: 'https://www.bleepingcomputer.com/feed/',
    category: 'news',
  },
  {
    id: 'thehackernews',
    name: 'The Hacker News',
    url: 'https://feeds.feedburner.com/TheHackersNews',
    category: 'news',
  },
  {
    id: 'therecord',
    name: 'The Record (Recorded Future)',
    url: 'https://therecord.media/feed',
    category: 'news',
  },
  {
    id: 'darkreading',
    name: 'Dark Reading',
    url: 'https://www.darkreading.com/rss.xml',
    category: 'news',
  },
  {
    id: 'securityweek',
    name: 'SecurityWeek',
    url: 'https://www.securityweek.com/feed/',
    category: 'news',
  },
  {
    id: 'sans-isc',
    name: 'SANS ISC Diary',
    url: 'https://isc.sans.edu/rssfeed_full.xml',
    category: 'research',
    publisher: 'SANS ISC',
  },
  {
    id: 'cisco-talos',
    name: 'Cisco Talos',
    url: 'https://blog.talosintelligence.com/rss/',
    category: 'research',
    publisher: 'Cisco Talos',
  },
  {
    id: 'unit42',
    name: 'Palo Alto Unit 42',
    url: 'https://unit42.paloaltonetworks.com/feed/',
    category: 'research',
    publisher: 'Palo Alto Unit 42',
  },
  {
    id: 'google-ti',
    name: 'Google / Mandiant TI',
    url: 'https://cloudblog.withgoogle.com/topics/threat-intelligence/rss/',
    category: 'research',
    publisher: 'Google / Mandiant',
  },
  {
    id: 'schneier',
    name: 'Schneier on Security',
    url: 'https://www.schneier.com/feed/atom/',
    category: 'research',
  },
  {
    id: 'msrc-blog',
    name: 'Microsoft Security Blog',
    url: 'https://www.microsoft.com/en-us/security/blog/feed/',
    category: 'research',
    publisher: 'Microsoft',
  },
  {
    id: 'ai-incident-database',
    name: 'AI Incident Database',
    url: 'https://incidentdatabase.ai/rss.xml',
    category: 'research',
    filter_keywords: [
      'deepfake',
      'deepfakes',
      'scam',
      'scams',
      'fraud',
      'phishing',
      'malware',
      'impersonation',
      'voice cloning',
      'cyberattack',
      'hackers',
      'cybersecurity',
      'prompt injection',
    ],
  },
  {
    id: 'embrace-the-red',
    name: 'Embrace The Red',
    url: 'https://embracethered.com/blog/index.xml',
    category: 'research',
  },
  {
    id: 'simonwillison-prompt-injection',
    name: 'Simon Willison (prompt injection)',
    url: 'https://simonwillison.net/tags/prompt-injection.atom',
    category: 'research',
  },
  {
    id: 'owasp-genai',
    name: 'OWASP GenAI',
    url: 'https://genai.owasp.org/feed/',
    category: 'research',
  },
  {
    id: 'openai-news',
    name: 'OpenAI News',
    url: 'https://openai.com/news/rss.xml',
    category: 'research',
    filter_keywords: [
      'security',
      'cyber',
      'cybersecurity',
      'threat',
      'threats',
      'malicious',
      'misuse',
      'vulnerability',
      'vulnerabilities',
      'prompt injection',
      'preparedness',
    ],
  },
  {
    id: 'trailofbits',
    name: 'Trail of Bits',
    url: 'https://blog.trailofbits.com/index.xml',
    category: 'research',
    filter_keywords: [
      'AI',
      'LLM',
      'LLMs',
      'machine learning',
      'prompt injection',
      'MCP',
      'agent',
      'agents',
    ],
  },
  {
    id: 'unit42-threat-research',
    name: 'Unit 42 Threat Research',
    url: 'https://unit42.paloaltonetworks.com/category/threat-research/feed/',
    category: 'research',
    publisher: 'Palo Alto Unit 42',
    topic_of: 'unit42',
    research_label: true,
  },
  {
    id: 'msrc-threat-intel',
    name: 'Microsoft Threat Intelligence',
    url: 'https://www.microsoft.com/en-us/security/blog/topic/threat-intelligence/feed/',
    category: 'research',
    publisher: 'Microsoft',
    topic_of: 'msrc-blog',
  },
  {
    id: 'crowdstrike',
    name: 'CrowdStrike',
    url: 'https://www.crowdstrike.com/en-us/blog/feed',
    category: 'research',
    publisher: 'CrowdStrike',
  },
  {
    id: 'sentinellabs',
    name: 'SentinelLabs',
    url: 'https://www.sentinelone.com/labs/feed/',
    category: 'research',
    publisher: 'SentinelLabs',
  },
  {
    id: 'securelist',
    name: 'Kaspersky Securelist',
    url: 'https://securelist.com/feed/',
    category: 'research',
    publisher: 'Kaspersky Securelist',
  },
  {
    id: 'welivesecurity',
    name: 'ESET WeLiveSecurity',
    url: 'https://www.welivesecurity.com/en/rss/feed/',
    category: 'research',
    publisher: 'ESET WeLiveSecurity',
  },
  {
    id: 'checkpoint-research',
    name: 'Check Point Research',
    url: 'https://research.checkpoint.com/feed/',
    category: 'research',
    publisher: 'Check Point Research',
  },
  {
    id: 'proofpoint',
    name: 'Proofpoint',
    url: 'https://www.proofpoint.com/us/rss.xml',
    category: 'research',
    publisher: 'Proofpoint',
  },
  {
    id: 'recorded-future',
    name: 'Recorded Future',
    url: 'https://www.recordedfuture.com/feed',
    category: 'research',
    publisher: 'Recorded Future',
  },
  {
    id: 'dfir-report',
    name: 'The DFIR Report',
    url: 'https://thedfirreport.com/feed/',
    category: 'research',
    publisher: 'The DFIR Report',
  },
  {
    id: 'elastic-security-labs',
    name: 'Elastic Security Labs',
    url: 'https://www.elastic.co/security-labs/rss/feed.xml',
    category: 'research',
    publisher: 'Elastic Security Labs',
  },
  {
    id: 'sophos-threat-research',
    name: 'Sophos Threat Research',
    url: 'https://news.sophos.com/en-us/category/threat-research/feed/',
    category: 'research',
    publisher: 'Sophos',
  },
];

export const CISA_ADVISORIES_FEED: FeedDefinition = {
  id: 'cisa-advisories',
  name: 'CISA Advisories',
  url: 'https://www.cisa.gov/cybersecurity-advisories/all.xml',
  category: 'advisory',
};

/** The research feed with this id, if there is one. */
export function researchFeed(sourceId: string): FeedDefinition | undefined {
  return GLOBAL_CYBER_FEEDS.find((feed) => feed.id === sourceId && feed.publisher);
}

/** Which feed keeps an article that several carry: topic feed (2), research feed (1), other (0). */
export function researchRank(sourceId: string): 0 | 1 | 2 {
  const feed = researchFeed(sourceId);
  return feed ? (feed.topic_of ? 2 : 1) : 0;
}

export function getActiveRssFeeds(profile: SectorProfile): FeedDefinition[] {
  const excluded = new Set(profile.feeds.exclude_feeds.map((s) => s.toLowerCase()));
  const byId = new Map<string, FeedDefinition>();

  if (profile.feeds.include_global_feeds) {
    for (const feed of GLOBAL_CYBER_FEEDS) {
      if (!excluded.has(feed.id.toLowerCase())) {
        byId.set(feed.id, feed);
      }
    }
  }

  for (const feed of profile.feeds.sector_rss) {
    if (!excluded.has(feed.id.toLowerCase())) {
      byId.set(feed.id, feed);
    }
  }

  return Array.from(byId.values());
}

/** Legislation and regulator sources. A sector asks only those its regulatory watch lists. */
export const REGULATORY_FEEDS: FeedDefinition[] = (
  [
    ['osfi', 'OSFI', 'https://www.osfi-bsif.gc.ca/en/rss.xml'],
    ['cai', 'CAI (Quebec, Law 25)', 'https://www.cai.gouv.qc.ca/actualites', 'cai'],
    ['parliament-bills', 'Parliament of Canada Bills', 'https://www.parl.ca/legisinfo/en/bills/rss', 'bills'],
    ['public-safety-canada', 'Public Safety Canada', 'https://api.io.canada.ca/io-server/gc/news/en/v2?dept=publicsafetycanada&sort=publishedDate&orderBy=desc&pick=20&format=atom'],
    ['eba', 'European Banking Authority', 'https://www.eba.europa.eu/news-press/news/rss.xml'],
    ['eiopa', 'EIOPA', 'https://www.eiopa.europa.eu/node/4770/rss_en'],
    ['esma', 'ESMA', 'https://www.esma.europa.eu/rss.xml', 'esma'],
    ['edpb', 'European Data Protection Board', 'https://www.edpb.europa.eu/feed/news_en'],
    ['ec-digital', 'EC Digital Strategy', 'https://digital-strategy.ec.europa.eu/en/rss.xml'],
    ['federal-register', 'US Federal Register', 'https://www.federalregister.gov/api/v1/documents.json?conditions[term]=cybersecurity&conditions[type][]=RULE&conditions[type][]=PRORULE&conditions[agencies][]=securities-and-exchange-commission&conditions[agencies][]=federal-trade-commission&conditions[agencies][]=homeland-security-department&order=newest&per_page=100&fields[]=title&fields[]=abstract&fields[]=publication_date&fields[]=type&fields[]=html_url&fields[]=effective_on&fields[]=comments_close_on', 'federal-register'],
    ['ftc', 'US Federal Trade Commission', 'https://www.ftc.gov/feeds/press-release.xml'],
    ['occ', 'OCC Bulletins', 'https://www.occ.gov/rss/occ_bulletins.xml'],
    ['osler', 'Osler', 'https://www.osler.com/en/feed/'],
    ['dentons-data', 'Dentons Data', 'https://www.dentonsdata.com/feed/'],
    ['data-protection-report', 'Data Protection Report (NRF)', 'https://www.dataprotectionreport.com/feed/'],
    ['hunton', 'Hunton Privacy', 'https://www.hunton.com/privacy-and-cybersecurity-law-blog/?rss'],
  ] as const
).map(([id, name, url, format]: readonly [string, string, string, FeedDefinition['format']?]) => ({
  id,
  name,
  url,
  category: 'regulatory',
  interval_minutes: 60,
  ...(format ? { format } : {}),
}));

export function getRegulatoryFeeds(config: LoadedSectorConfig): FeedDefinition[] {
  const excluded = new Set(config.profile.feeds.exclude_feeds.map((s) => s.toLowerCase()));
  const listed = config.regulatory_watch?.sources ?? {};
  return REGULATORY_FEEDS.filter((f) => Object.hasOwn(listed, f.id) && !excluded.has(f.id));
}
