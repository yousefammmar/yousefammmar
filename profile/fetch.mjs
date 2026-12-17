// Reads the public GitHub data of the user named in config.json and saves it
// to profile/data/github.json, where render.mjs picks it up.
// Run: GITHUB_TOKEN=... node profile/fetch.mjs
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const token = process.env.GITHUB_TOKEN;
if (!token) {
  console.log('fetch: GITHUB_TOKEN is not set, so nothing was fetched. render.mjs will draw sample data.');
  process.exit(0);
}

const cfg = JSON.parse(await readFile(new URL('./config.json', import.meta.url), 'utf8'));
const login = cfg.username;

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'profile-cards' },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(`GitHub API: ${JSON.stringify(json.errors ?? json)}`);
  return json.data;
}

// 1. Profile basics and the contribution calendar for the past year.
const { user } = await gql(`query($login: String!) {
  user(login: $login) {
    createdAt
    followers { totalCount }
    allRepos: repositories(ownerAffiliations: OWNER, privacy: PUBLIC) { totalCount }
    contributionsCollection {
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount contributionLevel } }
      }
    }
  }
}`, { login });

// 2. Own public repos (not forks): stars and language sizes. Paged, 100 at a time.
let stars = 0;
const langs = new Map();
for (let after = null, more = true; more; ) {
  const d = await gql(`query($login: String!, $after: String) {
    user(login: $login) {
      repositories(first: 100, after: $after, ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false) {
        pageInfo { hasNextPage endCursor }
        nodes { stargazerCount languages(first: 20) { edges { size node { name } } } }
      }
    }
  }`, { login, after });
  const page = d.user.repositories;
  for (const repo of page.nodes) {
    stars += repo.stargazerCount;
    for (const e of repo.languages.edges) langs.set(e.node.name, (langs.get(e.node.name) ?? 0) + e.size);
  }
  more = page.pageInfo.hasNextPage;
  after = page.pageInfo.endCursor;
}

// 3. All-time commits, PRs and issues. One contributionsCollection covers at most a year,
// so ask for every year since the account was created, as aliases in one query.
const now = new Date();
const years = [];
for (let y = new Date(user.createdAt).getUTCFullYear(); y <= now.getUTCFullYear(); y++) years.push(y);
const yearly = await gql(`query($login: String!) { user(login: $login) { ${years.map((y) => `
  y${y}: contributionsCollection(from: "${y}-01-01T00:00:00Z", to: "${y === now.getUTCFullYear() ? now.toISOString() : `${y}-12-31T23:59:59Z`}") {
    totalCommitContributions totalPullRequestContributions totalIssueContributions
  }`).join('')} } }`, { login });
const sum = (key) => years.reduce((n, y) => n + yearly.user[`y${y}`][key], 0);

const LEVEL = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
const cal = user.contributionsCollection.contributionCalendar;
const data = {
  login,
  followers: user.followers.totalCount,
  repos: user.allRepos.totalCount,
  stars,
  commits: sum('totalCommitContributions'),
  prs: sum('totalPullRequestContributions'),
  issues: sum('totalIssueContributions'),
  languages: [...langs].map(([name, size]) => ({ name, size })).sort((a, b) => b.size - a.size),
  calendar: {
    total: cal.totalContributions,
    days: cal.weeks.flatMap((w) => w.contributionDays).map((d) => ({
      date: d.date, count: d.contributionCount, level: LEVEL[d.contributionLevel] ?? 0,
    })),
  },
};

await mkdir(new URL('./data/', import.meta.url), { recursive: true });
await writeFile(new URL('./data/github.json', import.meta.url), JSON.stringify(data, null, 2));
console.log(`fetch: saved data for ${login}: ${data.commits} commits, ${data.prs} PRs, ${data.issues} issues, ${stars} stars, ${data.repos} repos.`);
