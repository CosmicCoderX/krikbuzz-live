process.env.MATCH_PROVIDER = "simulator";
process.env.SIMULATOR_ENABLED = "true";
process.env.MATCH_ID = "demo";
process.env.DATABASE_URL = "";
process.env.PORT = process.env.DEMO_PORT || "5001";
process.env.SQLITE_PATH ||= "data/krikbuzz-demo.sqlite";

await import("../server/main.mjs");
