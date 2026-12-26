import { createRequire } from "node:module";

let webPush;
try {
  webPush = await import("web-push");
} catch {
  const require = createRequire(import.meta.url);
  try {
    webPush = require("web-push");
  } catch {
    console.error("Missing optional dependency 'web-push'. Install it with: npm install web-push");
    process.exit(1);
  }
}

const generate = webPush.generateVAPIDKeys || webPush.default?.generateVAPIDKeys;
if (typeof generate !== "function") {
  console.error("Could not find generateVAPIDKeys() in web-push.");
  process.exit(1);
}

const { publicKey, privateKey } = generate();
console.log("Add these lines to your .env file:\n");
console.log("VAPID_PUBLIC_KEY=" + publicKey);
console.log("VAPID_PRIVATE_KEY=" + privateKey);
console.log("VAPID_SUBJECT=mailto:admin@krikbuzz.live");
