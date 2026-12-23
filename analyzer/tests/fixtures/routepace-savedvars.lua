-- Fixture: RoutePace SavedVariables as the game serializes them.
RoutePaceDB = {
  ["schemaVersion"] = 1,
  ["runSeq"] = 5,
  ["history"] = {
    [1] = {
      ["schemaVersion"] = 1,
      ["runId"] = "11-1797785400-1",
      ["dungeonIdx"] = 11,
      ["mapID"] = 239,
      ["startServer"] = 1797785400,
      ["endServer"] = 1797786600,
      ["outcome"] = "+2",
      ["elapsed"] = 1140,
      ["timeLimit"] = 1500,
      ["forcesRequired"] = 568,
      ["forcesGot"] = 568,
      ["endServerNote"] = "fixture run matching the sample log",
    },
    [2] = {
      ["schemaVersion"] = 1,
      ["runId"] = "17-1797871800-2",
      ["dungeonIdx"] = 17,
      ["mapID"] = 249,
      ["startServer"] = 1797871800,
      ["endServer"] = 1797873000,
      ["outcome"] = "abandoned",
    },
  },
  ["settings"] = {
    ["threshold"] = 0.8,
    ["historyMax"] = 200,
  },
}