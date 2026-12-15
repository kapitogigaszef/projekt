import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createAppServer } from "./server.mjs";

const jsonRequest = (url, body, options = {}) => fetch(url, {
  ...options,
  headers: { "Content-Type": "application/json", ...options.headers },
  body: JSON.stringify(body)
});

test("admin setup, authentication, CRUD and persistence", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "fragline-admin-test-"));
  const dataFile = path.join(directory, "league.json");
  let server = await createAppServer({ dataFile, jsonBinMasterKey: "" });
  server.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  let baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const initialResponse = await fetch(`${baseUrl}/api/state`);
  const initialState = await initialResponse.json();
  assert.equal(initialState.adminConfigured, false);
  assert.equal(initialState.matches.length, 3);
  assert.equal("playerTiers" in initialState, false);

  const unauthorized = await jsonRequest(`${baseUrl}/api/admin/players`, {
    name: "NoAccess"
  }, { method: "POST" });
  assert.equal(unauthorized.status, 401);
  const unauthorizedSigmaPoint = await jsonRequest(`${baseUrl}/api/admin/sigma-points`, { name: "m0NESY" }, { method: "POST" });
  assert.equal(unauthorizedSigmaPoint.status, 401);
  const unauthorizedMap = await jsonRequest(`${baseUrl}/api/admin/maps`, { name: "Cache" }, { method: "POST" });
  assert.equal(unauthorizedMap.status, 401);
  const unauthorizedTier = await jsonRequest(`${baseUrl}/api/admin/players/m0NESY/tier`, { tier: 1 }, { method: "PUT" });
  assert.equal(unauthorizedTier.status, 401);
  const unauthorizedMatchEdit = await jsonRequest(`${baseUrl}/api/admin/matches/1`, {}, { method: "PUT" });
  assert.equal(unauthorizedMatchEdit.status, 401);

  const shortSetup = await jsonRequest(`${baseUrl}/api/setup`, { username: "testadmin", password: "short" }, { method: "POST" });
  assert.equal(shortSetup.status, 400);

  const password = "admin6";
  const setup = await jsonRequest(`${baseUrl}/api/setup`, { username: "testadmin", password }, { method: "POST" });
  assert.equal(setup.status, 201);
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const duplicateSetup = await jsonRequest(`${baseUrl}/api/setup`, { username: "testadmin", password }, { method: "POST" });
  assert.equal(duplicateSetup.status, 409);

  const topTier = await jsonRequest(`${baseUrl}/api/admin/players/m0NESY/tier`, { tier: 1 }, { method: "PUT", headers: { Cookie: cookie } });
  assert.equal(topTier.status, 200);
  assert.equal((await topTier.json()).value, 1.5);
  const lowTier = await jsonRequest(`${baseUrl}/api/admin/players/NiKo/tier`, { tier: 4 }, { method: "PUT", headers: { Cookie: cookie } });
  assert.equal(lowTier.status, 200);
  const invalidTier = await jsonRequest(`${baseUrl}/api/admin/players/NiKo/tier`, { tier: 5 }, { method: "PUT", headers: { Cookie: cookie } });
  assert.equal(invalidTier.status, 400);
  const adminState = await (await fetch(`${baseUrl}/api/state`, { headers: { Cookie: cookie } })).json();
  assert.deepEqual(adminState.playerTiers, { m0NESY: 1, NiKo: 4 });
  const publicState = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal("playerTiers" in publicState, false);

  const addMap = await jsonRequest(`${baseUrl}/api/admin/maps`, { name: "Cache" }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(addMap.status, 201);
  assert.equal((await addMap.json()).maps.includes("Cache"), true);
  const duplicateMap = await jsonRequest(`${baseUrl}/api/admin/maps`, { name: "cache" }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(duplicateMap.status, 409);
  const invalidMap = await jsonRequest(`${baseUrl}/api/admin/maps`, { name: "<invalid>" }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(invalidMap.status, 400);

  const stored = await readFile(dataFile, "utf8");
  assert.equal(stored.includes(password), false);
  assert.equal((await (await fetch(`${baseUrl}/api/state`, { headers: { Cookie: cookie } })).json()).isAdmin, true);

  const addPlayer = await jsonRequest(`${baseUrl}/api/admin/players`, {
    name: "TestRifler"
  }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(addPlayer.status, 201);
  const deductBelowZero = await jsonRequest(`${baseUrl}/api/admin/sigma-points`, { name: "TestRifler", delta: -1 }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(deductBelowZero.status, 409);

  for (let point = 0; point < 2; point++) {
    const award = await jsonRequest(`${baseUrl}/api/admin/sigma-points`, { name: "m0NESY", delta: 1 }, { method: "POST", headers: { Cookie: cookie } });
    assert.equal(award.status, 200);
  }
  const deductPoint = await jsonRequest(`${baseUrl}/api/admin/sigma-points`, { name: "m0NESY", delta: -1 }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(deductPoint.status, 200);
  assert.equal((await deductPoint.json()).points, 1);
  const awardedState = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(awardedState.sigmaPoints.m0NESY, 1);

  const state = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(state.players.includes("TestRifler"), true);
  assert.equal("roles" in state, false);
  assert.equal("teams" in state, false);
  const lineups = {
    a: ["m0NESY", "NiKo", "ropz", "b1t", "TestRifler"],
    b: ["donk", "ZywOo", "siuhy", "frozen", "JL"]
  };
  const balancedDraft = await jsonRequest(`${baseUrl}/api/draft/balance`, { players: initialState.players }, { method: "POST" });
  assert.equal(balancedDraft.status, 200);
  const balancedTeams = (await balancedDraft.json()).teams;
  assert.equal(balancedTeams.a.length, 5);
  assert.equal(balancedTeams.b.length, 5);
  assert.deepEqual([...balancedTeams.a, ...balancedTeams.b].sort(), [...initialState.players].sort());
  const playerValues = Object.fromEntries(initialState.players.map(name => [name, ({ 1: 1.5, 2: 1, 3: 0.5, 4: 0.25 })[adminState.playerTiers[name] || 2]]));
  const sumA = balancedTeams.a.reduce((sum, name) => sum + playerValues[name], 0);
  const sumB = balancedTeams.b.reduce((sum, name) => sum + playerValues[name], 0);
  assert.equal(Math.abs(sumA - sumB), 0.25);
  const invalidDraft = await jsonRequest(`${baseUrl}/api/draft/balance`, { players: initialState.players.slice(0, 9) }, { method: "POST" });
  assert.equal(invalidDraft.status, 400);
  const stats = Object.fromEntries([...lineups.a, ...lineups.b].map(name => [name, [10, 9, 2, 80, 40]]));
  const invalidLineup = await jsonRequest(`${baseUrl}/api/admin/matches`, {
    date: "2026-02-31", map: "Dust2", a: "Red Dragons", b: "Night Owls", scoreA: 13, scoreB: 8, lineups, stats
  }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(invalidLineup.status, 400);
  const incompleteLineup = await jsonRequest(`${baseUrl}/api/admin/matches`, {
    date: "2026-09-30", map: "Dust2", a: "Red Dragons", b: "Night Owls", scoreA: 13, scoreB: 8,
    lineups: { a: lineups.a.slice(0, 4), b: lineups.b }, stats
  }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(incompleteLineup.status, 400);
  const addMatch = await jsonRequest(`${baseUrl}/api/admin/matches`, {
    date: "2026-09-30", map: "Cache", a: "Red Dragons", b: "Night Owls", scoreA: 13, scoreB: 8, lineups, stats
  }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(addMatch.status, 201);
  const createdMatch = await addMatch.json();
  assert.equal(createdMatch.match.stats.TestRifler[0], 10);
  assert.equal(createdMatch.match.a, "Red Dragons");
  assert.equal(createdMatch.match.lineups.a.length, 5);

  const editedMatchResponse = await jsonRequest(`${baseUrl}/api/admin/matches/${createdMatch.match.id}`, {
    date: "2026-10-01", map: "Mirage", a: "Red Dragons", b: "Night Owls", scoreA: 8, scoreB: 13, lineups, stats
  }, { method: "PUT", headers: { Cookie: cookie } });
  assert.equal(editedMatchResponse.status, 200);
  const editedMatch = (await editedMatchResponse.json()).match;
  assert.equal(editedMatch.id, createdMatch.match.id);
  assert.equal(editedMatch.date, "2026-10-01");
  assert.equal(editedMatch.scoreB, 13);
  const invalidMatchEdit = await jsonRequest(`${baseUrl}/api/admin/matches/${createdMatch.match.id}`, {
    date: "2026-10-01", map: "Mirage", a: "Red Dragons", b: "Night Owls", scoreA: 8, scoreB: 13,
    lineups: { a: lineups.a, b: lineups.b.slice(0, 4) }, stats
  }, { method: "PUT", headers: { Cookie: cookie } });
  assert.equal(invalidMatchEdit.status, 400);
  const unchangedMatch = (await (await fetch(`${baseUrl}/api/state`)).json()).matches[0];
  assert.equal(unchangedMatch.date, "2026-10-01");
  assert.equal(unchangedMatch.scoreB, 13);

  const deleteAddedPlayer = await fetch(`${baseUrl}/api/admin/players/TestRifler`, { method: "DELETE", headers: { Cookie: cookie } });
  assert.equal(deleteAddedPlayer.status, 200);
  const removedTier = await (await fetch(`${baseUrl}/api/state`, { headers: { Cookie: cookie } })).json();
  assert.equal("TestRifler" in removedTier.playerTiers, false);
  const afterPlayerRemoval = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(afterPlayerRemoval.players.includes("TestRifler"), false);
  assert.equal("TestRifler" in afterPlayerRemoval.sigmaPoints, false);
  assert.equal(afterPlayerRemoval.matches[0].lineups.a.includes("TestRifler"), false);
  assert.equal("TestRifler" in afterPlayerRemoval.matches[0].stats, false);
  const deleteMatch = await fetch(`${baseUrl}/api/admin/matches/${createdMatch.match.id}`, { method: "DELETE", headers: { Cookie: cookie } });
  assert.equal(deleteMatch.status, 200);

  await fetch(`${baseUrl}/api/logout`, { method: "POST", headers: { Cookie: cookie } });
  const loggedOutState = await (await fetch(`${baseUrl}/api/state`, { headers: { Cookie: cookie } })).json();
  assert.equal(loggedOutState.isAdmin, false);
  const afterLogout = await fetch(`${baseUrl}/api/admin/matches/1`, { method: "DELETE", headers: { Cookie: cookie } });
  assert.equal(afterLogout.status, 401);

  await new Promise(resolve => server.close(resolve));
  server = await createAppServer({ dataFile, jsonBinMasterKey: "" });
  server.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const persisted = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(persisted.adminConfigured, true);
  assert.equal(persisted.maps.includes("Cache"), true);
  assert.equal("playerTiers" in persisted, false);
  const persistedStorage = JSON.parse(await readFile(dataFile, "utf8"));
  assert.deepEqual(persistedStorage.playerTiers, { m0NESY: 1, NiKo: 4 });
  assert.equal(persisted.matches.length, 3);
  assert.equal(persisted.players.includes("TestRifler"), false);
  assert.equal(persisted.sigmaPoints.m0NESY, 1);
});

test("legacy team data migrates to global players and match-specific lineups", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "fragline-migration-test-"));
  const dataFile = path.join(directory, "league.json");
  await writeFile(dataFile, JSON.stringify({
    admin: null,
    nextMatchId: 2,
    teams: { "Old Alpha": ["OldAWP"], "Old Omega": ["OldRifler"] },
    bench: { "Old Alpha": ["OldSub"], "Old Omega": [] },
    roles: { OldAWP: "AWP" },
    matches: [{
      id: 1, date: "2026-09-30", map: "Mirage", a: "Old Alpha", b: "Old Omega", scoreA: 13, scoreB: 7,
      stats: { OldAWP: [10, 5, 3, 90], OldSub: [5, 8, 1, 50], OldRifler: [8, 9, 2, 70] }
    }]
  }));
  const server = await createAppServer({ dataFile, jsonBinMasterKey: "" });
  server.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const state = await (await fetch(`http://127.0.0.1:${server.address().port}/api/state`)).json();
  assert.deepEqual(state.players.sort(), ["OldAWP", "OldRifler", "OldSub"].sort());
  assert.equal("teams" in state, false);
  assert.equal("roles" in state, false);
  assert.deepEqual(state.matches[0].lineups, { a: ["OldAWP", "OldSub"], b: ["OldRifler"] });
});

test("seven-team league advances the top four to semifinals", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "fragline-league-test-"));
  const dataFile = path.join(directory, "league.json");
  const server = await createAppServer({ dataFile, jsonBinMasterKey: "" });
  server.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const setup = await jsonRequest(`${baseUrl}/api/setup`, { username: "leagueadmin", password: "leaguepass123" }, { method: "POST" });
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const create = await jsonRequest(`${baseUrl}/api/admin/tournaments`, {
    name: "Liga Siedmiu", date: "2026-12-02", teamCount: 7, format: "league_playoffs"
  }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(create.status, 201);
  const tournament = (await create.json()).tournament;

  const state = await (await fetch(`${baseUrl}/api/state`)).json();
  const players = [...state.players];
  for (let index = 1; players.length < 35; index++) {
    const name = `LeaguePlayer${index}`;
    const response = await jsonRequest(`${baseUrl}/api/admin/players`, { name }, { method: "POST", headers: { Cookie: cookie } });
    assert.equal(response.status, 201);
    players.push(name);
  }
  for (let teamIndex = 0; teamIndex < 7; teamIndex++) {
    const response = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournament.id}/teams`, {
      name: `Drużyna ${teamIndex + 1}`,
      players: players.slice(teamIndex * 5, teamIndex * 5 + 5)
    }, { method: "POST", headers: { Cookie: cookie } });
    assert.equal(response.status, 201);
  }
  const start = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournament.id}/start`, {}, {
    method: "POST", headers: { Cookie: cookie }
  });
  assert.equal(start.status, 200);
  const started = (await start.json()).tournament;
  assert.equal(started.groups.length, 1);
  assert.equal(started.groups[0].matches.length, 0);
  assert.equal(started.rounds.length, 0);
  const substituteName = "LeagueSubstitute";
  const addSubstitute = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournament.id}/players`, {
    name: substituteName
  }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(addSubstitute.status, 201);
  const substituteTournament = (await addSubstitute.json()).tournament;
  assert.equal(substituteTournament.tournamentPlayers.includes(substituteName), true);
  const matchStandinName = "LeagueMatchStandin";
  const addMatchStandin = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournament.id}/players`, {
    name: matchStandinName
  }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(addMatchStandin.status, 201);

  const teamNames = started.teams.map(team => team.name);
  const leaguePairs = teamNames.flatMap((teamA, teamIndex) =>
    teamNames.slice(teamIndex + 1).map(teamB => [teamA, teamB]));
  for (let index = 0; index < leaguePairs.length; index++) {
    const [teamAName, teamBName] = leaguePairs[index];
    const addMatch = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournament.id}/groups/0/matches`, {
      teamA: teamAName, teamB: teamBName
    }, { method: "POST", headers: { Cookie: cookie } });
    assert.equal(addMatch.status, 201);
  }
  const leagueState = await (await fetch(`${baseUrl}/api/state`, { headers: { Cookie: cookie } })).json();
  const leagueTournament = leagueState.tournaments.find(item => item.id === tournament.id);
  for (let index = 0; index < leagueTournament.groups[0].matches.length; index++) {
    const match = leagueTournament.groups[0].matches[index];
    const teamA = started.teams.find(team => team.name === match.teamA);
    const teamB = started.teams.find(team => team.name === match.teamB);
    const rosterA = index === 0 ? [matchStandinName, ...teamA.players.slice(1)] : teamA.players;
    const rosters = { a: rosterA, b: teamB.players };
    const stats = Object.fromEntries([...rosterA, ...teamB.players].map((name, playerIndex) => [name, [10 + playerIndex, 8, 2, 75, 40]]));
    const scoreA = index < 12 ? 13 : 8;
    const scoreB = index < 12 ? 8 : 13;
    const result = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournament.id}/groups/0/matches/${index}`, {
      map: "Mirage", scoreA, scoreB, stats, rosters
    }, { method: "PUT", headers: { Cookie: cookie } });
    assert.equal(result.status, 200);
    if (index === 0) {
      const playedWithStandin = (await result.json()).tournament.groups[0].matches[0];
      assert.deepEqual(playedWithStandin.rosters.a, rosterA);
      assert.equal(matchStandinName in playedWithStandin.stats, true);
      assert.equal(teamA.players[0] in playedWithStandin.stats, false);

      const duplicateLineup = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournament.id}/groups/0/matches/0`, {
        map: "Mirage", scoreA, scoreB, stats,
        rosters: { a: rosterA, b: [rosterA[0], ...teamB.players.slice(1)] }
      }, { method: "PUT", headers: { Cookie: cookie } });
      assert.equal(duplicateLineup.status, 400);

      const originalRoster = [...teamA.players];
      const updatedRoster = [...originalRoster.slice(1), substituteName];
      const editRoster = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournament.id}/teams/0`, {
        name: teamA.name, players: updatedRoster
      }, { method: "PUT", headers: { Cookie: cookie } });
      assert.equal(editRoster.status, 200);
      const updatedTournament = (await editRoster.json()).tournament;
      assert.deepEqual(updatedTournament.teams[0].players, updatedRoster);
      assert.deepEqual(updatedTournament.groups[0].matches[0].rosters.a, rosterA);
      assert.equal(updatedTournament.groups[0].matches[0].stats[matchStandinName][0], 10);

      const editPlayedMatch = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournament.id}/groups/0/matches/0`, {
        map: "Mirage", scoreA, scoreB, stats, rosters
      }, { method: "PUT", headers: { Cookie: cookie } });
      assert.equal(editPlayedMatch.status, 200);
      assert.deepEqual((await editPlayedMatch.json()).tournament.groups[0].matches[0].rosters.a, rosterA);
      started.teams[0].players = updatedRoster;
    }
  }
  const finish = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournament.id}/league/finish`, {}, {
    method: "POST", headers: { Cookie: cookie }
  });
  assert.equal(finish.status, 200);
  const completedLeague = await (await fetch(`${baseUrl}/api/state`, { headers: { Cookie: cookie } })).json();
  const resultTournament = completedLeague.tournaments.find(item => item.id === tournament.id);
  assert.equal(resultTournament.rounds.length, 2);
  assert.equal(resultTournament.rounds[0].length, 2);
  assert.deepEqual(resultTournament.groups[0].matches[1].rosters.a, started.teams[0].players);
  assert.equal(substituteName in resultTournament.groups[0].matches[1].stats, true);
  const semifinalTeams = resultTournament.rounds[0].flatMap(match => [match.teamA, match.teamB]);
  assert.equal(new Set(semifinalTeams).size, 4);
  const deletePlayedMatch = await fetch(`${baseUrl}/api/admin/tournaments/${tournament.id}/groups/0/matches/0`, {
    method: "DELETE", headers: { Cookie: cookie }
  });
  assert.equal(deletePlayedMatch.status, 200);
  const afterDelete = (await deletePlayedMatch.json()).tournament;
  assert.equal(afterDelete.groups[0].matches.length, 20);
  assert.equal(afterDelete.leagueFinished, false);
  assert.equal(afterDelete.rounds.length, 0);
});

test("JSONBin loads current state and writes admin changes to the provided bin", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "fragline-jsonbin-test-"));
  const dataFile = path.join(directory, "unused-local-state.json");
  const binId = "6ac3d214ffd5d160534fd41a";
  const masterKey = "test-jsonbin-master-key";
  let remoteState = { admin: null, nextMatchId: 1, players: ["CloudPlayer"], matches: [], playerTiers: {}, sigmaPoints: {} };
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, method: options.method, headers: options.headers });
    if (options.method === "GET") return { ok: true, status: 200, json: async () => ({ record: structuredClone(remoteState) }) };
    if (options.method === "PUT") {
      remoteState = JSON.parse(options.body);
      return { ok: true, status: 200, json: async () => ({ record: structuredClone(remoteState) }) };
    }
    return { ok: false, status: 405, json: async () => ({}) };
  };
  const server = await createAppServer({ dataFile, jsonBinId: binId, jsonBinMasterKey: masterKey, fetchImpl });
  server.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  assert.equal(requests[0].method, "GET");
  assert.equal(requests[0].url, `https://api.jsonbin.io/v3/b/${binId}`);
  assert.equal(requests[0].headers["X-Master-Key"], masterKey);
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const setup = await jsonRequest(`${baseUrl}/api/setup`, { username: "cloudadmin", password: "cloudpass123" }, { method: "POST" });
  assert.equal(setup.status, 201);
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const addPlayer = await jsonRequest(`${baseUrl}/api/admin/players`, { name: "CloudSecond" }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(addPlayer.status, 201);
  assert.equal(requests.filter(request => request.method === "PUT").length, 4);
  assert.equal(remoteState.players.includes("CloudSecond"), true);
  assert.deepEqual(remoteState.tournaments, []);
});

test("groups tournament, team rosters, match stats and playoff persistence", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "fragline-tournament-test-"));
  const dataFile = path.join(directory, "league.json");
  let server = await createAppServer({ dataFile, jsonBinMasterKey: "" });
  const listen = async () => {
    server.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    return `http://127.0.0.1:${server.address().port}`;
  };
  let baseUrl = await listen();
  t.after(async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const unauthorized = await jsonRequest(`${baseUrl}/api/admin/tournaments`, {
    name: "Open Clash", date: "2026-11-10", teamCount: 8, format: "groups_playoffs"
  }, { method: "POST" });
  assert.equal(unauthorized.status, 401);

  const setup = await jsonRequest(`${baseUrl}/api/setup`, { username: "touradmin", password: "tourpass123" }, { method: "POST" });
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const initialState = await (await fetch(`${baseUrl}/api/state`)).json();
  const playerNames = [...initialState.players];
  for (let index = 11; index <= 40; index++) {
    const name = `GroupPlayer${index}`;
    const response = await jsonRequest(`${baseUrl}/api/admin/players`, { name }, { method: "POST", headers: { Cookie: cookie } });
    assert.equal(response.status, 201);
    playerNames.push(name);
  }
  const create = await jsonRequest(`${baseUrl}/api/admin/tournaments`, {
    name: "Open Clash", date: "2026-11-10", teamCount: 8, format: "groups_playoffs"
  }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(create.status, 201);
  const createdTournament = (await create.json()).tournament;
  const tournamentId = createdTournament.id;
  assert.equal(createdTournament.teamCount, 8);
  assert.equal("map" in createdTournament, false);

  const tournamentPlayerName = "CupGuest";
  const addTournamentPlayer = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournamentId}/players`, {
    name: tournamentPlayerName
  }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(addTournamentPlayer.status, 201);
  const addTournamentPlayerToLeague = await jsonRequest(`${baseUrl}/api/admin/players`, {
    name: tournamentPlayerName
  }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(addTournamentPlayerToLeague.status, 409);
  const stateWithTournamentPlayer = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(stateWithTournamentPlayer.players.includes(tournamentPlayerName), false);
  assert.equal(stateWithTournamentPlayer.tournaments[0].tournamentPlayers.includes(tournamentPlayerName), true);

  const teamNames = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"];
  for (let index = 0; index < teamNames.length; index++) {
    const name = teamNames[index];
    const roster = index === 0
      ? [tournamentPlayerName, ...playerNames.slice(1, 5)]
      : playerNames.slice(index * 5, index * 5 + 5);
    const addTeam = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournamentId}/teams`, { name, players: roster }, {
      method: "POST", headers: { Cookie: cookie }
    });
    assert.equal(addTeam.status, 201);
  }
  const updateRoster = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournamentId}/teams/0`, {
    name: "Alpha United",
    players: [tournamentPlayerName, ...playerNames.slice(1, 5)]
  }, { method: "PUT", headers: { Cookie: cookie } });
  assert.equal(updateRoster.status, 200);
  assert.equal((await updateRoster.json()).tournament.teams[0].name, "Alpha United");
  const duplicateTeamName = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournamentId}/teams/0`, {
    name: "Bravo", players: [tournamentPlayerName, ...playerNames.slice(1, 5)]
  }, { method: "PUT", headers: { Cookie: cookie } });
  assert.equal(duplicateTeamName.status, 409);
  const restoreTeamName = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournamentId}/teams/0`, {
    name: "Alpha", players: [tournamentPlayerName, ...playerNames.slice(1, 5)]
  }, { method: "PUT", headers: { Cookie: cookie } });
  assert.equal(restoreTeamName.status, 200);
  const duplicateRoster = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournamentId}/teams/0`, {
    players: playerNames.slice(5, 10)
  }, { method: "PUT", headers: { Cookie: cookie } });
  assert.equal(duplicateRoster.status, 400);

  const start = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournamentId}/start`, {}, {
    method: "POST", headers: { Cookie: cookie }
  });
  assert.equal(start.status, 200);
  const started = (await start.json()).tournament;
  assert.equal(started.status, "in_progress");
  assert.deepEqual(started.groups.map(group => group.teams.length), [4, 4]);
  assert.deepEqual(started.groups.map(group => group.matches.length), [6, 6]);
  assert.equal(started.rounds.length, 0);

  const statsForMatch = (teamA, teamB) => Object.fromEntries(
    [...teamA.players, ...teamB.players].map((name, index) => [name, [10 + index, 5 + index % 4, 2, 75.5, 35]])
  );
  const recordResult = (url, teamAName, teamBName, scoreA = 13, scoreB = 8, map = "Mirage") => {
    const teamA = started.teams.find(team => team.name === teamAName);
    const teamB = started.teams.find(team => team.name === teamBName);
    return jsonRequest(url, { map, scoreA, scoreB, stats: statsForMatch(teamA, teamB) }, {
      method: "PUT", headers: { Cookie: cookie }
    });
  };

  const missingStats = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournamentId}/groups/0/matches/0`, {
    map: "Mirage", scoreA: 13, scoreB: 8, stats: {}
  }, { method: "PUT", headers: { Cookie: cookie } });
  assert.equal(missingStats.status, 400);
  for (let groupIndex = 0; groupIndex < started.groups.length; groupIndex++) {
    for (let matchIndex = 0; matchIndex < started.groups[groupIndex].matches.length; matchIndex++) {
      const match = started.groups[groupIndex].matches[matchIndex];
      const result = await recordResult(
        `${baseUrl}/api/admin/tournaments/${tournamentId}/groups/${groupIndex}/matches/${matchIndex}`,
        match.teamA, match.teamB, 13, 8, matchIndex % 2 ? "Nuke" : "Mirage"
      );
      assert.equal(result.status, 200);
    }
  }
  const groupResults = await (await fetch(`${baseUrl}/api/state`, { headers: { Cookie: cookie } })).json();
  assert.equal(groupResults.matches.length, initialState.matches.length);
  const playoffTournament = groupResults.tournaments.find(tournament => tournament.id === tournamentId);
  assert.equal(playoffTournament.status, "in_progress");
  assert.equal(playoffTournament.groups[0].matches[0].map, "Mirage");
  assert.equal(playoffTournament.groups[0].matches[1].map, "Nuke");
  assert.deepEqual(playoffTournament.rounds[0].map(match => [match.teamA, match.teamB]), [["Alpha", "Delta"], ["Bravo", "Charlie"]]);

  const editedGroupMatch = await recordResult(
    `${baseUrl}/api/admin/tournaments/${tournamentId}/groups/0/matches/0`, "Alpha", "Charlie", 12, 8, "Anubis"
  );
  assert.equal(editedGroupMatch.status, 200);
  assert.equal((await editedGroupMatch.json()).tournament.groups[0].matches[0].map, "Anubis");

  const invalidBo3Semifinal = await recordResult(`${baseUrl}/api/admin/tournaments/${tournamentId}/matches/0/0`, "Alpha", "Delta", 1, 0, "Mirage");
  assert.equal(invalidBo3Semifinal.status, 400);
  const semifinal = await recordResult(`${baseUrl}/api/admin/tournaments/${tournamentId}/matches/0/0`, "Alpha", "Delta", 2, 0, "Mirage");
  assert.equal(semifinal.status, 200);
  const afterFirstSemifinal = (await semifinal.json()).tournament;
  assert.equal(afterFirstSemifinal.rounds[1][0].teamA, "Alpha");
  assert.equal(afterFirstSemifinal.rounds[1][0].winner, null);
  assert.equal(afterFirstSemifinal.status, "in_progress");
  const secondSemifinal = await recordResult(`${baseUrl}/api/admin/tournaments/${tournamentId}/matches/0/1`, "Bravo", "Charlie", 2, 1, "Train");
  assert.equal(secondSemifinal.status, 200);
  const final = await recordResult(`${baseUrl}/api/admin/tournaments/${tournamentId}/matches/1/0`, "Alpha", "Bravo", 2, 1, "Inferno");
  assert.equal(final.status, 200);
  assert.equal((await final.json()).tournament.status, "completed");
  const editedSemifinal = await recordResult(`${baseUrl}/api/admin/tournaments/${tournamentId}/matches/0/0`, "Alpha", "Delta", 0, 2, "Train");
  assert.equal(editedSemifinal.status, 200);
  const reopenedBracket = (await editedSemifinal.json()).tournament;
  assert.equal(reopenedBracket.rounds[1][0].teamA, "Delta");
  assert.equal(reopenedBracket.rounds[1][0].teamB, "Bravo");
  assert.equal(reopenedBracket.rounds[1][0].scoreA, null);
  assert.equal(reopenedBracket.rounds[1][0].winner, null);
  assert.equal(reopenedBracket.status, "in_progress");
  const replayedFinal = await recordResult(`${baseUrl}/api/admin/tournaments/${tournamentId}/matches/1/0`, "Delta", "Bravo", 2, 0, "Inferno");
  assert.equal(replayedFinal.status, 200);
  assert.equal((await replayedFinal.json()).tournament.status, "completed");
  const renameCompletedTeam = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournamentId}/teams/0`, {
    name: "Alpha North"
  }, { method: "PUT", headers: { Cookie: cookie } });
  assert.equal(renameCompletedTeam.status, 200);
  const renamedTournament = (await renameCompletedTeam.json()).tournament;
  assert.equal(renamedTournament.teams[0].name, "Alpha North");
  assert.equal(renamedTournament.groups[0].teams.includes("Alpha North"), true);
  assert.equal(renamedTournament.groups[0].matches.some(match =>
    match.teamA === "Alpha North" || match.teamB === "Alpha North"), true);
  assert.equal(renamedTournament.groups[0].matches[0].stats[tournamentPlayerName][0], 10);
  const renameToDuplicate = await jsonRequest(`${baseUrl}/api/admin/tournaments/${tournamentId}/teams/0`, {
    name: "Bravo"
  }, { method: "PUT", headers: { Cookie: cookie } });
  assert.equal(renameToDuplicate.status, 409);

  const knockoutCreate = await jsonRequest(`${baseUrl}/api/admin/tournaments`, {
    name: "Knockout Cup", date: "2026-11-11", teamCount: 4, format: "single_elimination"
  }, { method: "POST", headers: { Cookie: cookie } });
  assert.equal(knockoutCreate.status, 201);
  const knockoutId = (await knockoutCreate.json()).tournament.id;
  const knockoutTeamNames = ["Aces", "Breach", "Crown", "Drift"];
  for (let index = 0; index < knockoutTeamNames.length; index++) {
    const addTeam = await jsonRequest(`${baseUrl}/api/admin/tournaments/${knockoutId}/teams`, {
      name: knockoutTeamNames[index], players: playerNames.slice(index * 5, index * 5 + 5)
    }, { method: "POST", headers: { Cookie: cookie } });
    assert.equal(addTeam.status, 201);
  }
  const knockoutStart = await jsonRequest(`${baseUrl}/api/admin/tournaments/${knockoutId}/start`, {}, {
    method: "POST", headers: { Cookie: cookie }
  });
  assert.equal(knockoutStart.status, 200);
  const knockout = (await knockoutStart.json()).tournament;
  assert.equal(knockout.status, "in_progress");
  assert.equal(knockout.rounds[0].length, 2);
  const recordKnockoutResult = (round, matchIndex, teamAName, teamBName, scoreA = 13, scoreB = 8, map = "Nuke") => {
    const teamA = knockout.teams.find(team => team.name === teamAName);
    const teamB = knockout.teams.find(team => team.name === teamBName);
    return jsonRequest(`${baseUrl}/api/admin/tournaments/${knockoutId}/matches/${round}/${matchIndex}`, {
      map, scoreA, scoreB, stats: statsForMatch(teamA, teamB)
    }, { method: "PUT", headers: { Cookie: cookie } });
  };
  assert.equal((await recordKnockoutResult(0, 0, "Aces", "Breach")).status, 200);
  assert.equal((await recordKnockoutResult(0, 1, "Crown", "Drift")).status, 200);
  const knockoutFinal = await recordKnockoutResult(1, 0, "Aces", "Crown", 7, 13);
  assert.equal(knockoutFinal.status, 200);
  assert.equal((await knockoutFinal.json()).tournament.status, "completed");

  await new Promise(resolve => server.close(resolve));
  server = await createAppServer({ dataFile, jsonBinMasterKey: "" });
  baseUrl = await listen();
  const persisted = await (await fetch(`${baseUrl}/api/state`)).json();
  const persistedGroups = persisted.tournaments.find(tournament => tournament.id === tournamentId);
  const persistedKnockout = persisted.tournaments.find(tournament => tournament.id === knockoutId);
  assert.equal(persistedGroups.rounds[1][0].winner, "Delta");
  assert.equal(persistedGroups.status, "completed");
  assert.equal(persistedGroups.groups[0].matches[0].stats[tournamentPlayerName][0], 10);
  assert.equal(persistedGroups.groups[0].matches[0].stats[tournamentPlayerName][3], 75.5);
  assert.equal(persistedGroups.groups[0].matches[0].stats[tournamentPlayerName][4], 35);
  assert.equal(persistedKnockout.rounds[1][0].winner, "Crown");
});

test("startup repairs a final prematurely awarded from one semifinal", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "fragline-bracket-repair-test-"));
  const dataFile = path.join(directory, "league.json");
  const teamNames = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"];
  const players = teamNames.flatMap((team, index) => Array.from({ length: 5 }, (_, playerIndex) => `${team}${index}${playerIndex}`));
  const state = {
    admin: null, nextMatchId: 1, nextTournamentId: 2, maps: ["Ancient"], players,
    playerTiers: {}, sigmaPoints: {}, matches: [],
    tournaments: [{
      id: 1, name: "Stale Bracket", date: "2026-11-10", format: "groups_playoffs", teamCount: 8,
      status: "completed", teams: teamNames.map((name, index) => ({ name, players: players.slice(index * 5, index * 5 + 5) })),
      groups: [
        { name: "Grupa A", teams: teamNames.slice(0, 4), matches: [] },
        { name: "Grupa B", teams: teamNames.slice(4), matches: [] }
      ],
      rounds: [
        [
          { teamA: "Alpha", teamB: "Foxtrot", scoreA: 13, scoreB: 7, winner: "Alpha", stats: {} },
          { teamA: "Echo", teamB: "Bravo", scoreA: null, scoreB: null, winner: null, stats: {} }
        ],
        [{ teamA: "Alpha", teamB: null, scoreA: null, scoreB: null, winner: "Alpha", stats: {}}]
      ]
    }]
  };
  await writeFile(dataFile, JSON.stringify(state));
  const server = await createAppServer({ dataFile, jsonBinMasterKey: "" });
  server.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const repaired = await (await fetch(`http://127.0.0.1:${server.address().port}/api/state`)).json();
  assert.equal(repaired.tournaments[0].status, "in_progress");
  assert.equal(repaired.tournaments[0].rounds[1][0].teamA, "Alpha");
  assert.equal(repaired.tournaments[0].rounds[1][0].teamB, null);
  assert.equal(repaired.tournaments[0].rounds[1][0].winner, null);
});
