import { randomBytes } from "node:crypto";
console.log(`API_TOKEN=${randomBytes(32).toString("base64url")}`);
console.log(`ENCRYPTION_KEY=${randomBytes(32).toString("base64")}`);
console.log(`WEBHOOK_SEGREDO=${randomBytes(32).toString("base64url")}`);
