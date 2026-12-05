require("dotenv").config();
const { addonBuilder, serveHTTP } = require("stremio-addon-sdk");

const manifest = {
  id: "org.local.smartepisodeguard",
  version: "0.4.1",
  name: "Smart Episode Guard",
  description:
    "Episode guard for P2P series up to 1080p: filters wrong episodes/seasons, blocks suspicious files & 4K, and ranks clean matches.",
  resources: ["stream"],
  types: ["series"],
  idPrefixes: ["tt"],
  catalogs: []
};

const builder = new addonBuilder(manifest);

// قاعدة حالات اختبارية متنوعة (تقدر تزيد فيها أو تبدل فيها بلا ما تخاف)
const testPool = [
  // حالات صحيحة 1080p و 720p
  {
    title: "Series.S01E01.1080p.WEB-DL.DDP5.1.H264-FLUX",
    season: 1,
    episode: 1,
    resolution: "1080p",
    seeders: 82,
    infoHash: "0123456789abcdef0123456789abcdef01234567"
  },
  {
    title: "Series.S01E01.720p.HDTV.x264-TEAM",
    season: 1,
    episode: 1,
    resolution: "720p",
    seeders: 29,
    infoHash: "1111222233334444555566667777888899990000"
  },
  {
    title: "Series.S01E02.1080p.WEB-DL.x264-GROUP",
    season: 1,
    episode: 2,
    resolution: "1080p",
    seeders: 64,
    infoHash: "2222333344445555666677778888999900001111"
  },
  {
    title: "Series.S01E02.1x02.720p.WEBRip",
    season: 1,
    episode: 2,
    resolution: "720p",
    seeders: 18,
    infoHash: "3333444455556666777788889999000011112222"
  },
  // حالات خاصها تتمنع (موسم غلط / حلقة غالطة / 4K / SAMPLE)
  {
    title: "Series.S02E01.1080p.WEB-DL.x264",
    season: 2,
    episode: 1,
    resolution: "1080p",
    seeders: 110,
    infoHash: "4444555566667777888899990000111122223333"
  },
  {
    title: "Series.S01E05.1080p.WEB-DL.x264",
    season: 1,
    episode: 5,
    resolution: "1080p",
    seeders: 95,
    infoHash: "5555666677778888999900001111222233334444"
  },
  {
    title: "Series.S01E01.2160p.4K.WEB-DL.DV",
    season: 1,
    episode: 1,
    resolution: "2160p",
    seeders: 150,
    infoHash: "6666777788889999000011112222333344445555"
  },
  {
    title: "Series.S01E01.1080p.SAMPLE.mkv",
    season: 1,
    episode: 1,
    resolution: "1080p",
    seeders: 40,
    infoHash: "7777888899990000111122223333444455556666"
  }
];

function parseReleaseInfo(item, targetSeason) {
  const title = String(item.title || "");
  const clean = title.toLowerCase();

  let season = item.season != null ? Number(item.season) : null;
  let episode = item.episode != null ? Number(item.episode) : null;

  const sxxExx = clean.match(/\bs(\d{1,2})[\s._-]*e(\d{1,2})\b/i);
  const xFormat = clean.match(/\b(\d{1,2})x(\d{1,2})\b/i);
  const seasonWord = clean.match(/\bseason[\s._-]*(\d{1,2})\b/i);
  const eOnly = clean.match(/\be(\d{1,2})\b/i);

  if (sxxExx) {
    season = Number(sxxExx[1]);
    episode = Number(sxxExx[2]);
  } else if (xFormat) {
    season = Number(xFormat[1]);
    episode = Number(xFormat[2]);
  } else if (eOnly) {
    episode = Number(eOnly[1]);
    if (season === null && seasonWord) {
      season = Number(seasonWord[1]);
    } else if (season === null && targetSeason) {
      season = targetSeason;
    }
  }

  const isSuspicious =
    /\b(sample|trailer|cam|ts|telesync|scr|screener|fake|password|xxx)\b/i.test(
      clean
    );

  const isSeasonPack =
    Boolean(item.isSeasonPackHint) ||
    (/\b(season[\s._-]?\d+|complete|batch|pack|all[\s._-]?episodes)\b/i.test(
      clean
    ) &&
      !sxxExx &&
      !xFormat);

  const resolution = String(item.resolution || "1080p")
    .toLowerCase()
    .trim();

  return { season, episode, isSuspicious, isSeasonPack, resolution };
}

function isAllowedResolution(res = "") {
  return !["2160p", "4k", "uhd"].includes(String(res).toLowerCase().trim());
}

function scoreCandidate(item, parsed) {
  let score = 0;
  if (!parsed.isSeasonPack) score += 30;
  else score += 8;

  if (parsed.resolution === "1080p") score += 20;
  else if (parsed.resolution === "720p") score += 12;
  else score += 5;

  const seeders = Number(item.seeders || 0);
  score += Math.min(seeders, 50);

  return score;
}

builder.defineStreamHandler(({ type, id }) => {
  if (type !== "series") {
    return Promise.resolve({ streams: [] });
  }

  const [imdbId, rawSeason, rawEpisode] = String(id).split(":");
  const targetSeason = Number(rawSeason);
  const targetEpisode = Number(rawEpisode);

  if (!imdbId || !targetSeason || !targetEpisode) {
    return Promise.resolve({ streams: [] });
  }

  const filtered = testPool
    .map((item) => {
      const parsed = parseReleaseInfo(item, targetSeason);
      return { item, parsed };
    })
    .filter(({ item, parsed }) => {
      if (!item.infoHash && !item.url) return false;
      if (parsed.isSuspicious) return false;
      if (!isAllowedResolution(parsed.resolution)) return false;
      if (parsed.season !== targetSeason || parsed.episode !== targetEpisode) {
        return false;
      }
      return true;
    })
    .map(({ item, parsed }) => ({
      ...item,
      parsed,
      score: scoreCandidate(item, parsed)
    }))
    .sort((a, b) => b.score - a.score);

  const code = `S${String(targetSeason).padStart(2, "0")}E${String(
    targetEpisode
  ).padStart(2, "0")}`;

  const streams = filtered.map((entry) => ({
    name: `Guard ✅ · ${entry.parsed.resolution.toUpperCase()}`,
    title: `${entry.title}\n📺 ${code} · 🌱 ${entry.seeders} · 🎯 ${entry.score}\n🔎 ${imdbId}`,
    infoHash: entry.infoHash
  }));

  return Promise.resolve({ streams });
});

const PORT = Number(process.env.PORT) || 7001;
serveHTTP(builder.getInterface(), { port: PORT }).then(({ url }) => {
  console.log("Smart Episode Guard V0.4.1 running at:", url);
});