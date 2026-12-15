import { createServer as createHttpServer } from "node:http";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const defaultDataFile = path.join(rootDir, ".runtime", "league.json");
const defaultJsonBinId = "6ac3d214ffd5d160534fd41a";
const jsonBinBaseUrl = "https://api.jsonbin.io/v3/b";
const defaultMaps = ["Ancient", "Anubis", "Dust2", "Inferno", "Mirage", "Nuke", "Train", "Vertigo"];
const tierValues = { 1: 1.5, 2: 1, 3: 0.5, 4: 0.25 };

async function loadLocalEnv() {
  let content;
  try {
    content = await readFile(path.join(rootDir, ".env"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator < 1) continue;
    const name = trimmed.slice(0, separator).trim();
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name) || process.env[name] !== undefined) continue;
    let value = trimmed.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (value) process.env[name] = value;
  }
}

await loadLocalEnv();

const cookieName = "cs2_admin_session";
const sessionLifetimeMs = 8 * 60 * 60 * 1000;
const seedState = {
  admin: null,
  nextMatchId: 4,
  nextTournamentId: 1,
  maps: defaultMaps,
  players: ["m0NESY", "NiKo", "ropz", "b1t", "Snax", "donk", "ZywOo", "siuhy", "frozen", "JL"],
  playerTiers: {},
  sigmaPoints: {},
  tournaments: [],
  matches: [
    {
      id: 1, date: "2026-03-30", map: "Nuke", a: "Team Alpha", b: "Team Omega", scoreA: 13, scoreB: 6,
      lineups: { a: ["m0NESY", "NiKo", "ropz", "b1t", "Snax"], b: ["donk", "ZywOo", "siuhy", "frozen", "JL"] },
      stats: {
        m0NESY: [22, 12, 4, 94], NiKo: [20, 14, 6, 89], ropz: [17, 18, 4, 81], b1t: [15, 13, 3, 75], Snax: [13, 14, 8, 68],
        donk: [22, 15, 4, 96], ZywOo: [21, 17, 4, 94], siuhy: [10, 18, 7, 56], frozen: [11, 18, 4, 64], JL: [14, 19, 4, 70]
      }
    },
    {
      id: 2, date: "2026-03-29", map: "Inferno", a: "Team Alpha", b: "Team Omega", scoreA: 11, scoreB: 13,
      lineups: { a: ["m0NESY", "NiKo", "ropz", "b1t", "Snax"], b: ["donk", "ZywOo", "siuhy", "frozen", "JL"] },
      stats: {
        m0NESY: [20, 12, 4, 93.5], NiKo: [19, 14, 6, 90.3], ropz: [17, 17, 4, 80], b1t: [15, 13, 3, 74], Snax: [12, 14, 7, 67],
        donk: [20, 14, 4, 94], ZywOo: [21, 16, 4, 93], siuhy: [9, 18, 7, 55], frozen: [11, 18, 4, 63], JL: [13, 18, 4, 70]
      }
    },
    {
      id: 3, date: "2026-03-28", map: "Mirage", a: "Team Alpha", b: "Team Omega", scoreA: 13, scoreB: 9,
      lineups: { a: ["m0NESY", "NiKo", "ropz", "b1t", "Snax"], b: ["donk", "ZywOo", "siuhy", "frozen", "JL"] },
      stats: {
        m0NESY: [20, 12, 4, 93.3], NiKo: [19, 13, 6, 89.5], ropz: [16, 17, 4, 81.4], b1t: [15, 12, 3, 74.8], Snax: [12, 14, 8, 69],
        donk: [20, 15, 3, 95.6], ZywOo: [21, 16, 3, 95.6], siuhy: [9, 19, 7, 55.2], frozen: [10, 18, 5, 62], JL: [13, 18, 3, 70.6]
      }
    }
  ]
};

function json(res, status, value, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  res.end(JSON.stringify(value));
}

function requestCookie(req, name) {
  const cookies = (req.headers.cookie || "").split(";");
  const entry = cookies.map(value => value.trim()).find(value => value.startsWith(`${name}=`));
  return entry ? entry.slice(name.length + 1) : "";
}

function cookieHeader(req, token, maxAge) {
  const forwardedProtocol = req.headers["x-forwarded-proto"];
  const secure = req.socket.encrypted || forwardedProtocol === "https";
  return `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

function validOrigin(req) {
  if (!req.headers.origin) return true;
  try {
    return new URL(req.headers.origin).host === req.headers.host;
  } catch {
    return false;
  }
}

async function readJson(req) {
  if (!req.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
    const error = new Error("Wymagany jest format JSON.");
    error.status = 415;
    throw error;
  }
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1_000_000) {
      const error = new Error("Żądanie jest za duże.");
      error.status = 413;
      throw error;
    }
  }
  try {
    return JSON.parse(raw || "{}");
  } catch {
    const error = new Error("Nieprawidłowy JSON.");
    error.status = 400;
    throw error;
  }
}

function validatePassword(password) {
  return typeof password === "string" && password.length >= 6 && password.length <= 200;
}

function makePasswordHash(password, salt = randomBytes(16).toString("hex")) {
  return { salt, hash: scryptSync(password, salt, 64).toString("hex") };
}

function verifyPassword(password, account) {
  if (typeof password !== "string" || !account) return false;
  const actual = scryptSync(password, account.salt, 64);
  const expected = Buffer.from(account.hash, "hex");
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}

function validatePlayerName(name) {
  return typeof name === "string" && /^[\p{L}\p{N}_.-]{2,24}$/u.test(name.trim());
}

function validNumber(value, max = 1000) {
  return Number.isInteger(value) && value >= 0 && value <= max;
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validateMatchInput(body, players, maps) {
  const scoreA = Number(body.scoreA);
  const scoreB = Number(body.scoreB);
  const teamA = typeof body.a === "string" ? body.a.trim() : "";
  const teamB = typeof body.b === "string" ? body.b.trim() : "";
  const lineups = body.lineups;
  if (!validDate(body.date) || !maps.includes(body.map) ||
      !/^[\p{L}\p{N}][\p{L}\p{N} .&'_-]{1,31}$/u.test(teamA) || !/^[\p{L}\p{N}][\p{L}\p{N} .&'_-]{1,31}$/u.test(teamB) || teamA.toLowerCase() === teamB.toLowerCase() ||
      !validNumber(scoreA, 99) || !validNumber(scoreB, 99) || scoreA === scoreB) {
    return { error: "Sprawdź datę, mapę, drużyny i wynik meczu." };
  }
  if (!Array.isArray(lineups?.a) || !Array.isArray(lineups?.b) || lineups.a.length !== 5 || lineups.b.length !== 5) {
    return { error: "Wybierz po 5 różnych zawodników zarejestrowanych na mecz." };
  }
  const selectedPlayers = [...lineups.a, ...lineups.b];
  if (new Set(selectedPlayers).size !== 10 || selectedPlayers.some(name => !players.includes(name))) {
    return { error: "Wybierz po 5 różnych zawodników zarejestrowanych na mecz." };
  }
  const stats = {};
  for (const name of selectedPlayers) {
    if (!Array.isArray(body.stats?.[name]) || body.stats[name].length < 4) {
      return { error: `Uzupełnij statystyki zawodnika ${name}.` };
    }
    const [kills, deaths, assists, adr, headshots = 0] = body.stats[name].map(Number);
    if (![kills, deaths, assists, headshots].every(value => validNumber(value, 1000)) || !Number.isFinite(adr) || adr < 0 || headshots > 100) {
      return { error: `Nieprawidłowe statystyki zawodnika ${name}.` };
    }
    stats[name] = [kills, deaths, assists, adr, headshots];
  }
  return {
    match: {
      date: body.date, map: body.map, a: teamA, b: teamB, scoreA, scoreB,
      lineups: { a: [...lineups.a], b: [...lineups.b] }, stats
    }
  };
}

function balancedTeamSplit(names, playerTiers) {
  const players = names.map(name => ({ name, value: tierValues[playerTiers[name]] ?? tierValues[2] }));
  const totalValue = players.reduce((total, player) => total + player.value, 0);
  const candidates = [];
  let smallestDifference = Infinity;
  const teamA = [];

  function choosePlayers(start, teamValue) {
    if (teamA.length === 5) {
      const difference = Math.abs(totalValue - teamValue * 2);
      if (difference < smallestDifference - 1e-9) {
        smallestDifference = difference;
        candidates.length = 0;
      }
      if (Math.abs(difference - smallestDifference) < 1e-9) candidates.push([...teamA]);
      return;
    }
    const needed = 5 - teamA.length;
    for (let index = start; index <= players.length - needed; index++) {
      teamA.push(players[index]);
      choosePlayers(index + 1, teamValue + players[index].value);
      teamA.pop();
    }
  }

  choosePlayers(0, 0);
  const chosenTeamA = candidates[Math.floor(Math.random() * candidates.length)];
  const teamAPlayers = new Set(chosenTeamA.map(player => player.name));
  return {
    a: chosenTeamA.map(player => player.name),
    b: players.filter(player => !teamAPlayers.has(player.name)).map(player => player.name)
  };
}

function tournamentStandings(group) {
  const standings = group.teams.map(name => ({ name, played: 0, wins: 0, points: 0, roundsFor: 0, roundsAgainst: 0 }));
  for (const match of group.matches) {
    if (!match.winner) continue;
    const teamA = standings.find(team => team.name === match.teamA);
    const teamB = standings.find(team => team.name === match.teamB);
    teamA.played++;
    teamB.played++;
    teamA.roundsFor += match.scoreA;
    teamA.roundsAgainst += match.scoreB;
    teamB.roundsFor += match.scoreB;
    teamB.roundsAgainst += match.scoreA;
    if (match.winner === teamA.name) {
      teamA.wins++;
      teamA.points += 3;
    } else {
      teamB.wins++;
      teamB.points += 3;
    }
  }
  const headToHead = (teamAName, teamBName) => {
    const matches = group.matches.filter(match =>
      match.winner &&
      ((match.teamA === teamAName && match.teamB === teamBName) ||
       (match.teamA === teamBName && match.teamB === teamAName))
    );
    if (!matches.length) return null;
    let pointsA = 0;
    let roundDiffA = 0;
    for (const match of matches) {
      if (match.teamA === teamAName) {
        roundDiffA += match.scoreA - match.scoreB;
        if (match.winner === teamAName) pointsA += 3;
      } else {
        roundDiffA += match.scoreB - match.scoreA;
        if (match.winner === teamAName) pointsA += 3;
      }
    }
    return { pointsA, roundDiffA };
  };
  return standings.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    const diffA = a.roundsFor - a.roundsAgainst;
    const diffB = b.roundsFor - b.roundsAgainst;
    if (diffB !== diffA) return diffB - diffA;
    const direct = headToHead(a.name, b.name);
    if (direct) {
      const directB = headToHead(b.name, a.name);
      if (direct.pointsA !== directB.pointsA) return directB.pointsA - direct.pointsA;
      if (direct.roundDiffA !== directB.roundDiffA) return directB.roundDiffA - direct.roundDiffA;
    }
    return b.roundsFor - a.roundsFor || a.name.localeCompare(b.name);
  });
}

function assignTournamentMatchTeams(match, teamA, teamB) {
  if (match.teamA !== teamA || match.teamB !== teamB) {
    match.scoreA = null;
    match.scoreB = null;
    match.winner = null;
    match.map = null;
    match.stats = {};
    delete match.rosters;
    delete match.mapResults;
  }
  match.teamA = teamA;
  match.teamB = teamB;
}

function isBo3TournamentMatch(tournament, match) {
  if (tournament.format === "single_elimination") return false;
  if (!tournament?.rounds?.length || !Array.isArray(tournament.rounds)) return false;
  const allMatches = tournament.rounds.flat();
  return allMatches.includes(match) && tournament.rounds.length > 1 && (
    tournament.rounds[0].includes(match) || tournament.rounds.at(-1).includes(match)
  );
}

function normalizeBo3MapResults(mapResults) {
  if (!Array.isArray(mapResults)) return [];
  return mapResults
    .filter(entry => entry && typeof entry === "object")
    .map(entry => ({
      map: typeof entry.map === "string" ? entry.map.trim() : "",
      scoreA: Number(entry.scoreA),
      scoreB: Number(entry.scoreB)
    }))
    .filter(entry => entry.map && Number.isInteger(entry.scoreA) && Number.isInteger(entry.scoreB) && entry.scoreA >= 0 && entry.scoreB >= 0);
}

function refreshTournamentBracket(tournament) {
  if (tournament.format === "league_playoffs") {
    for (const match of tournament.groups[0]?.matches || []) {
      match.winner = match.scoreA === null || match.scoreB === null ? null : match.scoreA > match.scoreB ? match.teamA : match.teamB;
    }
    const leagueComplete = tournament.groups.length === 1 &&
      tournament.leagueFinished &&
      tournament.groups[0].matches.every(match => match.winner);
    if (leagueComplete) {
      const standings = tournamentStandings(tournament.groups[0]);
      let unresolvedTie = false;
      for (let i = 0; i < 4; i++) {
        for (let j = i + 1; j < 4; j++) {
          const teamA = standings[i];
          const teamB = standings[j];
          const samePrimaryResult = teamA.points === teamB.points &&
            (teamA.roundsFor - teamA.roundsAgainst) === (teamB.roundsFor - teamB.roundsAgainst);
          const directMatch = tournament.groups[0].matches.some(match => match.winner &&
            ((match.teamA === teamA.name && match.teamB === teamB.name) ||
             (match.teamA === teamB.name && match.teamB === teamA.name)));
          if (samePrimaryResult && !directMatch) unresolvedTie = true;
        }
      }
      if (!unresolvedTie) {
        const semifinalTeams = [[standings[0].name, standings[3].name], [standings[1].name, standings[2].name]];
        if (!tournament.rounds.length) {
          tournament.rounds = [[
            { teamA: null, teamB: null, scoreA: null, scoreB: null, winner: null, stats: {} },
            { teamA: null, teamB: null, scoreA: null, scoreB: null, winner: null, stats: {} }
          ], [{ teamA: null, teamB: null, scoreA: null, scoreB: null, winner: null, stats: {} }]];
        }
        semifinalTeams.forEach(([teamA, teamB], index) => assignTournamentMatchTeams(tournament.rounds[0][index], teamA, teamB));
      }
    }
  } else if (tournament.format === "groups_playoffs") {
    for (const group of tournament.groups) {
      for (const match of group.matches) {
        match.winner = match.scoreA === null || match.scoreB === null ? null : match.scoreA > match.scoreB ? match.teamA : match.teamB;
      }
    }
    const groupsComplete = tournament.groups.length === 2 && tournament.groups.every(group => group.matches.every(match => match.winner));
    if (groupsComplete) {
      const [groupA, groupB] = tournament.groups.map(tournamentStandings);
      const semifinalTeams = [[groupA[0].name, groupB[1].name], [groupB[0].name, groupA[1].name]];
      if (!tournament.rounds.length) {
        tournament.rounds = [[
          { teamA: null, teamB: null, scoreA: null, scoreB: null, winner: null, stats: {} },
          { teamA: null, teamB: null, scoreA: null, scoreB: null, winner: null, stats: {} }
        ], [{ teamA: null, teamB: null, scoreA: null, scoreB: null, winner: null, stats: {} }]];
      }
      semifinalTeams.forEach(([teamA, teamB], index) => assignTournamentMatchTeams(tournament.rounds[0][index], teamA, teamB));
    }
  }
  for (let roundIndex = 0; roundIndex < tournament.rounds.length; roundIndex++) {
    const round = tournament.rounds[roundIndex];
    const previousRound = tournament.rounds[roundIndex - 1];
    for (let matchIndex = 0; matchIndex < round.length; matchIndex++) {
      const match = round[matchIndex];
      if (previousRound) {
        assignTournamentMatchTeams(
          match,
          previousRound[matchIndex * 2]?.winner || null,
          previousRound[matchIndex * 2 + 1]?.winner || null
        );
      }
      if (!match.teamA || !match.teamB) {
        match.scoreA = null;
        match.scoreB = null;
        const isFirstRoundBye = !previousRound && Boolean(match.teamA) !== Boolean(match.teamB);
        match.winner = isFirstRoundBye ? match.teamA || match.teamB : null;
      } else if (match.scoreA !== null && match.scoreB !== null) {
        match.winner = match.scoreA > match.scoreB ? match.teamA : match.teamB;
      } else {
        match.winner = null;
      }
      match.stats ||= {};
    }
  }
  const finalMatch = tournament.rounds.at(-1)?.[0];
  tournament.status = finalMatch?.winner ? "completed" : tournament.rounds.length || tournament.groups.length ? "in_progress" : tournament.status;
}

function validTournamentRoster(roster, tournament, players, teamIndex = -1) {
  const allowedPlayers = new Set([...players, ...(tournament.tournamentPlayers || [])]);
  if (!Array.isArray(roster) || roster.length > 5 || new Set(roster).size !== roster.length || roster.some(name => !allowedPlayers.has(name))) return false;
  const otherPlayers = tournament.teams.flatMap((team, index) => index === teamIndex ? [] : team.players || []);
  return roster.every(name => !otherPlayers.includes(name));
}

function validTournamentStats(stats, tournament, rosters, players) {
  const roster = [...rosters.a, ...rosters.b];
  const availablePlayers = new Set([...players, ...(tournament.tournamentPlayers || [])]);
  if (roster.length !== 10 || new Set(roster).size !== 10 || roster.some(name => !availablePlayers.has(name))) return false;
  return roster.every(name => {
    if (!Array.isArray(stats?.[name]) || stats[name].length !== 5) return false;
    const [kills, deaths, assists, adr, headshots] = stats[name].map(Number);
    return [kills, deaths, assists, headshots].every(value => validNumber(value, 1000)) && Number.isFinite(adr) && adr >= 0 && headshots <= 100;
  });
}

export async function createAppServer({
  dataFile = process.env.DATA_FILE || defaultDataFile,
  jsonBinId = process.env.JSONBIN_BIN_ID || defaultJsonBinId,
  jsonBinMasterKey = process.env.JSONBIN_MASTER_KEY,
  fetchImpl = globalThis.fetch
} = {}) {
  const sessions = new Map();
  const loginAttempts = new Map();
  const remoteStore = jsonBinMasterKey ? {
    url: `${jsonBinBaseUrl}/${encodeURIComponent(jsonBinId)}`,
    headers: { "Content-Type": "application/json", "X-Master-Key": jsonBinMasterKey }
  } : null;
  let state;

  if (remoteStore) {
    const response = await fetchImpl(remoteStore.url, { method: "GET", headers: remoteStore.headers });
    if (!response.ok) throw new Error(`JSONBin GET failed (${response.status}); sprawdź BIN ID i JSONBIN_MASTER_KEY.`);
    const payload = await response.json();
    state = payload.record ?? payload;
    if (!state || !Array.isArray(state.players) || !Array.isArray(state.matches)) {
      throw new Error("JSONBin zwrócił dane w nieprawidłowym formacie ligi.");
    }
  } else {
    try {
      state = JSON.parse(await readFile(dataFile, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      state = structuredClone(seedState);
      await mkdir(path.dirname(dataFile), { recursive: true });
      await writeFile(dataFile, JSON.stringify(state, null, 2), { mode: 0o600 });
    }
  }

  async function persist() {
    if (remoteStore) {
      const response = await fetchImpl(remoteStore.url, {
        method: "PUT",
        headers: remoteStore.headers,
        body: JSON.stringify(state)
      });
      if (!response.ok) throw new Error(`JSONBin PUT failed (${response.status}).`);
      return;
    }
    await mkdir(path.dirname(dataFile), { recursive: true });
    const temporaryFile = `${dataFile}.${randomBytes(5).toString("hex")}.tmp`;
    await writeFile(temporaryFile, JSON.stringify(state, null, 2), { mode: 0o600 });
    await rename(temporaryFile, dataFile);
  }

  if (!Array.isArray(state.players)) {
    const previousTeams = state.teams || {};
    const previousBench = state.bench || {};
    state.players = [...new Set([...Object.values(previousTeams).flat(), ...Object.values(previousBench).flat()])];
    state.matches = state.matches.map(match => ({
      ...match,
      lineups: match.lineups || {
        a: [...(previousTeams[match.a] || []), ...(previousBench[match.a] || [])].filter(name => match.stats?.[name]),
        b: [...(previousTeams[match.b] || []), ...(previousBench[match.b] || [])].filter(name => match.stats?.[name])
      }
    }));
    delete state.teams;
    delete state.bench;
    delete state.roles;
    await persist();
  }
  if (!state.sigmaPoints) {
    state.sigmaPoints = {};
    await persist();
  }
  if (!Array.isArray(state.maps)) {
    state.maps = [...new Set([...defaultMaps, ...state.matches.map(match => match.map).filter(map => typeof map === "string")])];
    await persist();
  }
  if (!state.playerTiers || typeof state.playerTiers !== "object" || Array.isArray(state.playerTiers)) {
    state.playerTiers = {};
    await persist();
  }
  let tournamentStateChanged = false;
  if (!Array.isArray(state.tournaments)) {
    state.tournaments = [];
    tournamentStateChanged = true;
  }
  if (!Number.isInteger(state.nextTournamentId)) {
    state.nextTournamentId = Math.max(0, ...state.tournaments.map(tournament => tournament.id || 0)) + 1;
    tournamentStateChanged = true;
  }
  for (const tournament of state.tournaments) {
    if (!Number.isInteger(tournament.teamCount)) {
      tournament.teamCount = 8;
      tournamentStateChanged = true;
    }
    if (!tournament.format) {
      tournament.format = "single_elimination";
      tournamentStateChanged = true;
    }
    if (typeof tournament.pairingMode !== "string") {
      tournament.pairingMode = tournament.format === "league_playoffs" ? "manual" : "automatic";
      tournamentStateChanged = true;
    }
    if (typeof tournament.leagueFinished !== "boolean") {
      tournament.leagueFinished = false;
      tournamentStateChanged = true;
    }
    if (!Array.isArray(tournament.groups)) {
      tournament.groups = [];
      tournamentStateChanged = true;
    }
    if (!Array.isArray(tournament.tournamentPlayers)) {
      tournament.tournamentPlayers = [];
      tournamentStateChanged = true;
    }
    if (!Array.isArray(tournament.rounds)) {
      tournament.rounds = [];
      tournamentStateChanged = true;
    }
    if (!Array.isArray(tournament.teams) || tournament.teams.some(team => typeof team === "string" || !Array.isArray(team.players))) {
      tournament.teams = (tournament.teams || []).map(team => typeof team === "string" ? { name: team, players: [] } : { ...team, players: team.players || [] });
      tournamentStateChanged = true;
    }
    const rosterOnlyPlayers = tournament.teams.flatMap(team => team.players).filter(name => !state.players.includes(name));
    if (rosterOnlyPlayers.some(name => !tournament.tournamentPlayers.includes(name))) {
      tournament.tournamentPlayers = [...new Set([...tournament.tournamentPlayers, ...rosterOnlyPlayers])];
      tournamentStateChanged = true;
    }
    const bracketBeforeRefresh = JSON.stringify(tournament);
    for (const round of tournament.rounds || []) {
      for (const match of round) match.stats ||= {};
    }
    refreshTournamentBracket(tournament);
    if (JSON.stringify(tournament) !== bracketBeforeRefresh) tournamentStateChanged = true;
  }
  if (tournamentStateChanged) await persist();

  function currentSession(req) {
    const token = requestCookie(req, cookieName);
    const session = sessions.get(token);
    if (!session) return null;
    if (session.expiresAt < Date.now()) {
      sessions.delete(token);
      return null;
    }
    session.expiresAt = Date.now() + sessionLifetimeMs;
    return session;
  }

  function createSession(req, res, username) {
    const token = randomBytes(32).toString("base64url");
    sessions.set(token, { username, expiresAt: Date.now() + sessionLifetimeMs });
    res.setHeader("Set-Cookie", cookieHeader(req, token, sessionLifetimeMs / 1000));
  }

  async function handleApi(req, res, url) {
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "Allow": "GET, POST, DELETE, OPTIONS" });
      res.end();
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/state") {
      const session = currentSession(req);
      const responseState = {
        players: state.players,
        maps: state.maps,
        sigmaPoints: state.sigmaPoints,
        matches: state.matches,
        tournaments: state.tournaments,
        adminConfigured: Boolean(state.admin),
        isAdmin: Boolean(session),
        username: session?.username || null
      };
      if (session) responseState.playerTiers = state.playerTiers;
      json(res, 200, responseState);
      return;
    }

    if (!["GET", "HEAD"].includes(req.method) && !validOrigin(req)) {
      json(res, 403, { error: "Odrzucono żądanie z innej domeny." });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/setup") {
      if (state.admin) {
        json(res, 409, { error: "Konto administratora jest już skonfigurowane." });
        return;
      }
      const body = await readJson(req);
      const username = typeof body.username === "string" ? body.username.trim() : "";
      if (!/^[a-zA-Z0-9._-]{3,24}$/.test(username) || !validatePassword(body.password)) {
        json(res, 400, { error: "Podaj login (3–24 znaki) i hasło o długości co najmniej 6 znaków." });
        return;
      }
      state.admin = { username, ...makePasswordHash(body.password) };
      await persist();
      createSession(req, res, username);
      json(res, 201, { ok: true, username });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/login") {
      const ip = req.socket.remoteAddress || "unknown";
      const attempts = loginAttempts.get(ip);
      if (attempts && attempts.resetAt > Date.now() && attempts.count >= 10) {
        json(res, 429, { error: "Za dużo prób logowania. Spróbuj ponownie za 15 minut." });
        return;
      }
      const body = await readJson(req);
      const passwordMatches = verifyPassword(body.password, state.admin);
      const usernameMatches = typeof body.username === "string" && body.username === state.admin?.username;
      if (!usernameMatches || !passwordMatches) {
        const current = loginAttempts.get(ip);
        loginAttempts.set(ip, current?.resetAt > Date.now()
          ? { count: current.count + 1, resetAt: current.resetAt }
          : { count: 1, resetAt: Date.now() + 15 * 60 * 1000 });
        json(res, 401, { error: "Nieprawidłowy login lub hasło." });
        return;
      }
      loginAttempts.delete(ip);
      createSession(req, res, state.admin.username);
      json(res, 200, { ok: true, username: state.admin.username });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/logout") {
      const token = requestCookie(req, cookieName);
      sessions.delete(token);
      json(res, 200, { ok: true }, { "Set-Cookie": cookieHeader(req, "", 0) });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/draft/balance") {
      const body = await readJson(req);
      const names = body.players;
      if (!Array.isArray(names) || names.length !== 10 || new Set(names).size !== 10 || names.some(name => !state.players.includes(name))) {
        json(res, 400, { error: "Wybierz dokładnie 10 różnych zarejestrowanych zawodników." });
        return;
      }
      json(res, 200, { teams: balancedTeamSplit(names, state.playerTiers) });
      return;
    }

    const session = currentSession(req);
    if (!session) {
      json(res, 401, { error: "Zaloguj się jako administrator." });
      return;
    }

    const playerTierMatch = url.pathname.match(/^\/api\/admin\/players\/([^/]+)\/tier$/);
    if (req.method === "PUT" && playerTierMatch) {
      const name = decodeURIComponent(playerTierMatch[1]);
      if (!state.players.includes(name)) {
        json(res, 404, { error: "Nie znaleziono zawodnika." });
        return;
      }
      const body = await readJson(req);
      if (!Number.isInteger(body.tier) || !Object.hasOwn(tierValues, body.tier)) {
        json(res, 400, { error: "Wybierz tier od 1 do 4." });
        return;
      }
      state.playerTiers[name] = body.tier;
      await persist();
      json(res, 200, { ok: true, name, tier: body.tier, value: tierValues[body.tier] });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/admin/maps") {
      const body = await readJson(req);
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{1,31}$/u.test(name)) {
        json(res, 400, { error: "Nazwa mapy musi mieć 2–32 znaki: litery, cyfry, spacje, kropki, myślniki lub podkreślenia." });
        return;
      }
      if (state.maps.some(map => map.toLowerCase() === name.toLowerCase())) {
        json(res, 409, { error: "Mapa o takiej nazwie już istnieje." });
        return;
      }
      state.maps.push(name);
      await persist();
      json(res, 201, { ok: true, map: name, maps: state.maps });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/admin/players") {
      const body = await readJson(req);
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!validatePlayerName(name)) {
        json(res, 400, { error: "Nick musi mieć 2–24 znaki: litery, cyfry, kropkę, myślnik lub podkreślenie." });
        return;
      }
      const tournamentOnlyPlayerExists = state.tournaments.some(tournament =>
        (tournament.tournamentPlayers || []).some(player => player.toLowerCase() === name.toLowerCase()));
      if (state.players.some(player => player.toLowerCase() === name.toLowerCase()) || tournamentOnlyPlayerExists) {
        json(res, 409, { error: "Zawodnik o takim nicku już istnieje w lidze lub w jednym z turniejów." });
        return;
      }
      state.players.push(name);
      await persist();
      json(res, 201, { ok: true, name });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/admin/sigma-points") {
      const body = await readJson(req);
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const delta = body.delta;
      if (!state.players.includes(name)) {
        json(res, 404, { error: "Nie znaleziono zawodnika." });
        return;
      }
      if (delta !== 1 && delta !== -1) {
        json(res, 400, { error: "Zmiana musi wynosić dokładnie +1 albo -1 punkt." });
        return;
      }
      const currentPoints = state.sigmaPoints[name] || 0;
      if (delta === -1 && currentPoints === 0) {
        json(res, 409, { error: "Zawodnik nie ma punktów do odjęcia." });
        return;
      }
      state.sigmaPoints[name] = currentPoints + delta;
      await persist();
      json(res, 200, { ok: true, name, points: state.sigmaPoints[name] });
      return;
    }

    const deletePlayerMatch = url.pathname.match(/^\/api\/admin\/players\/([^/]+)$/);
    if (req.method === "DELETE" && deletePlayerMatch) {
      const name = decodeURIComponent(deletePlayerMatch[1]);
      if (!state.players.includes(name)) {
        json(res, 404, { error: "Nie znaleziono zawodnika." });
        return;
      }
      state.players = state.players.filter(player => player !== name);
      delete state.playerTiers[name];
      delete state.sigmaPoints[name];
      for (const match of state.matches) {
        delete match.stats[name];
        match.lineups.a = match.lineups.a.filter(player => player !== name);
        match.lineups.b = match.lineups.b.filter(player => player !== name);
      }
      await persist();
      json(res, 200, { ok: true });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/admin/matches") {
      const body = await readJson(req);
      const validated = validateMatchInput(body, state.players, state.maps);
      if (validated.error) {
        json(res, 400, { error: validated.error });
        return;
      }
      const match = {
        id: state.nextMatchId++, ...validated.match
      };
      state.matches.unshift(match);
      await persist();
      json(res, 201, { ok: true, match });
      return;
    }

    const updateMatch = url.pathname.match(/^\/api\/admin\/matches\/(\d+)$/);
    if (req.method === "PUT" && updateMatch) {
      const index = state.matches.findIndex(match => match.id === Number(updateMatch[1]));
      if (index < 0) {
        json(res, 404, { error: "Nie znaleziono meczu." });
        return;
      }
      const body = await readJson(req);
      const validated = validateMatchInput(body, state.players, state.maps);
      if (validated.error) {
        json(res, 400, { error: validated.error });
        return;
      }
      state.matches[index] = { id: state.matches[index].id, ...validated.match };
      await persist();
      json(res, 200, { ok: true, match: state.matches[index] });
      return;
    }

    const deleteMatch = url.pathname.match(/^\/api\/admin\/matches\/(\d+)$/);
    if (req.method === "DELETE" && deleteMatch) {
      const id = Number(deleteMatch[1]);
      const index = state.matches.findIndex(match => match.id === id);
      if (index < 0) {
        json(res, 404, { error: "Nie znaleziono meczu." });
        return;
      }
      state.matches.splice(index, 1);
      await persist();
      json(res, 200, { ok: true });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/admin/tournaments") {
      const body = await readJson(req);
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const teamCount = Number(body.teamCount);
      const format = body.format;
      if (!/^[\p{L}\p{N}][\p{L}\p{N} .&'_-]{1,59}$/u.test(name) || !validDate(body.date)) {
        json(res, 400, { error: "Podaj nazwę turnieju i prawidłową datę." });
        return;
      }
      if (![4, 7, 8, 16, 32].includes(teamCount) ||
          !["single_elimination", "groups_playoffs", "league_playoffs"].includes(format) ||
          (format === "groups_playoffs" && teamCount !== 8) ||
          (format === "league_playoffs" && teamCount !== 7)) {
        json(res, 400, { error: "Wybierz prawidłową liczbę drużyn i format turnieju." });
        return;
      }
      const tournament = {
        id: state.nextTournamentId++, name, date: body.date,
        format, teamCount, pairingMode: format === "league_playoffs" ? "manual" : "automatic",
        leagueFinished: false, status: "registration", teams: [], tournamentPlayers: [], groups: [], rounds: []
      };
      state.tournaments.unshift(tournament);
      await persist();
      json(res, 201, { ok: true, tournament });
      return;
    }

    const tournamentLeagueMatchDelete = url.pathname.match(/^\/api\/admin\/tournaments\/(\d+)\/groups\/0\/matches\/(\d+)$/);
    if (req.method === "DELETE" && tournamentLeagueMatchDelete) {
      const tournament = state.tournaments.find(item => item.id === Number(tournamentLeagueMatchDelete[1]));
      const matchIndex = Number(tournamentLeagueMatchDelete[2]);
      if (!tournament || tournament.format !== "league_playoffs" || !tournament.groups[0]?.matches[matchIndex]) {
        json(res, 404, { error: "Nie znaleziono meczu ligi." });
        return;
      }
      tournament.groups[0].matches.splice(matchIndex, 1);
      tournament.leagueFinished = false;
      tournament.rounds = [];
      refreshTournamentBracket(tournament);
      await persist();
      json(res, 200, { ok: true, tournament });
      return;
    }

    const tournamentPlayerRoute = url.pathname.match(/^\/api\/admin\/tournaments\/(\d+)\/players$/);
    if (req.method === "POST" && tournamentPlayerRoute) {
      const tournament = state.tournaments.find(item => item.id === Number(tournamentPlayerRoute[1]));
      if (!tournament) {
        json(res, 404, { error: "Nie znaleziono turnieju." });
        return;
      }
      const body = await readJson(req);
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!validatePlayerName(name)) {
        json(res, 400, { error: "Nick musi mieć 2–24 znaki: litery, cyfry, kropkę, myślnik lub podkreślenie." });
        return;
      }
      if (state.players.some(player => player.toLowerCase() === name.toLowerCase()) || tournament.tournamentPlayers.some(player => player.toLowerCase() === name.toLowerCase())) {
        json(res, 409, { error: "Taki zawodnik jest już dostępny w tym turnieju lub lidze." });
        return;
      }
      tournament.tournamentPlayers.push(name);
      await persist();
      json(res, 201, { ok: true, tournamentPlayer: name, tournament });
      return;
    }

    const tournamentTeams = url.pathname.match(/^\/api\/admin\/tournaments\/(\d+)\/teams$/);
    if (req.method === "POST" && tournamentTeams) {
      const tournament = state.tournaments.find(item => item.id === Number(tournamentTeams[1]));
      if (!tournament) {
        json(res, 404, { error: "Nie znaleziono turnieju." });
        return;
      }
      if (tournament.status !== "registration") {
        json(res, 409, { error: "Zapisy do tego turnieju są już zamknięte." });
        return;
      }
      const body = await readJson(req);
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const roster = body.players || [];
      if (!/^[\p{L}\p{N}][\p{L}\p{N} .&'_-]{1,31}$/u.test(name)) {
        json(res, 400, { error: "Nazwa drużyny musi mieć 2–32 znaki." });
        return;
      }
      if (tournament.teams.some(team => team.name.toLowerCase() === name.toLowerCase())) {
        json(res, 409, { error: "Ta drużyna jest już zgłoszona." });
        return;
      }
      if (tournament.teams.length >= tournament.teamCount) {
        json(res, 409, { error: `Turniej ma limit ${tournament.teamCount} drużyn.` });
        return;
      }
      if (!validTournamentRoster(roster, tournament, state.players)) {
        json(res, 400, { error: "Wybierz maksymalnie 5 różnych zawodników z katalogu, nieprzypisanych do innej drużyny." });
        return;
      }
      tournament.teams.push({ name, players: roster });
      await persist();
      json(res, 201, { ok: true, tournament });
      return;
    }

    const tournamentTeamRoster = url.pathname.match(/^\/api\/admin\/tournaments\/(\d+)\/teams\/(\d+)$/);
    if (req.method === "PUT" && tournamentTeamRoster) {
      const tournament = state.tournaments.find(item => item.id === Number(tournamentTeamRoster[1]));
      const teamIndex = Number(tournamentTeamRoster[2]);
      const team = tournament?.teams[teamIndex];
      if (!team) {
        json(res, 404, { error: "Nie znaleziono drużyny." });
        return;
      }
      const body = await readJson(req);
      const name = typeof body.name === "string" ? body.name.trim() : team.name;
      if (!/^[\p{L}\p{N}][\p{L}\p{N} .&'_-]{1,31}$/u.test(name)) {
        json(res, 400, { error: "Nazwa drużyny musi mieć 2–32 znaki." });
        return;
      }
      if (tournament.teams.some((entry, index) => index !== teamIndex && entry.name.toLowerCase() === name.toLowerCase())) {
        json(res, 409, { error: "Ta nazwa drużyny jest już używana w tym turnieju." });
        return;
      }
      const canEditRoster = tournament.status === "registration";
      if (body.players !== undefined &&
          (!Array.isArray(body.players) || body.players.length !== 5 ||
           !validTournamentRoster(body.players, tournament, state.players, teamIndex))) {
        json(res, 400, { error: "Wybierz dokładnie 5 różnych zawodników, nieprzypisanych do innej drużyny." });
        return;
      }
      const previousName = team.name;
      if (body.players !== undefined) {
        if (!canEditRoster && JSON.stringify(body.players) !== JSON.stringify(team.players)) {
          for (const match of [
            ...(tournament.groups || []).flatMap(group => group.matches),
            ...(tournament.rounds || []).flat()
          ]) {
            if (match.scoreA === null || match.scoreB === null || match.stats == null) continue;
            match.rosters ||= {
              a: [...(tournament.teams.find(entry => entry.name === match.teamA)?.players || [])],
              b: [...(tournament.teams.find(entry => entry.name === match.teamB)?.players || [])]
            };
          }
        }
      }
      team.name = name;
      if (body.players !== undefined) team.players = [...body.players];
      if (name !== previousName) {
        const renameMatch = match => {
          if (match.teamA === previousName) match.teamA = name;
          if (match.teamB === previousName) match.teamB = name;
          if (match.winner === previousName) match.winner = name;
        };
        for (const group of tournament.groups) {
          group.teams = group.teams.map(teamName => teamName === previousName ? name : teamName);
          group.matches.forEach(renameMatch);
        }
        tournament.rounds.flat().forEach(renameMatch);
      }
      await persist();
      json(res, 200, { ok: true, tournament });
      return;
    }

    const tournamentLeagueMatch = url.pathname.match(/^\/api\/admin\/tournaments\/(\d+)\/groups\/0\/matches$/);
    if (req.method === "POST" && tournamentLeagueMatch) {
      const tournament = state.tournaments.find(item => item.id === Number(tournamentLeagueMatch[1]));
      if (!tournament || tournament.format !== "league_playoffs" || tournament.status === "registration") {
        json(res, 409, { error: "Mecze ligi można dodawać po rozpoczęciu turnieju." });
        return;
      }
      const body = await readJson(req);
      const teamA = typeof body.teamA === "string" ? body.teamA.trim() : "";
      const teamB = typeof body.teamB === "string" ? body.teamB.trim() : "";
      if (!teamA || !teamB || teamA === teamB ||
          !tournament.teams.some(team => team.name === teamA) ||
          !tournament.teams.some(team => team.name === teamB)) {
        json(res, 400, { error: "Wybierz dwie różne drużyny ligi." });
        return;
      }
      tournament.groups[0].matches.push({
        teamA, teamB, scoreA: null, scoreB: null, winner: null, stats: {}, isLeagueMatch: true
      });
      await persist();
      json(res, 201, { ok: true, tournament });
      return;
    }

    const tournamentLeagueFinish = url.pathname.match(/^\/api\/admin\/tournaments\/(\d+)\/league\/finish$/);
    if (req.method === "POST" && tournamentLeagueFinish) {
      const tournament = state.tournaments.find(item => item.id === Number(tournamentLeagueFinish[1]));
      if (!tournament || tournament.format !== "league_playoffs") {
        json(res, 404, { error: "Nie znaleziono ligi." });
        return;
      }
      if (!tournament.groups[0]?.matches.length || tournament.groups[0].matches.some(match => !match.winner)) {
        json(res, 409, { error: "Zakończ wszystkie mecze ligowe przed awansami." });
        return;
      }
      tournament.leagueFinished = true;
      refreshTournamentBracket(tournament);
      await persist();
      json(res, 200, { ok: true, tournament });
      return;
    }

    const tournamentStart = url.pathname.match(/^\/api\/admin\/tournaments\/(\d+)\/start$/);
    if (req.method === "POST" && tournamentStart) {
      const tournament = state.tournaments.find(item => item.id === Number(tournamentStart[1]));
      if (!tournament) {
        json(res, 404, { error: "Nie znaleziono turnieju." });
        return;
      }
      if (tournament.status !== "registration" || tournament.teams.length !== tournament.teamCount) {
        json(res, 409, { error: `Do startu zgłoś dokładnie ${tournament.teamCount} drużyn.` });
        return;
      }
      const allPlayers = tournament.teams.flatMap(team => team.players);
      if (tournament.teams.some(team => team.players.length !== 5) || new Set(allPlayers).size !== tournament.teamCount * 5) {
        json(res, 409, { error: "Każda drużyna musi mieć 5 różnych zawodników, a zawodnik może grać tylko w jednej drużynie." });
        return;
      }
      if (tournament.format === "league_playoffs") {
        const teams = tournament.teams.map(team => team.name);
        tournament.groups = [{
          name: "Liga",
          teams,
          matches: tournament.pairingMode === "manual" ? [] : teams.flatMap((teamA, teamIndex) => teams.slice(teamIndex + 1).map(teamB => ({
            teamA, teamB, scoreA: null, scoreB: null, winner: null, stats: {}
          })))
        }];
        tournament.rounds = [];
      } else if (tournament.format === "groups_playoffs") {
        const groupTeams = [[], []];
        tournament.teams.forEach((team, index) => groupTeams[index % 2].push(team.name));
        tournament.groups = groupTeams.map((teams, index) => ({
          name: `Grupa ${String.fromCharCode(65 + index)}`,
          teams,
          matches: teams.flatMap((teamA, teamIndex) => teams.slice(teamIndex + 1).map(teamB => ({
            teamA, teamB, scoreA: null, scoreB: null, winner: null, stats: {}
          })))
        }));
        tournament.rounds = [];
      } else {
        tournament.groups = [];
        tournament.rounds = [Array.from({ length: tournament.teamCount / 2 }, (_, index) => ({
          teamA: tournament.teams[index * 2].name,
          teamB: tournament.teams[index * 2 + 1].name,
          scoreA: null, scoreB: null, winner: null, stats: {}
        }))];
        while (tournament.rounds.at(-1).length > 1) {
          tournament.rounds.push(Array.from({ length: tournament.rounds.at(-1).length / 2 }, () => ({
            teamA: null, teamB: null, scoreA: null, scoreB: null, winner: null, stats: {}
          })));
        }
      }
      refreshTournamentBracket(tournament);
      await persist();
      json(res, 200, { ok: true, tournament });
      return;
    }

    const tournamentResult = url.pathname.match(/^\/api\/admin\/tournaments\/(\d+)\/(?:matches\/(\d+)\/(\d+)|groups\/(\d+)\/matches\/(\d+))$/);
    if (req.method === "PUT" && tournamentResult) {
      const tournament = state.tournaments.find(item => item.id === Number(tournamentResult[1]));
      const isGroupMatch = tournamentResult[4] !== undefined;
      const match = isGroupMatch
        ? tournament?.groups[Number(tournamentResult[4])]?.matches[Number(tournamentResult[5])]
        : tournament?.rounds[Number(tournamentResult[2])]?.[Number(tournamentResult[3])];
      if (!tournament || !match) {
        json(res, 404, { error: "Nie znaleziono meczu turniejowego." });
        return;
      }
      if (tournament.status === "registration" || !match.teamA || !match.teamB) {
        json(res, 409, { error: "Ten mecz nie jest gotowy do rozegrania." });
        return;
      }
      const body = await readJson(req);
      const teamA = tournament.teams.find(team => team.name === match.teamA);
      const teamB = tournament.teams.find(team => team.name === match.teamB);
      const rosters = body.rosters ?? {
        a: match.rosters?.a || teamA.players,
        b: match.rosters?.b || teamB.players
      };
      const validRosters = Array.isArray(rosters?.a) && rosters.a.length === 5 &&
        Array.isArray(rosters?.b) && rosters.b.length === 5;
      const bo3Match = isBo3TournamentMatch(tournament, match);
      const mapResults = normalizeBo3MapResults(body.mapResults || []);
      const scoreA = Number(body.scoreA);
      const scoreB = Number(body.scoreB);
      const validatedMapResults = bo3Match ? mapResults : [];
      const derivedScoreA = bo3Match && validatedMapResults.length ? validatedMapResults.filter(entry => entry.scoreA > entry.scoreB).length : scoreA;
      const derivedScoreB = bo3Match && validatedMapResults.length ? validatedMapResults.filter(entry => entry.scoreB > entry.scoreA).length : scoreB;
      const scoreIsValid = bo3Match
        ? (validatedMapResults.length
            ? validatedMapResults.length >= 2 && validatedMapResults.length <= 3 &&
              Math.max(derivedScoreA, derivedScoreB) === 2 && derivedScoreA !== derivedScoreB &&
              validatedMapResults.every(entry => state.maps.includes(entry.map))
            : validNumber(scoreA, 2) && validNumber(scoreB, 2) &&
              Math.max(scoreA, scoreB) === 2 && scoreA !== scoreB && state.maps.includes(body.map))
        : validNumber(scoreA, 99) && validNumber(scoreB, 99) && scoreA !== scoreB;
      if ((!bo3Match && !state.maps.includes(body.map)) || !scoreIsValid || !validRosters ||
          !validTournamentStats(body.stats, tournament, rosters, state.players)) {
        json(res, 400, { error: bo3Match
          ? "W bo3 wybierz mapy serii i wpisz poprawny wynik serii 2:0 lub 2:1."
          : "Wybierz mapę, prawidłowy wynik bez remisu i statystyki wszystkich zawodników." });
        return;
      }
      match.scoreA = bo3Match ? derivedScoreA : scoreA;
      match.scoreB = bo3Match ? derivedScoreB : scoreB;
      match.map = bo3Match ? validatedMapResults[0]?.map || body.map : body.map;
      match.mapResults = bo3Match ? validatedMapResults : undefined;
      match.rosters = { a: [...rosters.a], b: [...rosters.b] };
      match.stats = Object.fromEntries(tournament.teams
        .flatMap(team => {
          const roster = team.name === match.teamA
            ? match.rosters.a
            : team.name === match.teamB ? match.rosters.b : [];
          return roster.map(name => [name, body.stats[name].map(Number)]);
        }));
      refreshTournamentBracket(tournament);
      await persist();
      json(res, 200, { ok: true, tournament });
      return;
    }

    const deleteTournament = url.pathname.match(/^\/api\/admin\/tournaments\/(\d+)$/);
    if (req.method === "DELETE" && deleteTournament) {
      const index = state.tournaments.findIndex(item => item.id === Number(deleteTournament[1]));
      if (index < 0) {
        json(res, 404, { error: "Nie znaleziono turnieju." });
        return;
      }
      state.tournaments.splice(index, 1);
      await persist();
      json(res, 200, { ok: true });
      return;
    }

    json(res, 404, { error: "Nie znaleziono endpointu." });
  }

  return createHttpServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("X-Frame-Options", "DENY");
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      if (url.pathname.startsWith("/api/")) {
        await handleApi(req, res, url);
        return;
      }
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        const page = await readFile(path.join(rootDir, "index.html"));
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-cache",
          "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data:"
        });
        res.end(page);
        return;
      }
      if (req.method === "GET" && url.pathname === "/favicon.ico") {
        res.writeHead(204);
        res.end();
        return;
      }
      json(res, 404, { error: "Nie znaleziono strony." });
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error.status) {
        json(res, error.status, { error: error.message });
        return;
      }
      console.error(error);
      json(res, 500, { error: "Wystąpił błąd serwera." });
    }
  });
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
  const port = Number(process.env.PORT || 8000);
  const host = process.env.HOST || "0.0.0.0";
  const server = await createAppServer();
  server.listen(port, host, () => {
    console.log(`Fragline działa na http://${host}:${port}`);
    if (!process.env.JSONBIN_MASTER_KEY) console.warn("JSONBIN_MASTER_KEY nie jest ustawiony; dane są zapisywane lokalnie.");
  });
}
